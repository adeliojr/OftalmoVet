import { ConsultaSummary, GeminiConfig, Patient } from '../types';
import { converterParaMp3Browser, WavChunk } from '../utils/audioEncoder';

export async function checkGeminiStatus(): Promise<{
  hasServerKey: boolean;
  hasDeepSeekKey?: boolean;
  defaultModel: string;
}> {
  try {
    const res = await fetch('/api/gemini/status');
    if (res.ok) {
      return await res.json();
    }
  } catch (e) {
    // offline or static fallback
  }
  return { hasServerKey: false, hasDeepSeekKey: false, defaultModel: 'gemini-3.8-flash' };
}

export async function transcreverAudio(
  audioBase64: string,
  mimeType = 'audio/wav',
  cfg: GeminiConfig
): Promise<string> {
  const delays = [0, 2000, 5000];
  let ultimoErro: any = null;

  for (let i = 0; i < delays.length; i++) {
    if (delays[i] > 0) {
      await new Promise((resolve) => setTimeout(resolve, delays[i]));
    }

    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      if (cfg.chave && cfg.chave.trim().startsWith('sk-')) {
        headers['x-deepseek-api-key'] = cfg.chave.trim();
      }

      const res = await fetch('/api/gemini/transcribe', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          audioBase64,
          mimeType: mimeType || 'audio/wav',
          model: cfg.modelo || 'gemini-3.8-flash',
        }),
      });

      if (res.ok) {
        const data = await res.json();
        return data.text || '';
      }

      const data = await res.json().catch(() => ({}));
      const erroMsg = data.error || `Falha na transcrição (HTTP ${res.status})`;

      // Se for 400, 401, 402 ou 403, interrompe retries imediatamente
      if (res.status === 400 || res.status === 401 || res.status === 402 || res.status === 403) {
        if (res.status === 402) {
          throw new Error('Saldo insuficiente na conta da DeepSeek API (erro 402). Adicione créditos na plataforma DeepSeek.');
        }
        throw new Error(erroMsg);
      }

      ultimoErro = new Error(erroMsg);
    } catch (err: any) {
      const msg = err.message || '';
      if (
        msg.includes('400') ||
        msg.includes('401') ||
        msg.includes('402') ||
        msg.includes('403') ||
        /Insufficient Balance|Saldo insuficiente/i.test(msg)
      ) {
        throw err;
      }
      ultimoErro = err;
    }
  }

  throw ultimoErro || new Error('Falha na transcrição após 3 tentativas.');
}

export async function transcreverBlocosWav(
  wavChunks: WavChunk[],
  cfg: GeminiConfig
): Promise<string> {
  if (!wavChunks || wavChunks.length === 0) {
    return '';
  }

  const partes: string[] = [];
  for (const chunk of wavChunks) {
    const textoParte = await transcreverAudio(chunk.base64, chunk.mimeType, cfg);
    const limpo = (textoParte || '').trim();
    if (limpo) {
      partes.push(limpo);
    }
  }

  return partes.join(' ').trim();
}

export async function resumirConsulta(
  transcricao: string,
  patient: Patient,
  cfg: GeminiConfig
): Promise<ConsultaSummary> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (cfg.chave && cfg.chave.trim()) {
    headers['x-goog-api-key'] = cfg.chave.trim();
  }

  const res = await fetch('/api/gemini/summarize', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      transcription: transcricao,
      patient,
      customPrompt: cfg.prompt,
      model: cfg.modelo || 'gemini-3.8-flash',
    }),
  });

  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Falha ao gerar resumo (HTTP ${res.status})`);
  }

  const r = await res.json();
  const topicos = Array.isArray(r.topicos)
    ? r.topicos
        .filter((t: any) => t && t.titulo)
        .map((t: any) => ({
          titulo: String(t.titulo),
          itens: Array.isArray(t.itens) ? t.itens.map(String) : [],
        }))
    : [];

  return {
    resumo: String(r.resumo || ''),
    topicos,
    transcricao,
    queixa: String(r.queixa_principal || ''),
    diagnostico: String(r.diagnostico || ''),
    tratamentoOral: String(r.tratamento_oral || ''),
    tratamentoOD: String(r.tratamento_topico_od || ''),
    tratamentoOE: String(r.tratamento_topico_oe || ''),
    retornoOuAlta: String(r.retorno_ou_alta || ''),
    geradoEm: new Date().toLocaleString('pt-BR'),
  };
}

export interface PacienteExtraidoOCR {
  nome: string;
  especie: string;
  raca: string;
  sexo: string;
  dataNascimento: string;
  idade: string;
  tutor: string;
  tipoConsulta?: string;
}

export async function extrairDadosPacienteFoto(
  imageBase64: string,
  mimeType: string,
  chaveUsuario?: string
): Promise<PacienteExtraidoOCR> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  const cleanKey = (chaveUsuario || '').trim();
  if (cleanKey && !cleanKey.startsWith('sk-') && cleanKey !== 'MY_GEMINI_API_KEY') {
    headers['x-goog-api-key'] = cleanKey;
  }

  let ultimoErro: Error | null = null;
  const delays = [0, 1500];

  for (let i = 0; i < delays.length; i++) {
    if (delays[i] > 0) {
      await new Promise((resolve) => setTimeout(resolve, delays[i]));
    }

    try {
      const res = await fetch('/api/gemini/extract-patient', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          imageBase64,
          mimeType,
        }),
      });

      if (res.ok) {
        return await res.json();
      }

      const rawText = await res.text().catch(() => '');
      let errMsg = '';
      try {
        const parsed = JSON.parse(rawText);
        errMsg = parsed.error || '';
      } catch {
        errMsg = '';
      }

      if (res.status === 413) {
        throw new Error('A imagem ficou muito grande para envio. Tente tirar a foto um pouco mais distante ou enviar outro arquivo.');
      }
      if (res.status === 401 || res.status === 403) {
        throw new Error(errMsg || 'Chave de API do Gemini inválida ou sem permissão. Verifique GEMINI_API_KEY.');
      }
      if (res.status === 400) {
        throw new Error(errMsg || 'Não foi possível ler o formato desta imagem. Tente tirar outra foto.');
      }

      ultimoErro = new Error(errMsg || `Falha ao extrair dados da foto (HTTP ${res.status})`);
    } catch (err: any) {
      const msg = String(err?.message || '');
      if (
        /muito grande|Chave de API|formato desta imagem|400|401|403|413/i.test(msg)
      ) {
        throw err;
      }
      ultimoErro = err instanceof Error ? err : new Error(msg || 'Erro de conexão ao ler a imagem.');
    }
  }

  throw ultimoErro || new Error('Falha ao extrair dados da foto.');
}

export async function converterAudioParaMp3(
  audioInput: string | Blob,
  mimeType?: string
): Promise<{ mp3Base64: string; mp3Blob: Blob; size: number; wavChunks: WavChunk[] }> {
  let blob: Blob;
  if (typeof audioInput === 'string') {
    const binary = atob(audioInput);
    const array = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) array[i] = binary.charCodeAt(i);
    blob = new Blob([array], { type: mimeType || 'audio/webm' });
  } else {
    blob = audioInput;
  }
  return await converterParaMp3Browser(blob, 16000, 32, 60);
}


