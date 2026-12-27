import type {
  AppConfig,
  ParsedDocument,
  PendingQuestion,
  PlannedQuestion,
  Rubric,
  Scenario,
  SessionRecord,
  SessionReport,
  Turn,
  TurnAudioAnalysis,
} from '../../shared/types.js';
import { turnAudioAnalysisSchema } from '../../shared/schemas.js';
import { HttpError } from '../errors.js';
import { createLlmProvider, parseJsonLoose } from '../providers/llm.js';
import {
  deleteTurnAudio,
  listFinishedSessionsForTrends,
  newId,
  saveSession,
  saveTurnAudio,
} from '../storage.js';
import { evaluateSession } from './evaluator.js';
import { followUpMessages } from './prompts.js';
import { buildQuestionPlan } from './questionPlanner.js';
import { coverageOfPoints, truncateText } from './text.js';

function toPendingMain(question: PlannedQuestion): PendingQuestion {
  return {
    id: `p_${question.id}`,
    kind: 'main',
    planQuestionId: question.id,
    text: question.text,
    focus: question.focus,
    expectedPoints: question.expectedPoints,
    followUps: question.followUps,
  };
}

export async function createRehearsalSession(params: {
  document: ParsedDocument;
  scenario: Scenario;
  rubric: Rubric;
  config: AppConfig;
  title?: string;
  scenarioPrompt?: string;
  scenarioReason?: string;
  scenarioAuto?: boolean;
}): Promise<SessionRecord> {
  const { document, scenario, rubric, config } = params;
  if (!rubric) throw new HttpError(404, '找不到场景对应的评价体系（Rubric）');

  const planResult = await buildQuestionPlan({ document, scenario, rubric, config });
  if (planResult.plan.length === 0) {
    throw new HttpError(422, '未能生成有效的问题列表，请检查文档内容');
  }

  const now = new Date().toISOString();
  const baseName = document.filename.replace(/\.[^.]+$/, '');
  const title = (params.title?.trim() || `${scenario.name} · ${baseName}`).slice(0, 80);

  const session: SessionRecord = {
    id: newId('sess'),
    title,
    scenarioId: scenario.id,
    scenarioName: scenario.name,
    rubricId: rubric.id,
    rubricName: rubric.name,
    documentId: document.id,
    documentName: document.filename,
    status: 'ready',
    createdAt: now,
    updatedAt: now,
    plan: planResult.plan,
    pending: toPendingMain(planResult.plan[0]),
    turns: [],
    meta: {
      plannerProvider: planResult.provider,
      plannerModel: planResult.model,
      plannerWarning: planResult.warning,
      strictGrounding: scenario.strictGrounding ?? config.llm.strictGrounding,
      personaRole: scenario.persona.role,
      scenarioSnapshot: scenario,
      scenarioPrompt: params.scenarioPrompt || undefined,
      scenarioReason: params.scenarioReason || undefined,
      scenarioAuto: params.scenarioAuto,
    },
  };

  saveSession(session);
  return session;
}

export function markSessionStarted(session: SessionRecord): SessionRecord {
  if (session.status === 'ready') {
    session.status = 'running';
    session.startedAt = new Date().toISOString();
    session.updatedAt = session.startedAt;
  }
  if (!session.pending && session.turns.length === 0 && session.plan.length > 0) {
    session.pending = toPendingMain(session.plan[0]);
  }
  saveSession(session);
  return session;
}

/**
 * Remove the most recent answer and restore its question as pending.
 * Also reopens a finished session by discarding its report so the user can
 * retry the last turn before regenerating feedback.
 */
export function retryLastAnswer(session: SessionRecord): { session: SessionRecord; removedTurnId: string } {
  const turn = session.turns[session.turns.length - 1];
  if (!turn) {
    throw new HttpError(409, '还没有可重答的作答');
  }

  session.turns.pop();
  const planQuestion = turn.planQuestionId
    ? session.plan.find((question) => question.id === turn.planQuestionId)
    : undefined;
  session.pending = {
    id: turn.questionId,
    kind: turn.kind,
    planQuestionId: turn.planQuestionId,
    text: turn.question,
    focus: planQuestion?.focus,
    expectedPoints: turn.expectedPoints,
    followUps: turn.kind === 'main' ? (planQuestion?.followUps ?? []) : [],
  };
  session.status = 'running';
  session.report = undefined;
  session.endedAt = undefined;
  if (!session.startedAt) session.startedAt = new Date().toISOString();
  session.updatedAt = new Date().toISOString();
  saveSession(session);

  if (turn.audioFile) deleteTurnAudio(session.id, turn.audioFile);
  return { session, removedTurnId: turn.id };
}

