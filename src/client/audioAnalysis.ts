import { analyzePcm } from '../shared/audioAnalysis';
import type { TurnAudioAnalysis } from '../shared/types';

/**
 * Decode a recorded Blob with Web Audio (no ffmpeg / native deps) and run the
 * shared PCM analyzer. Any decode or analysis failure returns null so the
 * answer can still be submitted without acoustic metrics.
 */
export async function analyzeRecordedAudio(blob: Blob): Promise<TurnAudioAnalysis | null> {
  if (!blob || blob.size === 0) return null;
  try {
    const bytes = await blob.arrayBuffer();
    const audioBuffer = await decodeBlob(bytes);
    if (!audioBuffer || audioBuffer.length === 0) return null;

    const channels = Math.max(1, audioBuffer.numberOfChannels);
    const length = audioBuffer.length;
    const mono = new Float32Array(length);
    for (let channel = 0; channel < channels; channel += 1) {
      const data = audioBuffer.getChannelData(channel);
      for (let i = 0; i < length; i += 1) {
        mono[i] += data[i] / channels;
      }
    }

    return analyzePcm(mono, {
      sampleRate: audioBuffer.sampleRate,
      includeIntonation: true,
    });
  } catch (error) {
    console.warn('[audio-analysis] decode/analyze failed, submitting without metrics:', error);
    return null;
  }
}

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
      // Pass a copy because decodeAudioData detaches the input buffer.
      const maybePromise = context.decodeAudioData(bytes.slice(0), ok, fail);
      if (maybePromise && typeof maybePromise.then === 'function') {
        maybePromise.then(ok, fail);
      }
    } catch (error) {
      fail(error);
    }
  });
}

async function decodeBlob(bytes: ArrayBuffer): Promise<AudioBuffer | null> {
  if (typeof window === 'undefined') return null;

  const offlineCtor =
    window.OfflineAudioContext ??
    (window as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext }).webkitOfflineAudioContext;
  if (offlineCtor) {
    try {
      // 16 kHz is enough for speech RMS and pitch analysis and keeps memory low.
      const context = new offlineCtor(1, 1, 16000);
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
