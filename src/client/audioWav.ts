/**
 * Convert a browser-recorded audio Blob (typically webm/opus) into 16-bit mono
 * PCM WAV without ffmpeg, so OpenAI-compatible voice-clone endpoints accept it.
 * If decoding fails, the original Blob is returned unchanged.
 */
function decodeWithContext(context: BaseAudioContext, bytes: ArrayBuffer): Promise<AudioBuffer> {
  return new Promise<AudioBuffer>((resolve, reject) => {
    let settled = false;
    const ok = (buffer: AudioBuffer) => {
      if (settled) return;
      settled = true;
      resolve(buffer);
    };
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      reject(error instanceof Error ? error : new Error(String(error)));
    };
    try {
      const maybePromise = context.decodeAudioData(bytes.slice(0), ok, fail);
      if (maybePromise && typeof maybePromise.then === 'function') {
        maybePromise.then(ok, fail);
      }
    } catch (error) {
      fail(error);
    }
  });
}

async function decodeBlob(bytes: ArrayBuffer, sampleRate: number): Promise<AudioBuffer | null> {
  if (typeof window === 'undefined') return null;
  const offlineCtor =
    window.OfflineAudioContext ??
    (window as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext }).webkitOfflineAudioContext;
  if (offlineCtor) {
    try {
      const context = new offlineCtor(1, 1, sampleRate);
      return await decodeWithContext(context, bytes);
    } catch {
      // Fall through to a regular AudioContext for codecs OfflineAudioContext rejects.
    }
  }
  const audioCtor =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!audioCtor) return null;
  const context = new audioCtor();
  try {
    return await decodeWithContext(context, bytes);
  } finally {
    try {
      await context.close();
    } catch {
      // ignore close errors
    }
  }
}

function writeAscii(view: DataView, offset: number, text: string): void {
  for (let i = 0; i < text.length; i += 1) {
    view.setUint8(offset + i, text.charCodeAt(i));
  }
}

export function encodePcm16Wav(samples: Float32Array, sampleRate: number): Blob {
  const dataSize = samples.length * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(view, 8, 'WAVE');
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(view, 36, 'data');
  view.setUint32(40, dataSize, true);
  let offset = 44;
  for (let i = 0; i < samples.length; i += 1) {
    const sample = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
    offset += 2;
  }
  return new Blob([buffer], { type: 'audio/wav' });
}

export interface WavConversionResult {
  blob: Blob;
  converted: boolean;
}

export async function convertBlobToWav(source: Blob, targetSampleRate = 24000): Promise<WavConversionResult> {
  if (!source || source.size === 0) return { blob: source, converted: false };
  try {
    const bytes = await source.arrayBuffer();
    const audioBuffer = await decodeBlob(bytes, targetSampleRate);
    if (!audioBuffer || audioBuffer.length === 0) return { blob: source, converted: false };
    const channels = Math.max(1, audioBuffer.numberOfChannels);
    const length = audioBuffer.length;
    const mono = new Float32Array(length);
    for (let channel = 0; channel < channels; channel += 1) {
      const data = audioBuffer.getChannelData(channel);
      for (let i = 0; i < length; i += 1) {
        mono[i] += data[i] / channels;
      }
    }
    return { blob: encodePcm16Wav(mono, audioBuffer.sampleRate), converted: true };
  } catch (error) {
    console.warn('[voice-sample] WAV conversion failed, uploading original blob:', error);
    return { blob: source, converted: false };
  }
}
