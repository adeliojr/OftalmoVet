export const config = {
  maxDuration: 60,
};

export default async function handler(req: any, res: any) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type, Authorization, x-goog-api-key, x-api-key, x-deepseek-api-key'
  );

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Método não permitido.' });
  }

  try {
    const { audioBase64, mimeType } = req.body || {};

    const userDeepSeekKey = (req.headers['x-deepseek-api-key'] as string) || '';
    const authHeader = (req.headers['authorization'] as string) || '';
    const bearerKey = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const rawApiKeyHeader = (req.headers['x-api-key'] as string) || '';
    const skApiKey = rawApiKeyHeader.trim().startsWith('sk-') ? rawApiKeyHeader.trim() : '';

    const apiKey =
      (userDeepSeekKey && userDeepSeekKey.trim()) ||
      bearerKey ||
      skApiKey ||
      process.env.DEEPSEEK_API_KEY;

    if (!audioBase64) {
      return res.status(400).json({ error: 'Nenhum áudio enviado para transcrição.' });
    }

    if (!apiKey || apiKey === 'MY_DEEPSEEK_API_KEY') {
      return res.status(401).json({
        error: 'Chave DEEPSEEK_API_KEY não configurada no servidor.',
      });
    }

    const cleanBase64 = audioBase64.includes(',') ? audioBase64.split(',')[1] : audioBase64;
    const cleanMime = mimeType ? mimeType.split(';')[0].trim().toLowerCase() : 'audio/wav';
    const audioBuffer = Buffer.from(cleanBase64, 'base64');

    let filename = 'audio.wav';
    let blobType = 'audio/wav';
    if (cleanMime.includes('ogg') || cleanMime.includes('opus')) {
      filename = 'audio.ogg';
      blobType = 'audio/ogg';
    } else if (cleanMime.includes('wav') || cleanMime.includes('wave')) {
      filename = 'audio.wav';
      blobType = 'audio/wav';
    } else if (cleanMime.includes('mp3') || cleanMime.includes('mpeg')) {
      filename = 'audio.mp3';
      blobType = 'audio/mp3';
    }

    const formData = new FormData();
    const audioBlob = new Blob([audioBuffer], { type: blobType });
    formData.append('file', audioBlob, filename);

    const dsResponse = await fetch('https://api.deepseek.com/v1/tools/asr', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
      body: formData,
    });

    if (!dsResponse.ok) {
      const errText = await dsResponse.text().catch(() => '');
      let errMsg = `Erro na API DeepSeek ASR (HTTP ${dsResponse.status})`;
      try {
        const errJson = JSON.parse(errText);
        errMsg = errJson.error?.message || errJson.message || errJson.error || errMsg;
      } catch {
        if (errText) errMsg = `${errMsg}: ${errText}`;
      }
      return res.status(dsResponse.status).json({ error: errMsg });
    }

    const data = await dsResponse.json();
    const text = typeof data?.text === 'string' ? data.text.trim() : '';

    return res.status(200).json({
      text,
      request_id: data?.request_id,
      duration_ms: data?.duration_ms,
    });
  } catch (err: any) {
    console.error('DeepSeek ASR transcribe error:', err);
    return res.status(500).json({ error: err.message || 'Erro ao transcrever o áudio via DeepSeek.' });
  }
}
