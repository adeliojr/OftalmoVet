import {
  ComplementaryExamData,
  ConsultaSummary,
  EyeExamData,
  GeminiConfig,
  Patient,
  TopicItem,
} from '../types';
import { converterParaMp3Browser, WavChunk } from '../utils/audioEncoder';
import { blobParaBase64 } from '../utils/formatters';

function buildGeminiHeaders(chave?: string): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  const cleanKey = (chave || '').trim();
  if (cleanKey && !cleanKey.startsWith('sk-') && cleanKey !== 'MY_GEMINI_API_KEY') {
    headers['x-goog-api-key'] = cleanKey;
  }
  return headers;
}

function normalizarMimeAudio(mime?: string): string {
  const clean = String(mime || '').split(';')[0].trim().toLowerCase();
  if (!clean) return 'audio/webm';
  if (clean === 'audio/mpeg') return 'audio/mp3';
  if (clean === 'audio/x-m4a' || clean === 'audio/m4a' || clean === 'video/mp4') return 'audio/mp4';
  return clean;
}

function limparObjetoStrings<T extends Record<string, any>>(obj: any): Partial<T> | undefined {
  if (!obj || typeof obj !== 'object') return undefined;
  const limpo: Record<string, string> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v === 'string' && v.trim()) {
      limpo[k] = v.trim();
    }
  }
  return Object.keys(limpo).length > 0 ? (limpo as Partial<T>) : undefined;
}

function limparValorNumericoMedida(v?: string): string | undefined {
  if (!v || typeof v !== 'string') return undefined;
  const trimmed = v.trim();
  if (!trimmed) return undefined;
  const match = trimmed.match(/(\d+(?:[.,]\d+)?)/);
  if (match && /^\s*(?:aprox\.?|cerca de|~)?\s*\d+(?:[.,]\d+)?\s*(?:mm\s*\/?\s*min|mmhg|mil[íi]metros(?:\s+de\s+merc[úu]rio)?)?\s*$/i.test(trimmed)) {
    return match[1].replace(',', '.');
  }
  return trimmed;
}

function limparExameOlho(obj: any): Partial<EyeExamData> | undefined {
  const base = limparObjetoStrings<EyeExamData>(obj);
  if (!base) return undefined;
  if (base.pio) base.pio = limparValorNumericoMedida(base.pio) || base.pio;
  if (base.schirmer) base.schirmer = limparValorNumericoMedida(base.schirmer) || base.schirmer;
  return base;
}

function extrairTratamentosDeTopicos(topicos: TopicItem[]): {
  oral: string;
  od: string;
  oe: string;
} {
  const oral: string[] = [];
  const od: string[] = [];
  const oe: string[] = [];

  const topicosTrat = topicos.filter((t) =>
    /tratamento|prescri|medica|terap/i.test(t.titulo || '')
  );

  for (const tp of topicosTrat) {
    for (const rawItem of tp.itens || []) {
      const item = String(rawItem || '').trim();
      if (!item) continue;
      if (/\b(nenhum|sem tratamento|não foi prescrito|nao foi prescrito|sem prescri|sem medica)/i.test(item)) {
        continue;
      }
      if (/^colar\s+(elizabetano|protetor)/i.test(item)) {
        continue;
      }

      const lower = item.toLowerCase();
      const ehOral = /\b(oral|via oral|\bvo\b|comprimid|c[áa]psul|xarope|suspens[ãa]o oral|gotas orais)\b/i.test(lower);
      const mencionaOD = /\b(od|olho direito|olhos direitos)\b/i.test(lower);
      const mencionaOE = /\b(oe|olho esquerdo|olhos esquerdos)\b/i.test(lower);
      const mencionaAmbos = /\b(ao|ambos os olhos|nos dois olhos|dois olhos|bilateral|em ambos)\b/i.test(lower);

      if (ehOral && !mencionaOD && !mencionaOE && !mencionaAmbos) {
        oral.push(item);
      } else if (mencionaAmbos) {
        od.push(item);
        oe.push(item);
      } else if (mencionaOD && !mencionaOE) {
        od.push(item);
      } else if (mencionaOE && !mencionaOD) {
        oe.push(item);
      } else if (mencionaOD && mencionaOE) {
        od.push(item);
        oe.push(item);
      } else if (/\b(col[íi]rio|pomada|gel oft|lubrificante|gota|gotas|oft[áa]lmic|soro fisiol[óo]gico|limpeza ocular)\b/i.test(lower)) {
        od.push(item);
        oe.push(item);
      } else {
        oral.push(item);
      }
    }
  }

  return {
    oral: oral.join('\n'),
    od: od.join('\n'),
    oe: oe.join('\n'),
  };
}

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
  } catch (e) {
    // offline or static fallback
  }
  return { hasServerKey: false, defaultModel: 'gemini-3.8-flash' };
}

