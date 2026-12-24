import type { IntonationMetrics, TurnAudioAnalysis } from './types.js';

/**
 * Dependency-free PCM analyzer. The browser decodes the recorded Blob to mono
 * PCM and passes it here; no ffmpeg or native bindings are required.
 *
 * Pipeline:
 * 1. 25 ms frames / 10 ms hop RMS in dBFS.
 * 2. Adaptive noise floor from the 10th percentile + hysteresis VAD.
 * 3. Merge short gaps, drop clicks, measure pauses >= 0.5 s.
 * 4. Relative volume stability over active frames (mean / std / P10-P90).
 * 5. Optional autocorrelation F0 estimate on active frames (experimental).
 */

const FRAME_SEC = 0.025;
const HOP_SEC = 0.01;
const MIN_SPEECH_SEC = 0.12;
const MERGE_GAP_SEC = 0.3;
const PAUSE_MIN_SEC = 0.5;
const MIN_ANALYSIS_DURATION_SEC = 0.5;
const MIN_ACTIVE_SPEECH_SEC = 0.3;
const INTONATION_MAX_SEC = 120;

export interface AnalyzePcmOptions {
  sampleRate: number;
  includeIntonation?: boolean;
}

interface Segment {
  start: number;
  end: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function round(value: number, digits = 1): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function percentile(sorted: number[], fraction: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0];
  const position = (sorted.length - 1) * fraction;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  if (lower === upper) return sorted[lower];
  const weight = position - lower;
  return sorted[lower] * (1 - weight) + sorted[upper] * weight;
}

function rmsDb(samples: Float32Array, start: number, length: number): number {
  let sum = 0;
  const end = Math.min(samples.length, start + length);
  for (let i = start; i < end; i += 1) {
    const value = samples[i];
    sum += value * value;
  }
  const count = Math.max(1, end - start);
  const rms = Math.sqrt(sum / count);
  return 20 * Math.log10(Math.max(rms, 1e-7));
}

function downsample(samples: Float32Array, sourceRate: number, targetRate: number): Float32Array {
  if (sourceRate <= targetRate) return samples;
  const ratio = sourceRate / targetRate;
  const length = Math.max(0, Math.floor(samples.length / ratio));
  const output = new Float32Array(length);
  for (let i = 0; i < length; i += 1) {
    const start = Math.floor(i * ratio);
    const end = Math.min(samples.length, Math.max(start + 1, Math.floor((i + 1) * ratio)));
    let sum = 0;
    for (let j = start; j < end; j += 1) sum += samples[j];
    output[i] = sum / (end - start);
  }
  return output;
}

