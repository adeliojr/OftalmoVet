import { GoogleGenAI, Type, ThinkingLevel } from '@google/genai';

export const config = {
  maxDuration: 60,
};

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
    const { imageBase64, mimeType } = req.body || {};
    const userKey = (req.headers['x-goog-api-key'] as string) || (req.headers['x-api-key'] as string) || '';
    const apiKey = (userKey && userKey.trim()) || process.env.GEMINI_API_KEY;

    if (!imageBase64) {
      return res.status(400).json({ error: 'Nenhuma imagem enviada para extração.' });
    }

    if (!apiKey) {
      return res.status(401).json({ error: 'Chave GEMINI_API_KEY não configurada no servidor Vercel.' });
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
    const cleanMime = mimeType ? mimeType.split(';')[0].trim() : 'image/jpeg';

    const modelsToTry = [
      'gemini-3.5-flash',
      'gemini-3.8-flash',
      'gemini-3.7-flash',
      'gemini-3.1-flash-lite',
    ];

    const PROMPT_OCR = `Você é um assistente veterinário especializado em digitalização de cadastros e prontuários.
Analise a imagem fornecida (foto de tela de computador do sistema hospitalar veterinário, ficha médica, receituário ou tela de software) e extraia os dados cadastrais do paciente e do tutor.

Identifique:
- "nome": Nome do animal/paciente.
- "especie": Espécie (Canina, Felina, Equina, etc.).
- "raca": Raça do animal (ex: Shih-tzu, Pug, SRD, Golden Retriever, etc.).
- "sexo": Sexo do animal (ex: Macho, Fêmea, Macho (Castrado), Fêmea (Castrada)).
- "dataNascimento": Data de nascimento se estiver visível (ex: DD/MM/AAAA).
- "idade": Idade do animal (ex: "5 anos", "8 meses"). Se houver apenas a data de nascimento, calcule a idade com base na data atual.
- "tutor": Nome do tutor / proprietário / responsável.
- "tipoConsulta": Tipo de consulta se indicado (ex: Consulta, Retorno).

REGRAS:
- Se algum campo não estiver legível ou visível, preencha com string vazia "".
- Não invente informações ausentes.
- Retorne apenas os dados extraídos no schema JSON especificado.`;

    let lastError: any = null;
    let response: any = null;

    for (const m of modelsToTry) {
      try {
        response = await ai.models.generateContent({
          model: m,
          contents: [
            {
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
          ],
          config: {
            temperature: 0.1,
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            responseMimeType: 'application/json',
            responseSchema: {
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
            },
          },
        });
        break;
      } catch (err: any) {
        lastError = err;
        console.warn(`Tentativa de OCR com o modelo ${m} falhou:`, err.message || err);
      }
    }

    if (!response && lastError) {
      throw lastError;
    }

    const raw = response?.text || '{}';
    let parsed: any;
    try {
      parsed = JSON.parse(raw);
    } catch {
      const limpo = raw.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
      parsed = JSON.parse(limpo);
    }

    return res.status(200).json(parsed);
  } catch (err: any) {
    console.error('Vercel extract-patient error:', err);
    return res.status(500).json({ error: err.message || 'Erro ao extrair dados do paciente na imagem.' });
  }
}
