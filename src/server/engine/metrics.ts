import type {
  AudioAggregateMetrics,
  IntonationMetrics,
  ObjectiveMetrics,
  PracticeSuggestion,
  SpeechTargets,
  Turn,
  TurnAudioAnalysis,
  TurnDeliveryMetrics,
} from '../../shared/types.js';
import {
  DEFAULT_SPEECH_TARGETS,
  FILLER_WORDS,
  countSpeechUnits,
  nonWhitespaceLength,
  scanFillers,
} from '../../shared/speech.js';

export { FILLER_WORDS };

function round(value: number, digits = 1): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function clampScore(value: number): number {
  return Math.max(1, Math.min(5, Math.round(value * 10) / 10));
}

function weightedMean(items: { weight: number; value: number }[]): number | null {
  const totalWeight = items.reduce((sum, item) => sum + Math.max(0, item.weight), 0);
  if (totalWeight <= 0) return null;
  return items.reduce((sum, item) => sum + Math.max(0, item.weight) * item.value, 0) / totalWeight;
}

/** Per-turn delivery metrics: speech units / rates, filler spans, and acoustic analysis. */
export function computeTurnDeliveryMetrics(turns: Turn[]): TurnDeliveryMetrics[] {
  return turns.map((turn) => {
    const transcript = turn.transcript ?? '';
    const speechUnits = countSpeechUnits(transcript);
    const fillers = scanFillers(transcript);
    const fillerRatio = speechUnits > 0 ? (fillers.count / speechUnits) * 100 : 0;
    const analysis = turn.audioAnalysis;

    let rate = 0;
    let rateWithPauses = 0;
    if (speechUnits >= 8) {
      if (analysis && analysis.activeSpeechSec >= 0.8) {
        rate = (speechUnits / analysis.activeSpeechSec) * 60;
        if (analysis.durationSec > 0) rateWithPauses = (speechUnits / analysis.durationSec) * 60;
      } else if (!analysis && turn.durationSec >= 0.8) {
        // Backwards compatibility for recordings made before acoustic analysis existed.
        rate = (speechUnits / turn.durationSec) * 60;
        rateWithPauses = rate;
      }
    }

    return {
      turnId: turn.id,
      speechUnits,
      speechRateCharsPerMin: Math.round(rate),
      speechRateWithPausesCharsPerMin: Math.round(rateWithPauses),
      fillerCount: fillers.count,
      fillerRatio: round(fillerRatio),
      fillerWords: fillers.words,
      fillerSpans: fillers.spans,
      audio: analysis,
    };
  });
}

function aggregateVolume(analyses: TurnAudioAnalysis[]): {
  meanVolumeDbfs: number;
  volumeRangeDb: number;
  volumeStdDb: number;
} | null {
  const items = analyses
    .filter((item) => item.activeSpeechSec > 0)
    .map((item) => ({ weight: item.activeSpeechSec, item }));
  const mean = weightedMean(items.map(({ weight, item }) => ({ weight, value: item.meanVolumeDbfs })));
  if (mean === null) return null;
  const varianceItems = items.map(({ weight, item }) => ({
    weight,
    value: item.volumeStdDb ** 2 + (item.meanVolumeDbfs - mean) ** 2,
  }));
  const variance = weightedMean(varianceItems) ?? 0;
  const range = weightedMean(
    items.map(({ weight, item }) => ({ weight, value: item.volumeRangeDb })),
  );
  return {
    meanVolumeDbfs: round(mean, 1),
    volumeRangeDb: round(range ?? 0, 1),
    volumeStdDb: round(Math.sqrt(Math.max(0, variance)), 1),
  };
}