function analyzeIntonation(
  samples: Float32Array,
  sampleRate: number,
  segments: Segment[],
  noiseFloorDbfs: number,
): IntonationMetrics | undefined {
  if (segments.length === 0) return undefined;
  const { samples: pcm, rate } = (() => {
    const target = 8000;
    if (sampleRate <= target) return { samples, rate: sampleRate };
    return { samples: downsample(samples, sampleRate, target), rate: target };
  })();
  if (pcm.length < Math.round(rate * 0.06)) return undefined;

  const frameLength = Math.round(rate * 0.04);
  const hop = Math.round(rate * 0.02);
  const minLag = Math.max(2, Math.floor(rate / 400));
  const maxLag = Math.min(frameLength - 2, Math.ceil(rate / 50));
  if (maxLag <= minLag) return undefined;
  const maxSamples = Math.min(pcm.length, Math.round(INTONATION_MAX_SEC * rate));
  const volumeGateDb = Math.max(noiseFloorDbfs + 8, -60);
  const frame = new Float32Array(frameLength);

  let testedFrames = 0;
  let voicedFrames = 0;
  const pitchSemitones: number[] = [];

  for (let start = 0; start + frameLength <= maxSamples; start += hop) {
    const centerSec = (start + frameLength / 2) / rate;
    const insideSpeech = segments.some(
      (segment) => centerSec >= segment.start && centerSec <= segment.end,
    );
    if (!insideSpeech) continue;

    const db = rmsDb(pcm, start, frameLength);
    if (db < volumeGateDb) continue;
    testedFrames += 1;

    let mean = 0;
    for (let i = 0; i < frameLength; i += 1) {
      frame[i] = pcm[start + i];
      mean += frame[i];
    }
    mean /= frameLength;

    const prefix = new Float64Array(frameLength + 1);
    for (let i = 0; i < frameLength; i += 1) {
      const value = frame[i] - mean;
      frame[i] = value;
      prefix[i + 1] = prefix[i] + value * value;
    }
    const totalEnergy = prefix[frameLength];
    if (totalEnergy <= 1e-8) continue;

    const lags = maxLag - minLag + 1;
    const correlations = new Float32Array(lags);
    let bestCorr = 0;
    let bestIndex = 0;
    for (let lag = minLag; lag <= maxLag; lag += 1) {
      let corr = 0;
      const limit = frameLength - lag;
      for (let i = 0; i < limit; i += 1) corr += frame[i] * frame[i + lag];
      const energyA = prefix[limit];
      const energyB = totalEnergy - prefix[lag];
      const normalized = corr / Math.sqrt(Math.max(energyA * energyB, 1e-12));
      correlations[lag - minLag] = normalized;
      if (normalized > bestCorr) {
        bestCorr = normalized;
        bestIndex = lag - minLag;
      }
    }
    if (bestCorr < 0.5) continue;

    // Prefer the shortest lag that is nearly as strong as the global maximum,
    // which avoids selecting a multiple of the true period.
    let chosen = bestIndex;
    for (let i = 0; i < lags; i += 1) {
      const value = correlations[i];
      const left = i > 0 ? correlations[i - 1] : value;
      const right = i < lags - 1 ? correlations[i + 1] : value;
      const isLocalPeak = value >= left && value >= right;
      if (isLocalPeak && value >= bestCorr * 0.88) {
        chosen = i;
        break;
      }
    }

    let refinedLag = minLag + chosen;
    if (chosen > 0 && chosen < lags - 1) {
      const left = correlations[chosen - 1];
      const center = correlations[chosen];
      const right = correlations[chosen + 1];
      const denominator = left - 2 * center + right;
      if (Math.abs(denominator) > 1e-9) {
        const delta = clamp((0.5 * (left - right)) / denominator, -0.5, 0.5);
        refinedLag += delta;
      }
    }
    const f0 = rate / refinedLag;
    if (f0 >= 50 && f0 <= 400) {
      voicedFrames += 1;
      pitchSemitones.push(12 * Math.log2(f0 / 100));
    }
  }

  if (testedFrames === 0 || voicedFrames < 4) return undefined;
  const sorted = [...pitchSemitones].sort((a, b) => a - b);
  const mean = pitchSemitones.reduce((sum, value) => sum + value, 0) / pitchSemitones.length;
  const variance =
    pitchSemitones.reduce((sum, value) => sum + (value - mean) ** 2, 0) / pitchSemitones.length;
  const pitchStd = Math.sqrt(variance);
  const range = percentile(sorted, 0.9) - percentile(sorted, 0.1);
  const meanPitchHz = 100 * 2 ** (mean / 12);

  return {
    meanPitchHz: Math.round(meanPitchHz),
    pitchStdSemitones: round(pitchStd, 2),
    pitchRangeSemitones: round(Math.max(0, range), 2),
    voicedRatio: round(voicedFrames / testedFrames, 2),
    voicedFrameCount: voicedFrames,
  };
}

