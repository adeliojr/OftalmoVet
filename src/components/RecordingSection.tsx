import React, { useState, useEffect, useRef } from 'react';
import {
  Mic,
  Square,
  Pause,
  Play,
  Upload,
  Settings,
  Sparkles,
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  RefreshCw,
  Loader2,
  Clock,
  FileAudio,
} from 'lucide-react';
import {
  ComplementaryExamData,
  ConsultaSummary,
  EyeExamData,
  GeminiConfig,
  Patient,
  SegmentoAudio,
} from '../types';
import { CFG_KEY, MODELO_PADRAO, PROMPT_PADRAO, RASCUNHO_KEY } from '../utils/constants';
import { fmtTempo } from '../utils/formatters';
import {
  checkGeminiStatus,
  resumirConsulta,
  transcreverBlobDireto,
} from '../services/geminiClient';
import { ConfigGeminiModal } from './modals/ConfigGeminiModal';
import { Section } from './Section';

const DURACAO_BLOCO_SEGUNDOS = 300; // 5 minutos por bloco para envio leve e seguro
const MAX_UPLOAD_BYTES = 3.2 * 1024 * 1024; // ~3.2 MB (~4.2 MB em base64, dentro do limite da Vercel)

interface RecordingSectionProps {
  patient: Patient;
  consulta: ConsultaSummary | null;
  setConsulta: React.Dispatch<React.SetStateAction<ConsultaSummary | null>>;
  chiefComplaint: string;
  diagnostico: string;
  onQueixa: (texto: string, replace?: boolean) => void;
  onDiagnostico: (texto: string, replace?: boolean) => void;
  onTratamentoOral?: (texto: string) => void;
  onTratamentoOD?: (texto: string) => void;
  onTratamentoOE?: (texto: string) => void;
  onRetornoOuAlta?: (texto: string) => void;
  onPreencherPaciente?: (dados: Partial<Patient>) => void;
  onPreencherExamesOD?: (dados: Partial<EyeExamData>) => void;
  onPreencherExamesOE?: (dados: Partial<EyeExamData>) => void;
  onPreencherExamesComplementares?: (dados: Partial<ComplementaryExamData>) => void;
  onGravando: (gravando: boolean) => void;
  permitirRascunho: boolean;
}