function aggregateIntonation(analyses: TurnAudioAnalysis[]): IntonationMetrics | null {
  const items = analyses
    .filter((item) => item.intonation && item.activeSpeechSec > 0)
    .map((item) => ({
      weight: item.activeSpeechSec,
      intonation: item.intonation as IntonationMetrics,
    }));
  const totalWeight = items.reduce((sum, item) => sum + item.weight, 0);
  if (items.length === 0 || totalWeight <= 0) return null;

  const semitones = (hz: number) => 12 * Math.log2(Math.max(40, hz) / 100);
  const meanSemitone =
    items.reduce((sum, item) => sum + item.weight * semitones(item.intonation.meanPitchHz), 0) /
    totalWeight;
  const variance =
    items.reduce((sum, item) => {
      const offset = semitones(item.intonation.meanPitchHz) - meanSemitone;
      return sum + item.weight * (item.intonation.pitchStdSemitones ** 2 + offset ** 2);
    }, 0) / totalWeight;
  const range =
    items.reduce((sum, item) => sum + item.weight * item.intonation.pitchRangeSemitones, 0) /
    totalWeight;
  const voicedRatio =
    items.reduce((sum, item) => sum + item.weight * item.intonation.voicedRatio, 0) / totalWeight;
  const voicedFrameCount = items.reduce((sum, item) => sum + item.intonation.voicedFrameCount, 0);

  return {
    meanPitchHz: Math.round(100 * 2 ** (meanSemitone / 12)),
    pitchStdSemitones: round(Math.sqrt(Math.max(0, variance)), 2),
    pitchRangeSemitones: round(range, 2),
    voicedRatio: round(voicedRatio, 2),
    voicedFrameCount,
  };
}

function aggregateAudio(turns: Turn[]): AudioAggregateMetrics | undefined {
  const analyses = turns
    .map((turn) => turn.audioAnalysis)
    .filter((item): item is TurnAudioAnalysis => Boolean(item));
  if (analyses.length === 0) return undefined;

  const totalAudioDurationSec = analyses.reduce((sum, item) => sum + item.durationSec, 0);
  const activeSpeechSec = analyses.reduce((sum, item) => sum + item.activeSpeechSec, 0);
  const totalPauseSec = analyses.reduce((sum, item) => sum + item.totalPauseSec, 0);
  const longestPauseSec = Math.max(0, ...analyses.map((item) => item.longestPauseSec));
  const pauseCount = analyses.reduce((sum, item) => sum + item.pauseCount, 0);
  const volume = aggregateVolume(analyses) ?? {
    meanVolumeDbfs: 0,
    volumeRangeDb: 0,
    volumeStdDb: 0,
  };

  return {
    recordedTurnCount: turns.filter((turn) => Boolean(turn.audioFile)).length,
    audioTurnCount: analyses.length,
    totalAudioDurationSec: round(totalAudioDurationSec, 1),
    activeSpeechSec: round(activeSpeechSec, 1),
    speechRatio: round(totalAudioDurationSec > 0 ? (activeSpeechSec / totalAudioDurationSec) * 100 : 0, 1),
    pauseCount,
    totalPauseSec: round(totalPauseSec, 1),
    longestPauseSec: round(longestPauseSec, 2),
    pauseRatio: round(totalAudioDurationSec > 0 ? (totalPauseSec / totalAudioDurationSec) * 100 : 0, 1),
    ...volume,
    intonation: aggregateIntonation(analyses),
  };
}

export function computeObjectiveMetrics(turns: Turn[]): ObjectiveMetrics {
  const answered = turns.filter((turn) => (turn.transcript ?? '').trim().length > 0);
  const totalChars = answered.reduce((sum, turn) => sum + nonWhitespaceLength(turn.transcript), 0);
  const totalAnswerDurationSec = answered.reduce(
    (sum, turn) => sum + Math.max(0, turn.durationSec),
    0,
  );

  const allTurnMetrics = computeTurnDeliveryMetrics(turns);
  const metricsByTurn = new Map(allTurnMetrics.map((item) => [item.turnId, item]));
  const answeredMetrics = answered
    .map((turn) => metricsByTurn.get(turn.id))
    .filter((item): item is TurnDeliveryMetrics => Boolean(item));

  const fillerWords: Record<string, number> = {};
  let fillerCount = 0;
  for (const metric of answeredMetrics) {
    for (const [word, count] of Object.entries(metric.fillerWords)) {
      fillerWords[word] = (fillerWords[word] ?? 0) + count;
      fillerCount += count;
    }
  }
  const totalSpeechUnits = answeredMetrics.reduce((sum, item) => sum + item.speechUnits, 0);
  const fillerRatio = totalSpeechUnits > 0 ? (fillerCount / totalSpeechUnits) * 100 : 0;
  const avgAnswerChars = answered.length > 0 ? totalChars / answered.length : 0;

  // Effective speech rate uses active speech time from acoustic analysis,
  // excluding silence and pauses. Falls back to recording duration for old sessions.
  const audioRated = answeredMetrics.filter(
    (item) => item.audio && item.speechUnits >= 8 && item.audio.activeSpeechSec >= 0.8,
  );
  let speechRateCharsPerMin = 0;
  if (audioRated.length > 0) {
    const units = audioRated.reduce((sum, item) => sum + item.speechUnits, 0);
    const active = audioRated.reduce((sum, item) => sum + (item.audio?.activeSpeechSec ?? 0), 0);
    speechRateCharsPerMin = active > 0 ? (units / active) * 60 : 0;
  } else {
    const timed = answered.filter(
      (turn) => !turn.audioAnalysis && turn.durationSec >= 0.8 && countSpeechUnits(turn.transcript) >= 8,
    );
    const units = timed.reduce((sum, turn) => sum + countSpeechUnits(turn.transcript), 0);
    const durations = timed.reduce((sum, turn) => sum + turn.durationSec, 0);
    speechRateCharsPerMin = durations > 0 ? (units / durations) * 60 : 0;
  }

  const audio = aggregateAudio(turns);

  return {
    answerCount: answered.length,
    totalAnswerDurationSec: round(totalAnswerDurationSec, 1),
    totalChars,
    speechRateCharsPerMin: Math.round(speechRateCharsPerMin),
    fillerCount,
    fillerRatio: round(fillerRatio),
    fillerWords,
    avgAnswerChars: Math.round(avgAnswerChars),
    ...(audio ? { audio } : {}),
  };
}

