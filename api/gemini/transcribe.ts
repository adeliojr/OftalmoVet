import { GoogleGenAI } from '@google/genai';

export const config = {
  maxDuration: 60,
};

const MODELOS_TRANSCRICAO = [
  'gemini-3.5-transcribe',
  'gemini-3.8-flash',
  'gemini-flash-latest',
  'gemini-3.1-flash-lite',
];

const PROMPT_TRANSCRICAO_FALLBACK = `Você é um transcritor médico especializado em oftalmologia veterinária no Brasil.
Transcreva fielmente o áudio desta consulta em português do Brasil, preservando TODOS os termos técnicos, números e medidas (especialmente pressão intraocular, PIO, tonometria, TonoVet, TonoPen, valores em mmHg, teste de Schirmer, mm/min, OD, OE, AO, olho direito, olho esquerdo, ambos os olhos, fluoresceína, rosa bengala, fenilefrina, úlcera de córnea, uveíte, catarata, glaucoma, nomes de colírios, pomadas, medicamentos orais, concentrações, posologias, doses e prazos de retorno).
Retorne apenas a transcrição limpa e pontuada do que foi falado, sem comentários extras. Se não houver fala audível, retorne uma string vazia.`;

function sanitizeGeminiKey(raw?: string): string {
  const k = (raw || '').trim();
  if (!k || k.startsWith('sk-') || k === 'MY_GEMINI_API_KEY') return '';
  return k;
}

export default async function handler(req: any, res: any) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type, Authorization, x-goog-api-key, x-api-key'
  );

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Método não permitido.' });
  }

  try {
    const { audioBase64, mimeType } = req.body || {};

    const userKey = sanitizeGeminiKey(
      (req.headers['x-goog-api-key'] as string) ||
        (req.headers['x-api-key'] as string) ||
        ''
    );
    const authHeader = (req.headers['authorization'] as string) || '';
    const bearerKey = sanitizeGeminiKey(
      authHeader.startsWith('Bearer ') ? authHeader.slice(7) : ''
    );
    const serverKey = sanitizeGeminiKey(process.env.GEMINI_API_KEY);

    const apiKey = userKey || bearerKey || serverKey;

    if (!audioBase64) {
      return res.status(400).json({ error: 'Nenhum áudio enviado para transcrição.' });
    }

    if (!apiKey) {
      return res.status(401).json({
        error: 'Chave GEMINI_API_KEY não configurada no servidor.',
      });
    }

    const cleanBase64 = audioBase64.includes(',') ? audioBase64.split(',')[1] : audioBase64;
    const rawMime = mimeType ? mimeType.split(';')[0].trim().toLowerCase() : 'audio/mp3';
    const cleanMime =
      rawMime === 'audio/mpeg'
        ? 'audio/mp3'
        : rawMime === 'audio/x-m4a' || rawMime === 'audio/m4a'
          ? 'audio/mp4'
          : rawMime;

    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });

    let lastError: any = null;
    let response: any = null;
    let usedModel = MODELOS_TRANSCRICAO[0];

    for (const model of MODELOS_TRANSCRICAO) {
      try {
        const contents: any[] = [
          {
            inlineData: {
              mimeType: cleanMime,
              data: cleanBase64,
            },
          },
        ];

        // Modelos multimodais gerais recebem instrução explícita de transcrição veterinária;
        // o modelo dedicado gemini-3.5-transcribe transcreve diretamente o áudio.
        if (!model.includes('transcribe')) {
          contents.push({ text: PROMPT_TRANSCRICAO_FALLBACK });
        }

        response = await ai.models.generateContent({
          model,
          contents,
        });
        usedModel = model;
        break;
      } catch (err: any) {
        lastError = err;
        const msg = err?.message || String(err);
        console.warn(`Tentativa de transcrição com ${model} falhou:`, msg);
        // Se a chave for inválida/não autorizada, não adianta tentar outros modelos
        if (err?.status === 401 || err?.status === 403 || msg.includes('API_KEY_INVALID')) {
          throw err;
        }
      }
    }

    if (!response && lastError) {
      throw lastError;
    }

    let text = typeof response?.text === 'string' ? response.text.trim() : '';
    if (/^\[?(sil[êe]ncio|sem fala|inaud[íi]vel)\]?\.?$/i.test(text)) {
      text = '';
    }

    return res.status(200).json({
      text,
      model: usedModel,
    });
  } catch (err: any) {
    console.error('Gemini transcribe error:', err);
    const status = err?.status && err.status >= 400 && err.status < 600 ? err.status : 500;
    return res.status(status).json({
      error: err?.message || 'Erro ao transcrever o áudio via Gemini.',
    });
  }
}