export const RecordingSection: React.FC<RecordingSectionProps> = ({
  patient,
  consulta,
  setConsulta,
  chiefComplaint,
  diagnostico,
  onQueixa,
  onDiagnostico,
  onTratamentoOral,
  onTratamentoOD,
  onTratamentoOE,
  onRetornoOuAlta,
  onPreencherPaciente,
  onPreencherExamesOD,
  onPreencherExamesOE,
  onPreencherExamesComplementares,
  onGravando,
  permitirRascunho,
}) => {
  const [cfg, setCfg] = useState<GeminiConfig>(() => {
    try {
      const v = localStorage.getItem(CFG_KEY);
      const parsed = v ? JSON.parse(v) : null;
      if (parsed) {
        const modeloSalvo = String(parsed.modelo || '').trim();
        const modeloValido =
          modeloSalvo && !/^gemini-(1\.|2\.|3\.5-flash|3\.7-flash)/i.test(modeloSalvo)
            ? modeloSalvo
            : MODELO_PADRAO;
        return {
          chave: parsed.chave || '',
          modelo: modeloValido,
          prompt: parsed.prompt || PROMPT_PADRAO,
        };
      }
    } catch {}
    return { chave: '', modelo: MODELO_PADRAO, prompt: PROMPT_PADRAO };
  });

  const [cfgAberto, setCfgAberto] = useState(false);
  const [temChaveServidor, setTemChaveServidor] = useState(false);

  const [gravando, setGravando] = useState(false);
  const [pausado, setPausado] = useState(false);
  const [ocupado, setOcupado] = useState(false);
  const [segundosTotais, setSegundosTotais] = useState(0);
  const [segundosNoBloco, setSegundosNoBloco] = useState(0);
  const [blocoAtualNumero, setBlocoAtualNumero] = useState(1);

  const [segmentos, setSegmentos] = useState<SegmentoAudio[]>([]);
  const [transcricao, setTranscricao] = useState<string>(() => {
    if (!permitirRascunho) return '';
    try {
      const r = localStorage.getItem(RASCUNHO_KEY);
      return r ? JSON.parse(r) : '';
    } catch {
      return '';
    }
  });

  const [status, setStatus] = useState('');
  const [erro, setErro] = useState('');
  const [verTranscricao, setVerTranscricao] = useState(false);

  const streamRef = useRef<MediaStream | null>(null);
  const recRef = useRef<MediaRecorder | null>(null);
  const currentSegmentChunksRef = useRef<Blob[]>([]);
  const timerRelRef = useRef<any>(null);
  const inicioGravacaoTotalRef = useRef<number>(0);
  const acumuladoSegundosTotalRef = useRef<number>(0);
  const inicioBlocoRef = useRef<number>(0);
  const acumuladoSegundosBlocoRef = useRef<number>(0);
  const blocoNumeroRef = useRef<number>(1);
  const blocoInicioSecRef = useRef<number>(0);
  const wakeRef = useRef<any>(null);
  const mimeRef = useRef<string>('');
  const pausadoRef = useRef(false);
  const gravandoRef = useRef(false);
  const transcricaoRef = useRef(transcricao);

  pausadoRef.current = pausado;
  gravandoRef.current = gravando;
  transcricaoRef.current = transcricao;

  useEffect(() => {
    checkGeminiStatus().then((res) => {
      setTemChaveServidor(res.hasServerKey);
    });
  }, []);

  useEffect(() => {
    if (!permitirRascunho) return;
    try {
      localStorage.setItem(RASCUNHO_KEY, JSON.stringify(consulta ? '' : transcricao));
    } catch {}
  }, [transcricao, consulta, permitirRascunho]);

  useEffect(() => {
    onGravando(gravando);
  }, [gravando, onGravando]);

  useEffect(() => {
    return () => {
      pararMidiaETimer();
    };
  }, []);

  function salvarCfg(novaCfg: GeminiConfig) {
    setCfg(novaCfg);
    try {
      localStorage.setItem(CFG_KEY, JSON.stringify(novaCfg));
    } catch {}
  }

  const configurado = !!cfg.chave || temChaveServidor;

  function detectarMimeSuportado(): string {
    const tipos = [
      'audio/webm;codecs=opus',
      'audio/webm',
      'audio/mp4',
      'audio/ogg;codecs=opus',
      'audio/ogg',
    ];
    for (const t of tipos) {
      if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported?.(t)) {
        return t;
      }
    }
    return '';
  }

  function atualizarSegmento(id: string, patch: Partial<SegmentoAudio>) {
    setSegmentos((prev) => prev.map((s) => (s.id === id ? { ...s, ...patch } : s)));
  }

  async function processarBlocoAudio(
    segId: string,
    numero: number,
    tempoInicio: string,
    tempoFim: string,
    blob: Blob
  ) {
    atualizarSegmento(segId, { status: 'transcrevendo', erroMsg: undefined });
    try {
      const textoLimpo = await transcreverBlobDireto(blob, cfg);

      if (textoLimpo) {
        const marcadorBloco = `\n\n--- [Bloco ${numero}: ${tempoInicio} às ${tempoFim}] ---\n${textoLimpo}`;
        const nova = (transcricaoRef.current + marcadorBloco).trim();
        transcricaoRef.current = nova;
        setTranscricao(nova);
      }

      atualizarSegmento(segId, {
        status: 'concluido',
        transcricao: textoLimpo || '[Nenhuma fala identificada neste bloco]',
      });
    } catch (err: any) {
      console.error(`Erro ao transcrever Bloco ${numero}:`, err);
      atualizarSegmento(segId, {
        status: 'erro',
        erroMsg: err?.message || 'Falha ao transcrever este bloco.',
      });
    }
  }

  function iniciarGravadorBloco(numero: number, inicioSeg: number) {
    if (!streamRef.current) return;

    currentSegmentChunksRef.current = [];
    blocoNumeroRef.current = numero;
    blocoInicioSecRef.current = inicioSeg;
    setBlocoAtualNumero(numero);
    setSegundosNoBloco(0);
    acumuladoSegundosBlocoRef.current = 0;
    inicioBlocoRef.current = Date.now();

    const opcoes: MediaRecorderOptions = { audioBitsPerSecond: 32000 };
    if (mimeRef.current) opcoes.mimeType = mimeRef.current;

    let rec: MediaRecorder;
    try {
      rec = new MediaRecorder(streamRef.current, opcoes);
    } catch {
      rec = new MediaRecorder(streamRef.current);
    }

    rec.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) {
        currentSegmentChunksRef.current.push(e.data);
      }
    };

    recRef.current = rec;
    rec.start(1000);
  }

  function finalizarBlocoAtualEContinuar(): Promise<void> {
    return new Promise((resolve) => {
      const rec = recRef.current;
      const numero = blocoNumeroRef.current;
      const inicioSeg = blocoInicioSecRef.current;
      const fimSeg = acumuladoSegundosTotalRef.current + (pausadoRef.current ? 0 : Math.floor((Date.now() - inicioGravacaoTotalRef.current) / 1000));

      if (!rec || rec.state === 'inactive') {
        resolve();
        return;
      }

      rec.onstop = () => {
        const chunks = [...currentSegmentChunksRef.current];
        currentSegmentChunksRef.current = [];

        if (chunks.length === 0) {
          resolve();
          return;
        }

        const blob = new Blob(chunks, { type: mimeRef.current || 'audio/webm' });
        const segId = `seg_${numero}_${Date.now()}`;
        const tempoInicio = fmtTempo(inicioSeg);
        const tempoFim = fmtTempo(Math.max(inicioSeg + 1, fimSeg));

        setSegmentos((prev) => [
          ...prev,
          {
            id: segId,
            numero,
            tempoInicio,
            tempoFim,
            segundosInicio: inicioSeg,
            segundosFim: fimSeg,
            blobWebm: blob,
            status: 'transcrevendo',
          },
        ]);

        if (gravandoRef.current) {
          iniciarGravadorBloco(numero + 1, fimSeg);
        }

        processarBlocoAudio(segId, numero, tempoInicio, tempoFim, blob).finally(resolve);
      };

      try {
        rec.stop();
      } catch {
        resolve();
      }
    });
  }

  function iniciarTimer() {
    clearInterval(timerRelRef.current);
    timerRelRef.current = setInterval(() => {
      if (pausadoRef.current || !gravandoRef.current) return;

      const decorridoTotal =
        acumuladoSegundosTotalRef.current + Math.floor((Date.now() - inicioGravacaoTotalRef.current) / 1000);
      const decorridoBloco =
        acumuladoSegundosBlocoRef.current + Math.floor((Date.now() - inicioBlocoRef.current) / 1000);

      setSegundosTotais(decorridoTotal);
      setSegundosNoBloco(decorridoBloco);

      if (decorridoBloco >= DURACAO_BLOCO_SEGUNDOS) {
        finalizarBlocoAtualEContinuar();
      }
    }, 500);
  }

  function pararMidiaETimer() {
    clearInterval(timerRelRef.current);
    if (wakeRef.current) {
      try {
        wakeRef.current.release();
      } catch {}
      wakeRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
  }

  async function iniciar() {
    setErro('');
    if (!configurado) {
      const st = await checkGeminiStatus();
      if (st.hasServerKey) {
        setTemChaveServidor(true);
      } else {
        setCfgAberto(true);
        return;
      }
    }

    if (!navigator.mediaDevices || !window.MediaRecorder) {
      setErro('Este navegador não suporta gravação de microfone.');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      streamRef.current = stream;
      mimeRef.current = detectarMimeSuportado();

      try {
        if ('wakeLock' in navigator) {
          wakeRef.current = await (navigator as any).wakeLock.request('screen');
        }
      } catch {}

      setSegmentos([]);
      setTranscricao('');
      transcricaoRef.current = '';
      setSegundosTotais(0);
      setSegundosNoBloco(0);
      acumuladoSegundosTotalRef.current = 0;
      acumuladoSegundosBlocoRef.current = 0;
      inicioGravacaoTotalRef.current = Date.now();
      setPausado(false);
      pausadoRef.current = false;
      setGravando(true);
      gravandoRef.current = true;
      setStatus('🎙️ Gravando consulta... A transcrição e o preenchimento da ficha acontecem ao finalizar.');

      iniciarGravadorBloco(1, 0);
      iniciarTimer();
    } catch (err: any) {
      console.error('Erro ao iniciar gravação:', err);
      setErro(
        err?.name === 'NotAllowedError'
          ? 'Permissão de microfone negada. Clique no cadeado ao lado do endereço do site e permita o microfone.'
          : `Não foi possível acessar o microfone: ${err?.message || 'Erro desconhecido'}`
      );
    }
  }

  function pausar() {
    if (!gravando || pausado) return;
    acumuladoSegundosTotalRef.current += Math.floor((Date.now() - inicioGravacaoTotalRef.current) / 1000);
    acumuladoSegundosBlocoRef.current += Math.floor((Date.now() - inicioBlocoRef.current) / 1000);
    try {
      recRef.current?.pause();
    } catch {}
    setPausado(true);
    pausadoRef.current = true;
    setStatus('⏸️ Gravação pausada.');
  }

  function retomar() {
    if (!gravando || !pausado) return;
    inicioGravacaoTotalRef.current = Date.now();
    inicioBlocoRef.current = Date.now();
    try {
      recRef.current?.resume();
    } catch {}
    setPausado(false);
    pausadoRef.current = false;
    setStatus('🎙️ Gravação retomada...');
  }

  function aplicarResumoNaFicha(resumo: ConsultaSummary) {
    setConsulta(resumo);
    if (resumo.queixa && !chiefComplaint.trim()) onQueixa(resumo.queixa, true);
    if (resumo.diagnostico && !diagnostico.trim()) onDiagnostico(resumo.diagnostico, true);
    if (resumo.tratamentoOral && onTratamentoOral) onTratamentoOral(resumo.tratamentoOral);
    if (resumo.tratamentoOD && onTratamentoOD) onTratamentoOD(resumo.tratamentoOD);
    if (resumo.tratamentoOE && onTratamentoOE) onTratamentoOE(resumo.tratamentoOE);
    if (resumo.retornoOuAlta && onRetornoOuAlta) onRetornoOuAlta(resumo.retornoOuAlta);
    if (resumo.pacienteExtraido && onPreencherPaciente) onPreencherPaciente(resumo.pacienteExtraido);
    if (resumo.exameOD && onPreencherExamesOD) onPreencherExamesOD(resumo.exameOD);
    if (resumo.exameOE && onPreencherExamesOE) onPreencherExamesOE(resumo.exameOE);
    if (resumo.examesComplementares && onPreencherExamesComplementares) {
      onPreencherExamesComplementares(resumo.examesComplementares);
    }
  }

  async function finalizarResumoConsulta(textoOverride?: string) {
    const textoCompleto = (textoOverride ?? transcricaoRef.current).trim();
    if (!textoCompleto) {
      setStatus('Gravação concluída, mas nenhuma fala audível foi identificada.');
      return;
    }

    setOcupado(true);
    setErro('');
    setStatus('✨ Preenchendo a ficha oftálmica automaticamente com o Gemini...');
    try {
      const resumo = await resumirConsulta(textoCompleto, patient, cfg);
      aplicarResumoNaFicha(resumo);
      setStatus('✅ Transcrição concluída e ficha preenchida automaticamente!');
    } catch (err: any) {
      console.error('Erro ao estruturar resumo:', err);
      setStatus('');
      setErro(`Não foi possível preencher a ficha automaticamente: ${err?.message || 'Falha na IA'}`);
    } finally {
      setOcupado(false);
    }
  }

  async function parar() {
    if (!gravando) return;
    setGravando(false);
    gravandoRef.current = false;
    setPausado(false);
    pausadoRef.current = false;
    setOcupado(true);
    setStatus('⏳ Transcrevendo o áudio com o Gemini...');

    const finalPromise = finalizarBlocoAtualEContinuar();
    pararMidiaETimer();
    await finalPromise;
    await finalizarResumoConsulta(transcricaoRef.current);
  }

  async function enviarArquivoAudio(e: React.ChangeEvent<HTMLInputElement>) {
    const arq = e.target.files?.[0];
    e.target.value = '';
    if (!arq) return;

    if (arq.size > MAX_UPLOAD_BYTES) {
      setErro('Arquivo acima de 3,2 MB. Para áudios muito longos, grave direto pelo app (que divide automaticamente em blocos).');
      return;
    }

    setErro('');
    setOcupado(true);
    setStatus('⏳ Transcrevendo arquivo de áudio com o Gemini...');
    try {
      const texto = await transcreverBlobDireto(arq, cfg);
      if (!texto) {
        setStatus('Nenhuma fala audível foi identificada no arquivo enviado.');
        return;
      }
      setTranscricao(texto);
      transcricaoRef.current = texto;

      setStatus('✨ Preenchendo a ficha oftálmica automaticamente...');
      const resumo = await resumirConsulta(texto, patient, cfg);
      aplicarResumoNaFicha(resumo);
      setStatus('✅ Áudio transcrito e ficha preenchida automaticamente!');
    } catch (err: any) {
      setStatus('');
      setErro(`Erro ao processar áudio: ${err?.message || 'Falha na transcrição'}`);
    } finally {
      setOcupado(false);
    }
  }

  const progressoBlocoPerc = Math.min(100, Math.round((segundosNoBloco / DURACAO_BLOCO_SEGUNDOS) * 100));

  return (
    <Section
      title="🎙️ Gravação & Transcrição Inteligente"
      subtitle="Grave a consulta ou envie um áudio para transcrever e preencher a ficha automaticamente"
      badge={
        configurado ? (
          <span className="flex items-center gap-1 text-[11px] font-semibold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-full border border-emerald-200">
            <CheckCircle2 className="w-3 h-3" /> IA Ativa · Gemini
          </span>
        ) : (
          <span className="flex items-center gap-1 text-[11px] font-semibold text-amber-700 bg-amber-50 px-2 py-0.5 rounded-full border border-amber-200">
            Configurar IA
          </span>
        )
      }
    >
      {/* Botões principais */}
      <div className="flex flex-wrap items-center gap-2.5 mb-3">
        {!gravando ? (
          <button
            disabled={ocupado}
            onClick={iniciar}
            className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-red-600 hover:bg-red-700 text-white font-semibold text-sm shadow-sm transition-all active:scale-[0.98] disabled:opacity-50"
          >
            <Mic className="w-4 h-4" />
            <span>Iniciar Gravação da Consulta</span>
          </button>
        ) : (
          <div className="flex items-center gap-2">
            {!pausado ? (
              <button
                onClick={pausar}
                className="flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-white font-semibold text-sm shadow-sm transition-all"
              >
                <Pause className="w-4 h-4" />
                <span>Pausar</span>
              </button>
            ) : (
              <button
                onClick={retomar}
                className="flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-semibold text-sm shadow-sm transition-all"
              >
                <Play className="w-4 h-4" />
                <span>Retomar</span>
              </button>
            )}
            <button
              onClick={parar}
              className="flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-semibold text-sm shadow-sm transition-all"
            >
              <Square className="w-4 h-4 fill-current" />
              <span>Finalizar e Preencher Ficha</span>
            </button>
          </div>
        )}

        <label
          className={`flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200/80 text-slate-700 font-semibold text-xs md:text-sm cursor-pointer transition-all ${
            gravando || ocupado ? 'opacity-50 pointer-events-none' : ''
          }`}
        >
          <Upload className="w-4 h-4" />
          <span>Enviar Áudio</span>
          <input type="file" accept="audio/*" className="hidden" onChange={enviarArquivoAudio} disabled={gravando || ocupado} />
        </label>

        {transcricao.trim() && !gravando && (
          <button
            disabled={ocupado}
            onClick={() => finalizarResumoConsulta()}
            className="flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 font-semibold text-xs md:text-sm transition-all disabled:opacity-50"
          >
            <Sparkles className="w-4 h-4" />
            <span>Reprocessar Ficha com IA</span>
          </button>
        )}

        <button
          onClick={() => setCfgAberto(true)}
          className="ml-auto p-2.5 rounded-xl text-slate-500 hover:text-slate-700 hover:bg-slate-100 transition-colors"
          title="Configurações de IA e Prompt"
        >
          <Settings className="w-4 h-4" />
        </button>
      </div>

      {/* Painel de gravação ativa */}
      {gravando && (
        <div className="mb-3 p-3.5 rounded-xl bg-red-50/80 border border-red-200 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className={`w-3 h-3 rounded-full ${pausado ? 'bg-amber-500' : 'bg-red-600 animate-pulse'}`} />
            <span className="font-mono font-bold text-slate-900 text-base">{fmtTempo(segundosTotais)}</span>
            <span className="text-xs font-medium text-slate-600">
              Bloco {blocoAtualNumero} ({progressoBlocoPerc}%)
            </span>
          </div>
          <div className="flex items-center gap-1.5 text-xs text-slate-500">
            <Clock className="w-3.5 h-3.5" />
            <span>Envio automático a cada 5 min</span>
          </div>
        </div>
      )}

      {/* Status e Erros */}
      {status && (
        <div className="mb-3 px-3.5 py-2.5 rounded-xl bg-blue-50 border border-blue-200 text-xs md:text-sm text-blue-800 flex items-center gap-2">
          {ocupado && <Loader2 className="w-4 h-4 animate-spin shrink-0 text-blue-600" />}
          <span>{status}</span>
        </div>
      )}

      {erro && (
        <div className="mb-3 px-3.5 py-2.5 rounded-xl bg-red-50 border border-red-200 text-xs md:text-sm text-red-700 flex items-start gap-2">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
          <span>{erro}</span>
        </div>
      )}

      {/* Lista de blocos gravados */}
      {segmentos.length > 0 && (
        <div className="mb-3 space-y-1.5">
          {segmentos.map((seg) => (
            <div
              key={seg.id}
              className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs"
            >
              <div className="flex items-center gap-2">
                <FileAudio className="w-3.5 h-3.5 text-slate-400" />
                <span className="font-semibold text-slate-700">
                  Bloco {seg.numero} ({seg.tempoInicio} - {seg.tempoFim})
                </span>
              </div>
              <div className="flex items-center gap-2">
                {seg.status === 'transcrevendo' && (
                  <span className="flex items-center gap-1 text-blue-600 font-medium">
                    <Loader2 className="w-3 h-3 animate-spin" /> Transcrevendo...
                  </span>
                )}
                {seg.status === 'concluido' && (
                  <span className="text-emerald-600 font-semibold">✓ Transcrito</span>
                )}
                {seg.status === 'erro' && (
                  <div className="flex items-center gap-2">
                    <span className="text-red-600 font-medium">{seg.erroMsg || 'Erro'}</span>
                    {seg.blobWebm && (
                      <button
                        onClick={() => processarBlocoAudio(seg.id, seg.numero, seg.tempoInicio, seg.tempoFim, seg.blobWebm!)}
                        className="flex items-center gap-1 px-2 py-0.5 rounded-md bg-red-100 hover:bg-red-200 text-red-700 font-semibold"
                      >
                        <RefreshCw className="w-3 h-3" /> Tentar novamente
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Resumo clínico gerado */}
      {consulta && (
        <div className="mb-3 p-4 rounded-xl bg-emerald-50/60 border border-emerald-200/80 space-y-2.5">
          <div className="flex items-center justify-between">
            <h4 className="text-xs font-bold uppercase tracking-wider text-emerald-800 flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5" /> Resumo Clínico da Consulta
            </h4>
            <span className="text-[11px] text-emerald-700">{consulta.geradoEm}</span>
          </div>
          {consulta.resumo && (
            <p className="text-xs md:text-sm text-slate-800 leading-relaxed whitespace-pre-wrap">{consulta.resumo}</p>
          )}
          {consulta.topicos && consulta.topicos.length > 0 && (
            <div className="grid sm:grid-cols-2 gap-2 pt-1">
              {consulta.topicos.map((topico, idx) => (
                <div key={idx} className="bg-white/80 rounded-lg p-2.5 border border-emerald-100">
                  <div className="text-xs font-bold text-slate-800 mb-1">{topico.titulo}</div>
                  <ul className="text-xs text-slate-600 space-y-0.5 list-disc list-inside">
                    {topico.itens.map((item, i) => (
                      <li key={i}>{item}</li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Transcrição completa (retrátil) */}
      {transcricao && (
        <div className="border border-slate-200 rounded-xl overflow-hidden">
          <button
            onClick={() => setVerTranscricao((v) => !v)}
            className="w-full px-3.5 py-2.5 bg-slate-50 hover:bg-slate-100 flex items-center justify-between text-xs font-semibold text-slate-700"
          >
            <span>Transcrição Completa ({transcricao.length} caracteres)</span>
            {verTranscricao ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </button>
          {verTranscricao && (
            <textarea
              className="w-full p-3 text-xs md:text-sm text-slate-800 bg-white border-t border-slate-200 focus:outline-none"
              rows={6}
              value={transcricao}
              onChange={(e) => {
                setTranscricao(e.target.value);
                transcricaoRef.current = e.target.value;
              }}
            />
          )}
        </div>
      )}

      <ConfigGeminiModal
        aberto={cfgAberto}
        onFechar={() => setCfgAberto(false)}
        cfg={cfg}
        onSalvar={salvarCfg}
        temChaveServidor={temChaveServidor}
      />
    </Section>
  );
};
