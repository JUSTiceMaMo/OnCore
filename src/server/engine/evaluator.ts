import type {
  AppConfig,
  DimensionResult,
  ObjectiveMetrics,
  ParsedDocument,
  PracticeSuggestion,
  ReportEvidence,
  Rubric,
  RubricDimension,
  Scenario,
  SessionRecord,
  SessionReport,
  SpeechTargets,
  TrendPoint,
  Turn,
  TurnDeliveryMetrics,
  TurnEvaluation,
} from '../../shared/types.js';
import { resolveSpeechTargets } from '../../shared/speech.js';
import { createLlmProvider, parseJsonLoose } from '../providers/llm.js';
import {
  buildPracticePlan,
  computeObjectiveMetrics,
  computeTurnDeliveryMetrics,
  scoreFluency,
} from './metrics.js';
import { judgeMessages } from './prompts.js';
import { coverageOfPoints, locateQuote, truncateText } from './text.js';

interface RawDimension {
  score?: unknown;
  comment?: unknown;
  evidence?: unknown;
}

interface RawTurnEvaluation {
  turnId?: unknown;
  score?: unknown;
  comment?: unknown;
  missingPoints?: unknown;
  evidenceQuote?: unknown;
}

interface RawEvaluation {
  dimensions?: Record<string, RawDimension>;
  turnEvaluations?: RawTurnEvaluation[];
  strengths?: unknown;
  improvements?: unknown;
}

function clampScore(value: unknown, fallback = 3): number {
  const numeric = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(numeric)) return fallback;
  return Math.max(1, Math.min(5, Math.round(numeric * 10) / 10));
}

function toStringList(value: unknown, max: number): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    .map((item) => item.trim())
    .slice(0, max);
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

interface TurnCoverage {
  ratio: number;
  missing: string[];
  perPoint: number[];
}

function coverageForTurn(turn: Turn): TurnCoverage {
  return coverageOfPoints(turn.expectedPoints, turn.transcript);
}

function mockTurnEvaluation(turn: Turn, coverage: TurnCoverage): TurnEvaluation {
  const score = clampScore(1 + 4 * coverage.ratio);
  const missingPoints = coverage.missing.slice(0, 2).map((point) => truncateText(point, 60));
  const coveredPct = Math.round(coverage.ratio * 100);
  const comment =
    coverage.missing.length === 0
      ? `回答覆盖了主要预期要点（关键词匹配约 ${coveredPct}%），可继续补充文档依据与口径。`
      : `回答对预期要点的关键词覆盖约 ${coveredPct}%，建议补充：${missingPoints.join('；')}。`;
  return {
    turnId: turn.id,
    score,
    max: 5,
    comment,
    missingPoints,
    evidenceQuote: truncateText(turn.transcript, 80),
  };
}

interface MockDimension {
  score: number;
  comment: string;
  evidence: ReportEvidence[];
}

