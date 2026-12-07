import { GoogleGenAI, Type, ThinkingLevel } from '@google/genai';

export const config = {
  maxDuration: 60,
};

function normalizarSexoServidor(valor?: string): string {
  const s = String(valor || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();

  if (!s) return '';

  const castrado = /castrad|esteril|orquiect|ovariohister|osh|c\b|\(c\)/.test(s) || s === 'mc' || s === 'fc';

  if (s === 'mc' || (/macho|\bm\b|masc/.test(s) && castrado)) {
    return 'Macho (Castrado)';
  }
  if (s === 'fc' || (/femea|\bf\b|fem/.test(s) && castrado)) {
    return 'Fêmea (Castrada)';
  }
  if (/macho|\bm\b|masc/.test(s)) {
    return 'Macho';
  }
  if (/femea|\bf\b|fem/.test(s)) {
    return 'Fêmea';
  }
  return String(valor || '').trim();
}

export default async function handler(req: any, res: any) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-goog-api-key, x-api-key');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Método não permitido.' });
  }

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    const { imageBase64, mimeType } = body;

    const rawUserKey = (
      (req.headers['x-goog-api-key'] as string) ||
      (req.headers['x-api-key'] as string) ||
      ''
    ).trim();
    // Ignora chaves DeepSeek (sk-...) ou placeholders para nunca quebrar a autenticação do Gemini
    const validUserKey =
      rawUserKey && !rawUserKey.startsWith('sk-') && rawUserKey !== 'MY_GEMINI_API_KEY'
        ? rawUserKey
        : '';
    const apiKey = validUserKey || process.env.GEMINI_API_KEY;

    if (!imageBase64 || typeof imageBase64 !== 'string') {
      return res.status(400).json({ error: 'Nenhuma imagem enviada para extração.' });
    }

    if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
      return res.status(401).json({
        error: 'Chave GEMINI_API_KEY não configurada no servidor. Configure a variável GEMINI_API_KEY nas configurações do ambiente.',
      });
    }

    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });

    const cleanBase64 = imageBase64.includes(',') ? imageBase64.split(',')[1] : imageBase64;
    const cleanMime = mimeType ? String(mimeType).split(';')[0].trim() : 'image/jpeg';
    const anoAtual = new Date().getFullYear();

    const modelsToTry = [
      'gemini-3.8-flash',
      'gemini-flash-latest',
      'gemini-3.1-flash-lite',
    ];

    const PROMPT_OCR = `Você é um assistente veterinário especializado em leitura óptica (OCR) e digitalização de fichas e cadastros veterinários.
Analise cuidadosamente a imagem fornecida — pode ser uma foto tirada por celular de uma ficha impressa, ficha manuscrita, tela de computador de sistema veterinário (ex: SimplesVet, VetSoft, Vetus, etc.), etiqueta ou receituário — e extraia os dados cadastrais do paciente e do tutor.

Identifique os seguintes campos:
- "nome": Nome do animal/paciente (sem incluir o nome do tutor).
- "especie": Espécie padronizada (ex: "Canina", "Felina", "Equina", "Ave", etc.). Converta "Cão"/"Cachorro"/"Canino" para "Canina" e "Gato"/"Gata"/"Felino" para "Felina".
- "raca": Raça do animal (ex: "Shih-tzu", "Pug", "SRD", "Golden Retriever", "Sem Raça Definida", etc.).
- "sexo": Use EXATAMENTE um destes valores quando identificável: "Macho", "Fêmea", "Macho (Castrado)" ou "Fêmea (Castrada)". Caso contrário, string vazia "".
- "dataNascimento": Data de nascimento se visível (formato DD/MM/AAAA).
- "idade": Idade do animal (ex: "5 anos", "8 meses", "2 anos e 3 meses"). Se houver apenas a data de nascimento e não a idade, calcule a idade aproximada considerando o ano atual (${anoAtual}).
- "tutor": Nome completo do tutor / proprietário / cliente / responsável.
- "tipoConsulta": Tipo de atendimento se indicado (ex: "Consulta", "Retorno", "Emergência"). Se não houver indicação, deixe "".

REGRAS:
- Leia com atenção mesmo se a foto estiver inclinada, com reflexo de tela ou manuscrita.
- Se algum campo não estiver visível ou legível, preencha com string vazia "".
- Nunca invente informações ausentes.
- Retorne exclusivamente um JSON válido seguindo o schema definido.`;

    const responseSchema = {
      type: Type.OBJECT,
      properties: {
        nome: { type: Type.STRING },
        especie: { type: Type.STRING },
        raca: { type: Type.STRING },
        sexo: { type: Type.STRING },
        dataNascimento: { type: Type.STRING },
        idade: { type: Type.STRING },
        tutor: { type: Type.STRING },
        tipoConsulta: { type: Type.STRING },
      },
      required: ['nome', 'especie', 'raca', 'sexo', 'dataNascimento', 'idade', 'tutor'],
    };

    let lastError: any = null;
    let parsed: any = null;

    for (const m of modelsToTry) {
      try {
        const modelConfig: Record<string, any> = {
          responseMimeType: 'application/json',
          responseSchema,
        };
        if (m === 'gemini-3.8-flash') {
          modelConfig.thinkingConfig = { thinkingLevel: ThinkingLevel.LOW };
        }

        const response = await ai.models.generateContent({
          model: m,
          contents: {
            parts: [
              {
                inlineData: {
                  mimeType: cleanMime,
                  data: cleanBase64,
                },
              },
              { text: PROMPT_OCR },
            ],
          },
          config: modelConfig,
        });

        const raw = (response.text || '').trim();
        if (!raw) {
          throw new Error(`Modelo ${m} retornou resposta vazia.`);
        }

        try {
          parsed = JSON.parse(raw);
        } catch {
          const limpo = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
          parsed = JSON.parse(limpo);
        }

        if (parsed && typeof parsed === 'object') {
          break;
        }
      } catch (err: any) {
        lastError = err;
        console.warn(`Tentativa de OCR com o modelo ${m} falhou:`, err.message || err);
      }
    }

    if (!parsed) {
      throw lastError || new Error('Não foi possível extrair os dados da imagem.');
    }

    return res.status(200).json({
      nome: String(parsed.nome || '').trim(),
      especie: String(parsed.especie || '').trim(),
      raca: String(parsed.raca || '').trim(),
      sexo: normalizarSexoServidor(parsed.sexo),
      dataNascimento: String(parsed.dataNascimento || '').trim(),
      idade: String(parsed.idade || '').trim(),
      tutor: String(parsed.tutor || '').trim(),
      tipoConsulta: String(parsed.tipoConsulta || '').trim(),
    });
  } catch (err: any) {
    console.error('Vercel extract-patient error:', err);
    const status =
      typeof err?.status === 'number'
        ? err.status
        : typeof err?.statusCode === 'number'
          ? err.statusCode
          : /401|API_KEY_INVALID/i.test(String(err?.message))
            ? 401
            : /403|PERMISSION_DENIED/i.test(String(err?.message))
              ? 403
              : /429|RESOURCE_EXHAUSTED/i.test(String(err?.message))
                ? 429
                : 500;
    return res.status(status).json({
      error: err?.message || 'Erro ao extrair dados do paciente na imagem.',
    });
  }
}