function findNextMainQuestion(session: SessionRecord): PlannedQuestion | null {
  const askedMainIds = new Set(
    session.turns
      .filter((turn) => turn.kind === 'main')
      .map((turn) => turn.planQuestionId)
      .filter((id): id is string => Boolean(id)),
  );
  return session.plan.find((question) => !askedMainIds.has(question.id)) ?? null;
}

async function decideFollowUp(params: {
  session: SessionRecord;
  scenario: Scenario;
  config: AppConfig;
  pending: PendingQuestion;
  transcript: string;
}): Promise<{ action: 'follow_up' | 'next'; text?: string }> {
  const { session, scenario, config, pending, transcript } = params;
  const candidates = pending.followUps ?? [];
  if (candidates.length === 0) return { action: 'next' };

  const heuristic = (): { action: 'follow_up' | 'next'; text?: string } => {
    const coverage = coverageOfPoints(pending.expectedPoints, transcript);
    const length = transcript.replace(/\s+/g, '').length;
    const needsFollowUp = coverage.ratio < 0.42 || length < 45;
    if (needsFollowUp) {
      const text =
        coverage.missing.length > 0
          ? candidates[0]
          : `关于“${truncateText(pending.expectedPoints[0] ?? pending.text, 18)}”，能再具体说明一下依据吗？`;
      return { action: 'follow_up', text };
    }
    return { action: 'next' };
  };

  const llm = createLlmProvider(config);
  if (llm.isMock) return heuristic();

  const askedMainIds = new Set(
    session.turns
      .filter((turn) => turn.kind === 'main')
      .map((turn) => turn.planQuestionId)
      .filter((id): id is string => Boolean(id)),
  );
  const remainingMainQuestions = session.plan.filter(
    (question) => !askedMainIds.has(question.id) && question.id !== pending.planQuestionId,
  ).length;

  try {
    const raw = await llm.chat(
      followUpMessages({
        scenario,
        session,
        currentQuestion: pending.text,
        expectedPoints: pending.expectedPoints,
        candidateFollowUps: candidates,
        transcript,
        followUpCount: 0,
        remainingMainQuestions,
      }),
      { json: true, maxTokens: 500, timeoutMs: 45_000 },
    );
    const parsed = parseJsonLoose<{ action?: string; text?: string; reason?: string }>(raw);
    if (parsed.action === 'follow_up' && typeof parsed.text === 'string' && parsed.text.trim()) {
      return { action: 'follow_up', text: truncateText(parsed.text, 80) };
    }
    if (parsed.action === 'next') return { action: 'next' };
  } catch (error) {
    console.warn('[rehearsal] follow-up decision failed, using heuristic:', error);
  }
  return heuristic();
}

export interface AnswerInput {
  transcript: string;
  durationSec: number;
  startedAt?: string;
  audio?: { bytes: Uint8Array; mime: string };
  /** Untrusted JSON from the browser; validated before persisting. */
  audioAnalysis?: unknown;
}

export interface AnswerResult {
  turn: Turn;
  nextQuestion: PendingQuestion | null;
  done: boolean;
}