function mockDimensionResult(
  dimension: RubricDimension,
  turns: Turn[],
  coverages: TurnCoverage[],
  metrics: ObjectiveMetrics,
  targets: SpeechTargets,
): MockDimension {
  if (dimension.type === 'objective') {
    const fluency = scoreFluency(metrics, targets);
    const longest = [...turns].sort((a, b) => b.transcript.length - a.transcript.length)[0];
    return {
      score: fluency.score,
      comment: fluency.comment,
      evidence: longest
        ? [{ turnId: longest.id, quote: truncateText(longest.transcript, 70) }]
        : [],
    };
  }

  const evidenceFromLongest = (): ReportEvidence[] => {
    return [...turns]
      .sort((a, b) => b.transcript.length - a.transcript.length)
      .slice(0, 2)
      .map((turn) => ({ turnId: turn.id, quote: truncateText(turn.transcript, 70) }));
  };

  if (dimension.id === 'coverage' || dimension.type === 'grounded') {
    const avgRatio =
      coverages.length > 0 ? coverages.reduce((sum, item) => sum + item.ratio, 0) / coverages.length : 0;
    const score = clampScore(1 + 4 * avgRatio);
    const missingCount = coverages.reduce((sum, item) => sum + item.missing.length, 0);
    return {
      score,
      comment: `Mock 评估：对文档要点的关键词覆盖约 ${Math.round(avgRatio * 100)}%，累计有 ${missingCount} 个要点未被明显提及。该分数用于演示流程，配置模型后可获得语义级核对。`,
      evidence: evidenceFromLongest(),
    };
  }

  if (dimension.id === 'structure') {
    const scores = turns.map((turn) => {
      const text = turn.transcript;
      const length = text.replace(/\s+/g, '').length;
      const enumerated = /(第一|第二|第三|首先|其次|最后|一是|二是|1[.、)]|2[.、)]|①|②)/.test(text);
      const conclusion = /(结论|核心|总体|总结|我认为|简单说|主要有|一句话)/.test(text);
      const sentences = (text.match(/[。！？!?；;]/g) ?? []).length;
      return clampScore(
        2 +
          (length >= 60 ? 0.8 : 0) +
          (enumerated ? 0.8 : 0) +
          (conclusion ? 0.6 : 0) +
          (sentences >= 2 ? 0.5 : 0) +
          (length >= 120 ? 0.3 : 0),
      );
    });
    const score = clampScore(scores.reduce((sum, value) => sum + value, 0) / Math.max(1, scores.length));
    return {
      score,
      comment:
        'Mock 评估：根据回答长度、分点标记、结论提示词与句子完整度估算结构分。建议每轮做到“先结论、再 2-3 点依据、最后收束”。',
      evidence: evidenceFromLongest(),
    };
  }

  if (dimension.id === 'logic') {
    const scores = turns.map((turn, index) => {
      const text = turn.transcript;
      const length = text.replace(/\s+/g, '').length;
      const hasNumbers = /\d/.test(text);
      const hasCausal = /(因为|所以|因此|导致|通过|从而|为了|依据|数据|相比|结果)/.test(text);
      const coverage = coverages[index]?.ratio ?? 0;
      return clampScore(
        2 +
          (hasNumbers ? 0.7 : 0) +
          (hasCausal ? 0.7 : 0) +
          (coverage >= 0.4 ? 0.8 : 0) +
          (length >= 80 ? 0.5 : 0),
      );
    });
    const score = clampScore(scores.reduce((sum, value) => sum + value, 0) / Math.max(1, scores.length));
    return {
      score,
      comment:
        'Mock 评估：根据数字/事实引用、因果连接词、要点覆盖与回答长度估算逻辑分。建议每个观点配一条文档依据，并说明“因此/但是”。',
      evidence: evidenceFromLongest(),
    };
  }

  if (dimension.id === 'adaptability') {
    const followUps = turns.filter((turn) => turn.kind === 'follow_up');
    if (followUps.length === 0) {
      return {
        score: 3.2,
        comment:
          'Mock 评估：本次没有出现追问轮次，无法充分观察临场应对；可尝试在回答中留出可被追问的钩子。',
        evidence: [],
      };
    }
    const scores = followUps.map((turn) => {
      const coverage = coverageForTurn(turn);
      const length = turn.transcript.replace(/\s+/g, '').length;
      const responsive = /(因为|依据|具体|补充|数据|我认为|当时|下一步)/.test(turn.transcript);
      return clampScore(
        2.2 + (length >= 40 ? 0.7 : 0) + (coverage.ratio >= 0.3 ? 0.9 : 0) + (responsive ? 0.5 : 0),
      );
    });
    const score = clampScore(scores.reduce((sum, value) => sum + value, 0) / scores.length);
    return {
      score,
      comment: `Mock 评估：共出现 ${followUps.length} 次追问。根据追问回答的长度、要点覆盖与回应性用词估算；建议先澄清问题，再给依据与边界。`,
      evidence: followUps.slice(0, 2).map((turn) => ({
        turnId: turn.id,
        quote: truncateText(turn.transcript, 70),
      })),
    };
  }

  const avgTurnScore =
    coverages.length > 0 ? 1 + 4 * coverages.reduce((sum, item) => sum + item.ratio, 0) / coverages.length : 3;
  return {
    score: clampScore(avgTurnScore),
    comment: 'Mock 评估：根据文档要点覆盖率估算。',
    evidence: evidenceFromLongest(),
  };
}

