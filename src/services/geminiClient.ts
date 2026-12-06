import { ComplementaryExamData, ConsultaSummary, EyeExamData, GeminiConfig, Patient } from '../types';

export async function checkGeminiStatus(): Promise<{
  hasServerKey: boolean;
  defaultModel: string;
  transcribeModel?: string;
}> {
  try {
    const res = await fetch('/api/gemini/status');
    if (res.ok) {
      return await res.json();
    }
  } catch {
    // offline or static fallback
  }
  return { hasServerKey: false, defaultModel: 'gemini-3.5-flash' };
}

export function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const res = String(reader.result || '');
      resolve(res.includes(',') ? res.split(',')[1] : res);
    };
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

export async function transcreverAudio(
  audioBase64: string,
  mimeType = 'audio/webm',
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
      if (cfg.chave && cfg.chave.trim()) {
        headers['x-goog-api-key'] = cfg.chave.trim();
      }

      const res = await fetch('/api/gemini/transcribe', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          audioBase64,
          mimeType: mimeType || 'audio/webm',
          model: 'gemini-3.5-transcribe',
        }),
      });

      if (res.ok) {
        const data = await res.json();
        return data.text || '';
      }

      const data = await res.json().catch(() => ({}));
      const erroMsg = data.error || `Falha na transcrição (HTTP ${res.status})`;

      if (res.status === 400 || res.status === 401 || res.status === 403) {
        throw new Error(erroMsg);
      }

      ultimoErro = new Error(erroMsg);
    } catch (err: any) {
      const msg = err.message || '';
      if (msg.includes('400') || msg.includes('401') || msg.includes('403')) {
        throw err;
      }
      ultimoErro = err;
    }
  }

  throw ultimoErro || new Error('Falha na transcrição após 3 tentativas.');
}

export async function transcreverBlobDireto(blob: Blob, cfg: GeminiConfig): Promise<string> {
  const base64 = await blobToBase64(blob);
  const mime = (blob.type || 'audio/webm').split(';')[0].trim().toLowerCase();
  return (await transcreverAudio(base64, mime, cfg)).trim();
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
      model: cfg.modelo || 'gemini-3.5-flash',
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

  const limparObjeto = <T extends Record<string, any>>(obj: any): Partial<T> | undefined => {
    if (!obj || typeof obj !== 'object') return undefined;
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(obj)) {
      if (typeof v === 'string' && v.trim()) {
        out[k] = v.trim();
      }
    }
    return Object.keys(out).length > 0 ? (out as Partial<T>) : undefined;
  };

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
    pacienteExtraido: limparObjeto<Patient>(r.paciente_extraido),
    exameOD: limparObjeto<EyeExamData>(r.exame_od),
    exameOE: limparObjeto<EyeExamData>(r.exame_oe),
    examesComplementares: limparObjeto<ComplementaryExamData>(r.exames_complementares),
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
  if (chaveUsuario && chaveUsuario.trim()) {
    headers['x-goog-api-key'] = chaveUsuario.trim();
  }

  const res = await fetch('/api/gemini/extract-patient', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      imageBase64,
      mimeType,
    }),
  });

  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Falha ao extrair dados da foto (HTTP ${res.status})`);
  }

  return await res.json();
}