export async function transcreverAudio(
  audioBase64: string,
  mimeType = 'audio/mp3',
  cfg: GeminiConfig
): Promise<string> {
  const delays = [0, 2000, 5000];
  let ultimoErro: any = null;

  for (let i = 0; i < delays.length; i++) {
    if (delays[i] > 0) {
      await new Promise((resolve) => setTimeout(resolve, delays[i]));
    }

    try {
      const res = await fetch('/api/gemini/transcribe', {
        method: 'POST',
        headers: buildGeminiHeaders(cfg.chave),
        body: JSON.stringify({
          audioBase64,
          mimeType: normalizarMimeAudio(mimeType),
          model: cfg.modelo || 'gemini-3.8-flash',
        }),
      });

      if (res.ok) {
        const data = await res.json();
        return String(data.text || '').trim();
      }

      const data = await res.json().catch(() => ({}));
      const erroMsg = data.error || `Falha na transcrição (HTTP ${res.status})`;

      if (res.status === 413) {
        throw new Error('Áudio muito grande para envio. Grave em blocos mais curtos ou envie um arquivo menor que 3,2 MB.');
      }

      if (res.status === 400 || res.status === 401 || res.status === 403) {
        throw new Error(erroMsg);
      }

      ultimoErro = new Error(erroMsg);
    } catch (err: any) {
      const msg = String(err?.message || '');
      if (
        /400|401|403|413|muito grande|Chave GEMINI_API_KEY|API_KEY_INVALID/i.test(msg)
      ) {
        throw err;
      }
      ultimoErro = err;
    }
  }

  throw ultimoErro || new Error('Falha na transcrição após 3 tentativas.');
}

export async function transcreverBlobDireto(
  blob: Blob,
  cfg: GeminiConfig
): Promise<string> {
  if (!blob || blob.size === 0) {
    return '';
  }

  const audioBase64 = await blobParaBase64(blob);
  if (!audioBase64) {
    return '';
  }

  const mimeType = normalizarMimeAudio(blob.type || 'audio/webm');
  return await transcreverAudio(audioBase64, mimeType, cfg);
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
  const res = await fetch('/api/gemini/summarize', {
    method: 'POST',
    headers: buildGeminiHeaders(cfg.chave),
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
  const topicos: TopicItem[] = Array.isArray(r.topicos)
    ? r.topicos
        .filter((t: any) => t && t.titulo)
        .map((t: any) => ({
          titulo: String(t.titulo),
          itens: Array.isArray(t.itens) ? t.itens.map(String) : [],
        }))
    : [];

  let tratamentoOral = String(r.tratamento_oral || '').trim();
  let tratamentoOD = String(r.tratamento_topico_od || '').trim();
  let tratamentoOE = String(r.tratamento_topico_oe || '').trim();

  // Garantia de segurança: se a IA listou tratamento nos tópicos mas deixou os campos estruturados vazios,
  // recupera automaticamente para que o tratamento nunca suma do Resumo do Atendimento.
  if (!tratamentoOral && !tratamentoOD && !tratamentoOE && topicos.length > 0) {
    const fallbackTrat = extrairTratamentosDeTopicos(topicos);
    tratamentoOral = fallbackTrat.oral;
    tratamentoOD = fallbackTrat.od;
    tratamentoOE = fallbackTrat.oe;
  }

  const pacienteExtraido = limparObjetoStrings<Patient>(r.paciente_extraido);
  const exameOD = limparExameOlho(r.exame_od);
  const exameOE = limparExameOlho(r.exame_oe);
  const examesComplementares = limparObjetoStrings<ComplementaryExamData>(r.exames_complementares);

  return {
    resumo: String(r.resumo || ''),
    topicos,
    transcricao,
    queixa: String(r.queixa_principal || ''),
    diagnostico: String(r.diagnostico || ''),
    tratamentoOral,
    tratamentoOD,
    tratamentoOE,
    retornoOuAlta: String(r.retorno_ou_alta || ''),
    pacienteExtraido,
    exameOD,
    exameOE,
    examesComplementares,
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