export interface FluencyScoreResult {
  score: number;
  comment: string;
}

function rateScoreOf(rate: number, targets: SpeechTargets): number {
  if (rate <= 0) return 3;
  const band = Math.max(20, targets.speechRateMax - targets.speechRateMin);
  if (rate >= targets.speechRateMin && rate <= targets.speechRateMax) return 5;
  if (rate >= targets.speechRateMin - band * 0.35 && rate <= targets.speechRateMax + band * 0.35) return 4;
  if (rate >= targets.speechRateMin - band * 0.7 && rate <= targets.speechRateMax + band * 0.7) return 3;
  if (rate >= targets.speechRateMin - band * 1.1 && rate <= targets.speechRateMax + band * 1.1) return 2;
  return 1;
}

function pauseScoreOf(audio: AudioAggregateMetrics, targets: SpeechTargets): number {
  const longRatio = targets.pauseMaxSec > 0 ? audio.longestPauseSec / targets.pauseMaxSec : 0;
  const shareRatio = targets.pauseRatioMaxPct > 0 ? audio.pauseRatio / targets.pauseRatioMaxPct : 0;
  const worst = Math.max(longRatio, shareRatio);
  if (audio.pauseCount === 0) return 5;
  if (worst <= 1) return 5;
  if (worst <= 1.5) return 4;
  if (worst <= 2) return 3;
  if (worst <= 3) return 2;
  return 1;
}

function volumeScoreOf(audio: AudioAggregateMetrics, targets: SpeechTargets): number {
  const stdRatio = targets.volumeStdMaxDb > 0 ? audio.volumeStdDb / targets.volumeStdMaxDb : 0;
  const rangeRatio = targets.volumeRangeMaxDb > 0 ? audio.volumeRangeDb / targets.volumeRangeMaxDb : 0;
  const worst = Math.max(stdRatio, rangeRatio);
  if (worst <= 1) return 5;
  if (worst <= 1.4) return 4;
  if (worst <= 1.8) return 3;
  if (worst <= 2.4) return 2;
  return 1;
}

function fillerScoreOf(ratio: number, targets: SpeechTargets): number {
  const max = targets.fillerRatioMaxPer100;
  if (ratio <= max * 0.33) return 5;
  if (ratio <= max) return 4;
  if (ratio <= max * 2) return 3;
  if (ratio <= max * 3.3) return 2;
  return 1;
}