function buildMockStrengthsAndImprovements(
  dimensions: { id: string; name: string; score: number; max: number }[],
  metrics: ObjectiveMetrics,
  turnEvaluations: TurnEvaluation[],
  targets: SpeechTargets,
): { strengths: string[]; improvements: string[] } {
  const sorted = [...dimensions].sort((a, b) => b.score - a.score);
  const strengths: string[] = [];
  const improvements: string[] = [];
  const audio = metrics.audio;

  const top = sorted[0];
  if (top && top.score >= 3) {
    strengths.push(`“${top.name}”是本次相对突出的维度（${top.score}/5）。`);
  }
  if (
    metrics.fillerRatio <= targets.fillerRatioMaxPer100 &&
    metrics.speechRateCharsPerMin >= targets.speechRateMin &&
    metrics.speechRateCharsPerMin <= targets.speechRateMax
  ) {
    strengths.push(
      `有效语速与口头禅控制较稳：约 ${metrics.speechRateCharsPerMin} 字/分钟，口头禅约 ${metrics.fillerRatio} 次/百字。`,
    );
  }
  if (audio && audio.longestPauseSec <= targets.pauseMaxSec && audio.pauseRatio <= targets.pauseRatioMaxPct) {
    strengths.push(
      audio.pauseCount > 0
        ? `停顿控制较好：最长内部停顿 ${audio.longestPauseSec} 秒，停顿占比 ${audio.pauseRatio}%。`
        : '表达连贯，未检测到 0.5 秒以上的明显内部停顿。',
    );
  }
  if (audio && audio.volumeStdDb <= targets.volumeStdMaxDb && audio.volumeRangeDb <= targets.volumeRangeMaxDb) {
    strengths.push(
      `音量相对稳定：波动标准差 ${audio.volumeStdDb} dB、P10–P90 跨度 ${audio.volumeRangeDb} dB（仅比较本次录音内变化）。`,
    );
  }
  if (metrics.avgAnswerChars >= 80) {
    strengths.push(`单次回答信息量充足，平均每次约 ${metrics.avgAnswerChars} 字，能展开说明。`);
  }
  if (strengths.length < 2) strengths.push('完成了全部或主要问题的作答，具备进一步打磨的基础。');

  const weakest = sorted[sorted.length - 1];
  const suggestions: Record<string, string> = {
    coverage: '回答前先对照文档要点，用“结论 + 数据 + 口径”三件套检查是否漏项。',
    structure: '每轮回答开头先用一句话给结论，再分 2-3 点展开，最后用一句话收束。',
    logic: '每个观点至少配一条文档中的事实或数据，并明确说出“因此/但是”的推理关系。',
    fluency: '放慢语速，用短暂停顿替代“然后/就是/那个”，单次回答控制在 60-120 字重点。',
    adaptability: '面对追问先复述并澄清问题，再给依据；不确定时坦承并说明核实路径。',
  };
  if (weakest) {
    improvements.push(`优先提升“${weakest.name}”（${weakest.score}/5）：${suggestions[weakest.id] ?? '对照评分锚点针对性练习。'}`);
  }
  const missingTurn = turnEvaluations.find((item) => item.missingPoints.length > 0);
  if (missingTurn) {
    improvements.push(`部分回答遗漏了文档要点，例如“${truncateText(missingTurn.missingPoints[0], 40)}”，下次先用一句话点到再展开。`);
  }
  if (metrics.fillerRatio > targets.fillerRatioMaxPer100) {
    improvements.push(
      `口头禅偏多（约 ${metrics.fillerRatio} 次/百字，共 ${metrics.fillerCount} 次，参考 ≤${targets.fillerRatioMaxPer100}），建议用停顿替代“嗯/那个/然后”。`,
    );
  }
  if (metrics.speechRateCharsPerMin > 0 && metrics.speechRateCharsPerMin < targets.speechRateMin) {
    improvements.push(
      `有效语速偏慢（约 ${metrics.speechRateCharsPerMin} 字/分钟，参考 ${targets.speechRateMin}–${targets.speechRateMax}），可先写好三点提纲再开口。`,
    );
  }
  if (metrics.speechRateCharsPerMin > targets.speechRateMax) {
    improvements.push(
      `有效语速偏快（约 ${metrics.speechRateCharsPerMin} 字/分钟，参考 ${targets.speechRateMin}–${targets.speechRateMax}），重点句后刻意停顿半秒。`,
    );
  }
  if (audio && audio.longestPauseSec > targets.pauseMaxSec) {
    improvements.push(
      `出现较长停顿（最长 ${audio.longestPauseSec} 秒，参考 ≤${targets.pauseMaxSec} 秒），建议用过渡句或关键词卡片减少卡壳。`,
    );
  }
  if (audio && (audio.volumeStdDb > targets.volumeStdMaxDb || audio.volumeRangeDb > targets.volumeRangeMaxDb)) {
    improvements.push(
      `音量波动偏大（标准差 ${audio.volumeStdDb} dB、跨度 ${audio.volumeRangeDb} dB，参考 ≤${targets.volumeStdMaxDb} dB / ≤${targets.volumeRangeMaxDb} dB；相对指标），注意句尾气息与话筒距离。`,
    );
  }
  if (!audio && metrics.answerCount > 0) {
    improvements.push('本次缺少可分析的录音，建议下次使用语音作答，以获取有效语速、停顿与音量稳定性反馈。');
  }
  if (improvements.length < 2) {
    improvements.push('回答时主动加入文档中的具体数据或例子，让观点更有说服力。');
  }

  return { strengths: strengths.slice(0, 4), improvements: improvements.slice(0, 4) };
}