export async function submitAnswer(params: {
  session: SessionRecord;
  scenario: Scenario;
  config: AppConfig;
  answer: AnswerInput;
}): Promise<AnswerResult> {
  const { session, scenario, config, answer } = params;
  const pending = session.pending;
  if (!pending) {
    throw new HttpError(409, '当前没有待回答的问题，请生成报告或重新开始演练');
  }

  const transcript = answer.transcript.trim();
  if (!transcript) {
    throw new HttpError(400, '没有收到回答文字。请说话后等待识别，或在文本框中手动输入回答。');
  }
  if (transcript.length > 6000) {
    throw new HttpError(413, '单次回答过长（超过 6000 字），请精简后重试');
  }

  const durationSec = Number.isFinite(answer.durationSec)
    ? Math.max(0, Math.min(1800, answer.durationSec))
    : 0;
  const endedAt = new Date().toISOString();
  let startedAt = endedAt;
  if (answer.startedAt) {
    const parsed = new Date(answer.startedAt);
    if (!Number.isNaN(parsed.getTime()) && parsed.getTime() <= Date.now() + 1000) {
      startedAt = parsed.toISOString();
    }
  } else if (durationSec > 0) {
    startedAt = new Date(Date.now() - durationSec * 1000).toISOString();
  }

  const turnId = newId('turn');
  let audioFile: string | undefined;
  let audioMime: string | undefined;
  if (answer.audio && answer.audio.bytes.byteLength > 0) {
    if (answer.audio.bytes.byteLength > 30 * 1024 * 1024) {
      throw new HttpError(413, '单次录音过大（超过 30MB），请缩短录音后重试');
    }
    const saved = saveTurnAudio(session.id, turnId, answer.audio.bytes, answer.audio.mime);
    audioFile = saved.fileName;
    audioMime = saved.mime;
  }

  let audioAnalysis: TurnAudioAnalysis | undefined;
  if (audioFile && answer.audioAnalysis) {
    const parsed = turnAudioAnalysisSchema.safeParse(answer.audioAnalysis);
    if (
      parsed.success &&
      parsed.data.activeSpeechSec <= parsed.data.durationSec + 1 &&
      parsed.data.totalPauseSec <= parsed.data.durationSec + 1
    ) {
      audioAnalysis = parsed.data;
    } else {
      console.warn('[rehearsal] Ignoring invalid audio analysis payload');
    }
  }

  const turn: Turn = {
    id: turnId,
    index: session.turns.length,
    questionId: pending.id,
    planQuestionId: pending.planQuestionId,
    kind: pending.kind,
    question: pending.text,
    expectedPoints: pending.expectedPoints,
    transcript,
    audioFile,
    audioMime,
    durationSec,
    startedAt,
    endedAt,
    ...(audioAnalysis ? { audioAnalysis } : {}),
  };

  session.turns.push(turn);
  if (!session.startedAt) session.startedAt = startedAt;
  session.status = 'running';

  let nextQuestion: PendingQuestion | null = null;
  let done = false;

  if (pending.kind === 'main') {
    const decision = await decideFollowUp({ session, scenario, config, pending, transcript });
    if (decision.action === 'follow_up' && decision.text) {
      const coverage = coverageOfPoints(pending.expectedPoints, transcript);
      const missing = coverage.missing.slice(0, 2);
      nextQuestion = {
        id: `f_${pending.planQuestionId ?? pending.id}`,
        kind: 'follow_up',
        planQuestionId: pending.planQuestionId,
        text: decision.text,
        focus: pending.focus,
        expectedPoints: missing.length > 0 ? missing : pending.expectedPoints.slice(0, 2),
        followUps: [],
      };
    }
  }

  if (!nextQuestion) {
    const nextMain = findNextMainQuestion(session);
    if (nextMain) {
      nextQuestion = toPendingMain(nextMain);
    } else {
      done = true;
      nextQuestion = null;
    }
  }

  session.pending = nextQuestion;
  session.updatedAt = new Date().toISOString();
  saveSession(session);

  return { turn, nextQuestion, done };
}

export async function finishSession(params: {
  session: SessionRecord;
  document: ParsedDocument;
  scenario: Scenario;
  rubric: Rubric;
  config: AppConfig;
}): Promise<{ session: SessionRecord; report: SessionReport }> {
  const { session, document, scenario, rubric, config } = params;
  if (session.turns.length === 0) {
    throw new HttpError(400, '还没有任何回答，无法生成报告');
  }
  if (session.report && session.status === 'finished') {
    return { session, report: session.report };
  }

  session.endedAt = session.endedAt || new Date().toISOString();
  const previousSessions = listFinishedSessionsForTrends({
    documentId: session.documentId,
    scenarioId: session.scenarioId,
    excludeSessionId: session.id,
    limit: 5,
  });
  const report = await evaluateSession({
    session,
    document,
    scenario,
    rubric,
    config,
    previousSessions,
  });
  session.report = report;
  session.status = 'finished';
  session.pending = null;
  session.updatedAt = new Date().toISOString();
  saveSession(session);
  return { session, report };
}