/** Rule-based fluency score on the rubric's 1-5 anchor scale. */
export function scoreFluency(
  metrics: ObjectiveMetrics,
  targets: SpeechTargets = DEFAULT_SPEECH_TARGETS,
): FluencyScoreResult {
  if (metrics.answerCount === 0 || metrics.totalChars === 0) {
    return { score: 1, comment: '没有可评估的回答转写内容。' };
  }

  const rateScore = rateScoreOf(metrics.speechRateCharsPerMin, targets);
  const fillerScore = fillerScoreOf(metrics.fillerRatio, targets);

  let completenessScore: number;
  if (metrics.avgAnswerChars >= 120) completenessScore = 4.5;
  else if (metrics.avgAnswerChars >= 70) completenessScore = 4;
  else if (metrics.avgAnswerChars >= 40) completenessScore = 3;
  else if (metrics.avgAnswerChars >= 20) completenessScore = 2;
  else completenessScore = 1;

  const audio = metrics.audio;
  let score: number;
  const parts: string[] = [];
  if (audio) {
    const pauseScore = pauseScoreOf(audio, targets);
    const volumeScore = volumeScoreOf(audio, targets);
    score = clampScore(
      rateScore * 0.3 +
        pauseScore * 0.2 +
        volumeScore * 0.1 +
        fillerScore * 0.2 +
        completenessScore * 0.2,
    );
    parts.push(
      `有效语速约 ${metrics.speechRateCharsPerMin} 字/分钟（参考 ${targets.speechRateMin}–${targets.speechRateMax}，已剔除停顿与静音）`,
    );
    parts.push(
      audio.pauseCount > 0
        ? `内部停顿 ${audio.pauseCount} 次、最长 ${audio.longestPauseSec}s、停顿占比 ${audio.pauseRatio}%（参考 ≤${targets.pauseMaxSec}s、≤${targets.pauseRatioMaxPct}%）`
        : '未检测到 0.5 秒以上的明显内部停顿',
    );
    parts.push(
      `音量稳定性属相对指标（波动标准差 ${audio.volumeStdDb} dB、P10–P90 跨度 ${audio.volumeRangeDb} dB，参考 ≤${targets.volumeStdMaxDb} dB、≤${targets.volumeRangeMaxDb} dB）`,
    );
  } else {
    score = clampScore(rateScore * 0.4 + fillerScore * 0.4 + completenessScore * 0.2);
    parts.push(
      metrics.speechRateCharsPerMin > 0
        ? `语速约 ${metrics.speechRateCharsPerMin} 字/分钟（参考 ${targets.speechRateMin}–${targets.speechRateMax}，无语音分析，按总时长估算）`
        : '本次缺少可分析的录音，暂无有效语速、停顿与音量数据',
    );
  }

  const topFillers = Object.entries(metrics.fillerWords)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([word, count]) => `“${word}”${count}次`)
    .join('、');
  parts.push(
    `口头禅 ${metrics.fillerCount} 次（约 ${metrics.fillerRatio} 次/百字，参考 ≤${targets.fillerRatioMaxPer100}）${topFillers ? `，主要是${topFillers}` : ''}`,
  );
  parts.push(`平均每次回答 ${metrics.avgAnswerChars} 字`);
  parts.push('该分数由本地规则计算，仅作客观参考。');

  return { score, comment: parts.join('；') };
}

function topFillerText(metrics: ObjectiveMetrics): string {
  return Object.entries(metrics.fillerWords)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([word, count]) => `“${word}”${count}次`)
    .join('、');
}