function sanitizeEvidence(
  raw: unknown,
  turns: { id: string; transcript: string }[],
): { evidence: ReportEvidence[]; dropped: number } {
  if (!Array.isArray(raw)) return { evidence: [], dropped: 0 };
  const evidence: ReportEvidence[] = [];
  let dropped = 0;
  for (const item of raw) {
    if (!item || typeof item !== 'object') {
      dropped += 1;
      continue;
    }
    const record = item as Record<string, unknown>;
    const quote = typeof record.quote === 'string' ? record.quote.trim() : '';
    if (!quote) {
      dropped += 1;
      continue;
    }
    const located = locateQuote(turns, quote);
    if (!located) {
      dropped += 1;
      continue;
    }
    evidence.push({
      turnId: located.turnId,
      quote: truncateText(located.quote, 140),
    });
    if (evidence.length >= 4) break;
  }
  return { evidence, dropped };
}

function makeTrendPoint(params: {
  sessionId: string;
  title: string;
  endedAt: string;
  overallScore: number;
  metrics: ObjectiveMetrics;
}): TrendPoint {
  const { metrics } = params;
  const audio = metrics.audio;
  return {
    sessionId: params.sessionId,
    title: params.title,
    endedAt: params.endedAt,
    overallScore: round1(params.overallScore),
    speechRateCharsPerMin: metrics.speechRateCharsPerMin ?? 0,
    fillerRatio: metrics.fillerRatio ?? 0,
    pauseCount: audio ? audio.pauseCount : null,
    longestPauseSec: audio ? audio.longestPauseSec : null,
    volumeStdDb: audio ? audio.volumeStdDb : null,
    pitchStdSemitones: audio?.intonation ? audio.intonation.pitchStdSemitones : null,
    hasAudioAnalysis: Boolean(audio && audio.audioTurnCount > 0),
  };
}

