import lamejs from 'lamejs';

export interface WavChunk {
  base64: string;
  mimeType: 'audio/wav';
  durationSec: number;
}

export interface Mp3ConversionResult {
  mp3Blob: Blob;
  mp3Base64: string;
  size: number;
  wavChunks: WavChunk[];
}

export async function converterParaMp3Browser(
  audioInput: Blob | ArrayBuffer,
  targetSampleRate = 16000,
  targetKbps = 32,
  maxWavChunkSeconds = 60
): Promise<Mp3ConversionResult> {
  const arrayBuffer = audioInput instanceof Blob ? await audioInput.arrayBuffer() : audioInput;

  // 1. Decode audio using Web Audio API
  const AudioCtxClass = window.AudioContext || (window as any).webkitAudioContext;
  const tempCtx = new AudioCtxClass();
  let audioBuffer: AudioBuffer;
  try {
    audioBuffer = await tempCtx.decodeAudioData(arrayBuffer.slice(0));
  } finally {
    try {
      await tempCtx.close();
    } catch {}
  }

  // 2. Resample to 16 kHz 1-channel mono using OfflineAudioContext
  const totalSamples = Math.ceil(audioBuffer.duration * targetSampleRate);
  const offlineCtx = new OfflineAudioContext(1, Math.max(1, totalSamples), targetSampleRate);
  const source = offlineCtx.createBufferSource();
  source.buffer = audioBuffer;
  source.connect(offlineCtx.destination);
  source.start(0);

  const renderedBuffer = await offlineCtx.startRendering();
  const float32Samples = renderedBuffer.getChannelData(0);

  // 3. Convert Float32Array (-1.0 to 1.0) to 16-bit PCM Int16Array
  const int16Samples = new Int16Array(float32Samples.length);
  for (let i = 0; i < float32Samples.length; i++) {
    const s = Math.max(-1, Math.min(1, float32Samples[i]));
    int16Samples[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }

  // 4. Generate 16-bit PCM WAV chunks (<= 60s each, compliant with DeepSeek ASR 120s / 8MiB limits)
  const samplesPerChunk = maxWavChunkSeconds * targetSampleRate;
  const minTailSamples = Math.floor(targetSampleRate * 0.1);
  const wavChunks: WavChunk[] = [];

  for (let start = 0; start < int16Samples.length; start += samplesPerChunk) {
    const end = Math.min(int16Samples.length, start + samplesPerChunk);
    const slice = int16Samples.subarray(start, end);
    if (wavChunks.length > 0 && slice.length < minTailSamples) {
      continue;
    }
    const wavBlob = encodeWav16BitMono(slice, targetSampleRate);
    const base64 = await blobToBase64(wavBlob);
    wavChunks.push({
      base64,
      mimeType: 'audio/wav',
      durationSec: Number((slice.length / targetSampleRate).toFixed(2)),
    });
  }

  // 5. Encode to 32 kbps MP3 with lamejs (Mono, 16000 Hz) for local playback & download
  let mp3Blob: Blob;
  let mp3Base64 = '';
  try {
    const EncoderClass =
      (lamejs as any).Mp3Encoder ||
      (lamejs as any).default?.Mp3Encoder ||
      (window as any).lamejs?.Mp3Encoder;
    if (!EncoderClass) {
      throw new Error('Biblioteca lamejs não foi carregada corretamente no navegador.');
    }

    const mp3encoder = new EncoderClass(1, targetSampleRate, targetKbps);
    const mp3Data: Uint8Array[] = [];
    const sampleBlockSize = 1152; // Frame size for MP3

    for (let i = 0; i < int16Samples.length; i += sampleBlockSize) {
      const chunk = int16Samples.subarray(i, i + sampleBlockSize);
      const mp3buf = mp3encoder.encodeBuffer(chunk);
      if (mp3buf && mp3buf.length > 0) {
        mp3Data.push(new Uint8Array(mp3buf));
      }
    }

    const mp3buf = mp3encoder.flush();
    if (mp3buf && mp3buf.length > 0) {
      mp3Data.push(new Uint8Array(mp3buf));
    }

    mp3Blob = new Blob(mp3Data as BlobPart[], { type: 'audio/mp3' });
    mp3Base64 = await blobToBase64(mp3Blob);
  } catch (mp3Err) {
    console.warn('Falha ao codificar MP3 com lamejs; usando áudio original/WAV:', mp3Err);
    mp3Blob = audioInput instanceof Blob ? audioInput : new Blob([audioInput], { type: 'audio/webm' });
  }

  return {
    mp3Blob,
    mp3Base64,
    size: mp3Blob.size,
    wavChunks,
  };
}

function encodeWav16BitMono(samples: Int16Array, sampleRate: number): Blob {
  const dataLength = samples.length * 2;
  const buffer = new ArrayBuffer(44 + dataLength);
  const view = new DataView(buffer);

  const writeString = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeString(0, 'RIFF');
  view.setUint32(4, 36 + dataLength, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true); // Subchunk1Size (16 for PCM)
  view.setUint16(20, 1, true); // AudioFormat (1 = PCM)
  view.setUint16(22, 1, true); // NumChannels (1 = Mono)
  view.setUint32(24, sampleRate, true); // SampleRate
  view.setUint32(28, sampleRate * 2, true); // ByteRate = SampleRate * NumChannels * BitsPerSample/8
  view.setUint16(32, 2, true); // BlockAlign = NumChannels * BitsPerSample/8
  view.setUint16(34, 16, true); // BitsPerSample (16-bit)
  writeString(36, 'data');
  view.setUint32(40, dataLength, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i++) {
    view.setInt16(offset, samples[i], true);
    offset += 2;
  }

  return new Blob([buffer], { type: 'audio/wav' });
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const res = reader.result as string;
      const base64 = res.includes(',') ? res.split(',')[1] : res;
      resolve(base64);
    };
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}