export function analyzePcm(samples: Float32Array, options: AnalyzePcmOptions): TurnAudioAnalysis | null {
  const { sampleRate, includeIntonation = true } = options;
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) return null;
  const durationSec = samples.length / sampleRate;
  if (durationSec < MIN_ANALYSIS_DURATION_SEC) return null;

  const frameLength = Math.max(1, Math.round(sampleRate * FRAME_SEC));
  const hop = Math.max(1, Math.round(sampleRate * HOP_SEC));
  if (samples.length < frameLength + hop) return null;

  const frameCount = Math.floor((samples.length - frameLength) / hop) + 1;
  const dbfs = new Float64Array(frameCount);
  for (let i = 0; i < frameCount; i += 1) {
    dbfs[i] = rmsDb(samples, i * hop, frameLength);
  }

  const sorted = Array.from(dbfs).sort((a, b) => a - b);
  const noiseFloor = clamp(percentile(sorted, 0.1), -70, -40);
  const enterThreshold = Math.max(noiseFloor + 12, -55);
  const exitThreshold = Math.max(noiseFloor + 8, -60);

  const rawSegments: Segment[] = [];
  let speaking = false;
  let segmentStartFrame = 0;
  for (let i = 0; i < frameCount; i += 1) {
    const db = dbfs[i];
    if (!speaking && db >= enterThreshold) {
      speaking = true;
      segmentStartFrame = i;
    } else if (speaking && db <= exitThreshold) {
      const startSec = (segmentStartFrame * hop) / sampleRate;
      const endSec = ((i - 1) * hop + frameLength) / sampleRate;
      if (endSec > startSec) rawSegments.push({ start: startSec, end: endSec });
      speaking = false;
    }
  }
  if (speaking) {
    const startSec = (segmentStartFrame * hop) / sampleRate;
    const endSec = Math.min(durationSec, ((frameCount - 1) * hop + frameLength) / sampleRate);
    if (endSec > startSec) rawSegments.push({ start: startSec, end: endSec });
  }

  const filtered = rawSegments.filter((segment) => segment.end - segment.start >= MIN_SPEECH_SEC);
  const segments: Segment[] = [];
  for (const segment of [...filtered].sort((a, b) => a.start - b.start)) {
    const previous = segments[segments.length - 1];
    if (previous && segment.start - previous.end < MERGE_GAP_SEC) {
      previous.end = Math.max(previous.end, segment.end);
    } else {
      segments.push({ ...segment });
    }
  }
  if (segments.length === 0) return null;

  const activeSpeechSec = segments.reduce((sum, segment) => sum + (segment.end - segment.start), 0);
  if (activeSpeechSec < MIN_ACTIVE_SPEECH_SEC) return null;

  const leadingSilenceSec = Math.max(0, segments[0].start);
  const trailingSilenceSec = Math.max(0, durationSec - segments[segments.length - 1].end);
  let pauseCount = 0;
  let totalPauseSec = 0;
  let longestPauseSec = 0;
  for (let i = 1; i < segments.length; i += 1) {
    const gap = Math.max(0, segments[i].start - segments[i - 1].end);
    if (gap >= PAUSE_MIN_SEC) {
      pauseCount += 1;
      totalPauseSec += gap;
      longestPauseSec = Math.max(longestPauseSec, gap);
    }
  }

  const activeDb: number[] = [];
  let segmentIndex = 0;
  for (let i = 0; i < frameCount; i += 1) {
    const centerSec = (i * hop + frameLength / 2) / sampleRate;
    while (segmentIndex < segments.length && centerSec > segments[segmentIndex].end) {
      segmentIndex += 1;
    }
    if (segmentIndex >= segments.length) break;
    if (centerSec >= segments[segmentIndex].start) activeDb.push(dbfs[i]);
  }
  if (activeDb.length < 5) return null;

  const meanVolumeDbfs = activeDb.reduce((sum, value) => sum + value, 0) / activeDb.length;
  const volumeVariance =
    activeDb.reduce((sum, value) => sum + (value - meanVolumeDbfs) ** 2, 0) / activeDb.length;
  const volumeStdDb = Math.sqrt(volumeVariance);
  const activeSorted = [...activeDb].sort((a, b) => a - b);
  const volumeRangeDb = percentile(activeSorted, 0.9) - percentile(activeSorted, 0.1);

  const intonation = includeIntonation
    ? analyzeIntonation(samples, sampleRate, segments, noiseFloor)
    : undefined;

  return {
    version: 1,
    method: 'pcm-rms-v1',
    durationSec: round(durationSec, 2),
    sampleRate: Math.round(sampleRate),
    activeSpeechSec: round(activeSpeechSec, 2),
    speechRatio: round(clamp((activeSpeechSec / durationSec) * 100, 0, 100), 1),
    pauseCount,
    totalPauseSec: round(totalPauseSec, 2),
    longestPauseSec: round(longestPauseSec, 2),
    pauseRatio: round(clamp((totalPauseSec / durationSec) * 100, 0, 100), 1),
    leadingSilenceSec: round(leadingSilenceSec, 2),
    trailingSilenceSec: round(trailingSilenceSec, 2),
    noiseFloorDbfs: round(noiseFloor, 1),
    meanVolumeDbfs: round(meanVolumeDbfs, 1),
    volumeRangeDb: round(Math.max(0, volumeRangeDb), 1),
    volumeStdDb: round(volumeStdDb, 1),
    intonation,
  };
}