function buildTrends(params: {
  session: SessionRecord;
  previousSessions: SessionRecord[];
  overallScore: number;
  metrics: ObjectiveMetrics;
}): TrendPoint[] {
  const { session, previousSessions, overallScore, metrics } = params;
  const previousPoints = previousSessions
    .filter((item) => item.id !== session.id && item.report)
    .map((item) =>
      makeTrendPoint({
        sessionId: item.id,
        title: item.title,
        endedAt: item.endedAt ?? item.report?.generatedAt ?? item.updatedAt,
        overallScore: item.report?.overallScore ?? 0,
        metrics: item.report?.metrics ?? {
          answerCount: 0,
          totalAnswerDurationSec: 0,
          totalChars: 0,
          speechRateCharsPerMin: 0,
          fillerCount: 0,
          fillerRatio: 0,
          fillerWords: {},
          avgAnswerChars: 0,
        },
      }),
    )
    .sort((a, b) => a.endedAt.localeCompare(b.endedAt));
  const current = makeTrendPoint({
    sessionId: session.id,
    title: session.title,
    endedAt: session.endedAt ?? new Date().toISOString(),
    overallScore,
    metrics,
  });
  return [...previousPoints, current].slice(-6);
}

function mockReport(params: {
  session: SessionRecord;
  rubric: Rubric;
  metrics: ObjectiveMetrics;
  targets: SpeechTargets;
  turnMetrics: TurnDeliveryMetrics[];
  practicePlan: PracticeSuggestion[];
  previousSessions: SessionRecord[];
  notes: string[];
  judgeProvider: string;
  judgeModel?: string;
}): SessionReport {
  const {
    session,
    rubric,
    metrics,
    targets,
    turnMetrics,
    practicePlan,
    previousSessions,
    notes,
    judgeProvider,
    judgeModel,
  } = params;
  const turns = session.turns;
  const coverages = turns.map(coverageForTurn);

  const dimensions: DimensionResult[] = rubric.dimensions.map((dimension) => {
    const mock = mockDimensionResult(dimension, turns, coverages, metrics, targets);
    const score = clampScore(mock.score);
    return {
      dimensionId: dimension.id,
      name: dimension.name,
      weight: dimension.weight,
      score,
      max: 5,
      normalized: round1((score / 5) * 100),
      comment: mock.comment,
      evidence: mock.evidence,
    };
  });

  const turnEvaluations = turns.map((turn, index) =>
    mockTurnEvaluation(turn, coverages[index] ?? { ratio: 0, missing: [], perPoint: [] }),
  );

  const weightSum = dimensions.reduce((sum, item) => sum + item.weight, 0) || 1;
  const overallScore = round1(
    Math.max(
      0,
      Math.min(
        100,
        dimensions.reduce((sum, item) => sum + (item.score / item.max) * 100 * item.weight, 0) / weightSum,
      ),
    ),
  );

  const { strengths, improvements } = buildMockStrengthsAndImprovements(
    dimensions.map((item) => ({ id: item.dimensionId, name: item.name, score: item.score, max: item.max })),
    metrics,
    turnEvaluations,
    targets,
  );
  const trends = buildTrends({ session, previousSessions, overallScore, metrics });

  return {
    overallScore,
    dimensions,
    turnEvaluations,
    strengths,
    improvements,
    metrics,
    generatedAt: new Date().toISOString(),
    judgeProvider,
    judgeModel,
    rubricId: rubric.id,
    rubricVersion: rubric.version,
    notes,
    turnMetrics,
    practicePlan,
    trends,
    speechTargets: targets,
  };
}