/** Deterministic practice plan derived from the weakest delivery signals. */
export function buildPracticePlan(
  metrics: ObjectiveMetrics,
  targets: SpeechTargets = DEFAULT_SPEECH_TARGETS,
  turnMetrics: TurnDeliveryMetrics[] = [],
): PracticeSuggestion[] {
  const suggestions: PracticeSuggestion[] = [];
  if (metrics.answerCount === 0) return suggestions;

  const audio = metrics.audio;
  const rate = metrics.speechRateCharsPerMin;
  if (rate > 0 && rate < targets.speechRateMin) {
    suggestions.push({
      id: 'rate-slow',
      metric: 'rate',
      title: `把有效语速提到 ${targets.speechRateMin}–${targets.speechRateMax} 字/分钟`,
      detail: `本次有效语速约 ${rate} 字/分钟。开口前先用 3 个关键词定提纲，每点用“结论 + 一条依据”两句话说完；每天跟读一段目标语速的范文 1 分钟，再用同一段文档限时复述。`,
    });
  } else if (rate > targets.speechRateMax) {
    suggestions.push({
      id: 'rate-fast',
      metric: 'rate',
      title: '放慢有效语速，给重点留出停顿',
      detail: `本次有效语速约 ${rate} 字/分钟，高于参考上限 ${targets.speechRateMax}。每讲完一个分句刻意停 0.3–0.5 秒，遇到数字或结论主动降速；先用“一句话结论”开头，再展开依据。`,
    });
  }

  if (audio && (audio.longestPauseSec > targets.pauseMaxSec || audio.pauseRatio > targets.pauseRatioMaxPct)) {
    suggestions.push({
      id: 'pause-trim',
      metric: 'pause',
      title: '用短停和过渡句替代长卡顿',
      detail: `最长停顿 ${audio.longestPauseSec}s、停顿占比 ${audio.pauseRatio}%（参考 ≤${targets.pauseMaxSec}s、≤${targets.pauseRatioMaxPct}%）。卡住时先说“这一点分两方面/我举个文档里的例子”，把长停顿拆成 2–3 个 0.5 秒内的短停；把要点写成关键词卡片放在手边。`,
    });
  }

  if (audio && (audio.volumeStdDb > targets.volumeStdMaxDb || audio.volumeRangeDb > targets.volumeRangeMaxDb)) {
    suggestions.push({
      id: 'volume-stability',
      metric: 'volume',
      title: '让音量更平稳，句尾不要突然变轻',
      detail: `活跃语音音量波动标准差 ${audio.volumeStdDb} dB、P10–P90 跨度 ${audio.volumeRangeDb} dB（参考 ≤${targets.volumeStdMaxDb} dB / ≤${targets.volumeRangeMaxDb} dB）。保持话筒与嘴的距离稳定，每句开头轻吸气、句尾收住气息；录音后回听检查大小声。注：音量仅比较本次录音内的相对稳定性。`,
    });
  }

  if (metrics.fillerRatio > targets.fillerRatioMaxPer100) {
    const topText = topFillerText(metrics);
    const worstTurn = [...turnMetrics]
      .filter((item) => item.fillerCount > 0)
      .sort((a, b) => b.fillerCount - a.fillerCount)[0];
    const worstNote = worstTurn
      ? `集中在第 ${turnMetrics.findIndex((item) => item.turnId === worstTurn.turnId) + 1} 轮（${worstTurn.fillerCount} 次）`
      : '';
    suggestions.push({
      id: 'filler-trim',
      metric: 'filler',
      title: '用停顿替换口头禅',
      detail: `本次口头禅 ${metrics.fillerCount} 次（约 ${metrics.fillerRatio} 次/百字，参考 ≤${targets.fillerRatioMaxPer100}）${topText ? `，主要是${topText}` : ''}${worstNote ? `，${worstNote}` : ''}。回听报告里高亮的词，遇到想说的话先停半秒；用“第一/第二/所以”等结构词替代“然后/就是/那个”。`,
    });
  }

  if (metrics.avgAnswerChars < 70) {
    suggestions.push({
      id: 'answer-depth',
      metric: 'length',
      title: '把单轮回答展开到 2–3 个要点',
      detail: `本次平均每次回答约 ${metrics.avgAnswerChars} 字，信息量偏少。回答前先想“结论 + 2 条文档依据 + 影响/下一步”，每个要点至少用一句话说清事实与含义。`,
    });
  }

  if (audio?.intonation && audio.intonation.pitchStdSemitones < targets.pitchStdMinSemitones) {
    suggestions.push({
      id: 'intonation-variety',
      metric: 'intonation',
      title: '在重点句增加一点语调起伏（实验性）',
      detail: `语调标准差约 ${audio.intonation.pitchStdSemitones} 半音（参考 ≥${targets.pitchStdMinSemitones}），听感可能偏平。可在结论句和列举项适度提高音高或放慢语速，但优先保证自然、清晰，不必刻意表演。`,
    });
  }

  if (!audio) {
    suggestions.push({
      id: 'record-audio',
      metric: 'general',
      title: '下次尽量用语音作答',
      detail: '本次缺少可分析的录音，无法给出有效语速、停顿与音量稳定性建议。使用“按住说话”录下回答后，报告会补充这些声学指标；也可以先文字整理思路，再用语音复述一遍。',
    });
  }

  if (suggestions.length === 0) {
    suggestions.push({
      id: 'maintain',
      metric: 'general',
      title: '保持当前交付节奏，继续加练追问',
      detail: '本次语速、停顿、音量、口头禅与回答长度都在参考区间内。下一轮可把重点放在减少看稿、增加自然停顿与应对追问上。',
    });
  }

  return suggestions.slice(0, 4);
}