export async function evaluateSession(params: {
  session: SessionRecord;
  document: ParsedDocument;
  scenario: Scenario;
  rubric: Rubric;
  config: AppConfig;
  previousSessions?: SessionRecord[];
}): Promise<SessionReport> {
  const { session, document, scenario, rubric, config, previousSessions = [] } = params;
  const targets = resolveSpeechTargets(rubric.speechTargets);
  const turnMetrics = computeTurnDeliveryMetrics(session.turns);
  const metrics = computeObjectiveMetrics(session.turns);
  const practicePlan = buildPracticePlan(metrics, targets, turnMetrics);
  const notes: string[] = [];
  const recordedTurns = session.turns.filter((turn) => Boolean(turn.audioFile)).length;
  const analyzedTurns = metrics.audio?.audioTurnCount ?? 0;

  const pushDeliveryNotes = () => {
    if (metrics.audio) {
      notes.push(
        '语速按有效语音时长（剔除静音与停顿）计算；停顿统计 0.5 秒以上的内部停顿；音量稳定性仅反映本次录音内的相对变化。',
      );
      if (recordedTurns > analyzedTurns) {
        notes.push(
          `共 ${recordedTurns} 轮有录音，其中 ${recordedTurns - analyzedTurns} 轮未能完成声学分析，相关语音指标仅统计成功分析的轮次。`,
        );
      }
    } else if (recordedTurns > 0) {
      notes.push('本次录音未能完成声学分析，语速、停顿与音量指标未纳入评分。');
    } else {
      notes.push('本次以文字输入为主，缺少声学分析，语速、停顿与音量指标未纳入评分。');
    }
    notes.push('口头禅由本地规则匹配并按轮次高亮，可能包含正常语义用法，请结合回放核对。');
    if (metrics.audio?.intonation) {
      notes.push('语调变化为实验性声学估计（自相关基频），仅供练习参考，不计入评分；噪声较大或语气平淡时结果可能偏差。');
    }
  };

  const llm = createLlmProvider(config);

  if (llm.isMock) {
    notes.push(
      '当前评分由本地 Mock 评审生成，用于演示流程与指标计算；在设置中配置 DeepSeek 后可获得基于语义的正式评价。',
    );
    pushDeliveryNotes();
    return mockReport({
      session,
      rubric,
      metrics,
      targets,
      turnMetrics,
      practicePlan,
      previousSessions,
      notes,
      judgeProvider: 'mock',
      judgeModel: 'mock',
    });
  }

  let raw: RawEvaluation | null = null;
  let judgeModel = config.llm.judgeModel || llm.model;

  try {
    const reply = await llm.chat(
      judgeMessages({ session, rubric, document, scenario, metrics, targets }),
      { json: true, model: judgeModel, maxTokens: 4500, timeoutMs: 120_000 },
    );
    raw = parseJsonLoose<RawEvaluation>(reply);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn('[evaluator] LLM judging failed, falling back to mock:', message);
    notes.push(`模型评审调用失败，已回退到本地 Mock 评分：${message}`);
    pushDeliveryNotes();
    return mockReport({
      session,
      rubric,
      metrics,
      targets,
      turnMetrics,
      practicePlan,
      previousSessions,
      notes,
      judgeProvider: 'mock-fallback',
      judgeModel: 'mock',
    });
  }

  const turnsForLocate = session.turns.map((turn) => ({ id: turn.id, transcript: turn.transcript }));
  const coverages = session.turns.map(coverageForTurn);
  const mockDims = new Map<string, MockDimension>();
  for (const dimension of rubric.dimensions) {
    mockDims.set(
      dimension.id,
      mockDimensionResult(dimension, session.turns, coverages, metrics, targets),
    );
  }

  let droppedEvidence = 0;
  const dimensions: DimensionResult[] = rubric.dimensions.map((dimension) => {
    if (dimension.type === 'objective') {
      const mock = mockDims.get(dimension.id)!;
      return {
        dimensionId: dimension.id,
        name: dimension.name,
        weight: dimension.weight,
        score: clampScore(mock.score),
        max: 5,
        normalized: round1((clampScore(mock.score) / 5) * 100),
        comment: mock.comment,
        evidence: mock.evidence,
      };
    }

    const rawDim = raw?.dimensions?.[dimension.id];
    if (!rawDim) {
      const mock = mockDims.get(dimension.id)!;
      const score = clampScore(mock.score);
      notes.push(`模型未返回“${dimension.name}”维度，已使用本地规则补齐。`);
      return {
        dimensionId: dimension.id,
        name: dimension.name,
        weight: dimension.weight,
        score,
        max: 5,
        normalized: round1((score / 5) * 100),
        comment: mock.comment,
        evidence: mock.evidence,
      };
    }

    const score = clampScore(rawDim.score, clampScore(mockDims.get(dimension.id)?.score ?? 3));
    const { evidence, dropped } = sanitizeEvidence(rawDim.evidence, turnsForLocate);
    droppedEvidence += dropped;
    return {
      dimensionId: dimension.id,
      name: dimension.name,
      weight: dimension.weight,
      score,
      max: 5,
      normalized: round1((score / 5) * 100),
      comment:
        typeof rawDim.comment === 'string' && rawDim.comment.trim()
          ? rawDim.comment.trim()
          : '模型未提供评语。',
      evidence,
    };
  });

  const rawTurnMap = new Map<string, RawTurnEvaluation>();
  if (Array.isArray(raw?.turnEvaluations)) {
    for (const item of raw.turnEvaluations) {
      if (item && typeof item.turnId === 'string') rawTurnMap.set(item.turnId, item);
    }
  }

  const turnEvaluations: TurnEvaluation[] = session.turns.map((turn, index) => {
    const rawTurn = rawTurnMap.get(turn.id);
    if (!rawTurn) {
      return mockTurnEvaluation(turn, coverages[index] ?? { ratio: 0, missing: [], perPoint: [] });
    }
    const located = typeof rawTurn.evidenceQuote === 'string'
      ? locateQuote(turnsForLocate, rawTurn.evidenceQuote)
      : null;
    return {
      turnId: turn.id,
      score: clampScore(rawTurn.score, 3),
      max: 5,
      comment:
        typeof rawTurn.comment === 'string' && rawTurn.comment.trim()
          ? rawTurn.comment.trim()
          : '模型未提供评语。',
      missingPoints: toStringList(rawTurn.missingPoints, 3),
      evidenceQuote: located
        ? truncateText(located.quote, 140)
        : truncateText(turn.transcript, 80),
    };
  });

  if (droppedEvidence > 0) {
    notes.push(`为保证可追溯性，已过滤 ${droppedEvidence} 条无法在回答转写中定位的证据引文。`);
  }

  const weightSum = dimensions.reduce((sum, item) => sum + item.weight, 0) || 1;
  const overallScore = round1(
    Math.max(
      0,
      Math.min(
        100,
        dimensions.reduce((sum, item) => sum + item.normalized * item.weight, 0) / weightSum,
      ),
    ),
  );

  const fallbackAdvice = buildMockStrengthsAndImprovements(
    dimensions.map((item) => ({
      id: item.dimensionId,
      name: item.name,
      score: item.score,
      max: item.max,
    })),
    metrics,
    turnEvaluations,
    targets,
  );
  let strengths = toStringList(raw?.strengths, 4);
  let improvements = toStringList(raw?.improvements, 4);
  if (strengths.length < 2) strengths = [...strengths, ...fallbackAdvice.strengths].slice(0, 4);
  if (improvements.length < 2) improvements = [...improvements, ...fallbackAdvice.improvements].slice(0, 4);

  notes.push('评分与证据由模型生成，可能存在波动；所有引文均已校验来自回答转写，可在时间轴回放中核对。');
  pushDeliveryNotes();
  const trends = buildTrends({ session, previousSessions, overallScore, metrics });

  return {
    overallScore,
    dimensions,
    turnEvaluations,
    strengths,
    improvements,
    metrics,
    generatedAt: new Date().toISOString(),
    judgeProvider: llm.id,
    judgeModel,
    rubricId: rubric.id,
    rubricVersion: rubric.version,
    notes,
    turnMetrics,
    practicePlan,
    trends,
    speechTargets: targets,
  };
}
