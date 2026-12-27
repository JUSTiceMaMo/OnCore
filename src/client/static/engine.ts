/**
 * Browser-local rehearsal lifecycle for the static build. Mirrors the server's
 * engine decisions, but persists documents/sessions/audio to IndexedDB and calls
 * the LLM directly from the browser.
 */
import type {
  AppConfig,
  ParsedDocument,
  PendingQuestion,
  PlannedQuestion,
  Rubric,
  Scenario,
  SessionRecord,
  SessionReport,
  SessionSummary,
  Turn,
  TurnAudioAnalysis,
} from '../../shared/types.js';
import { turnAudioAnalysisSchema } from '../../shared/schemas.js';
import { DocumentParseError, parseDocument } from '../../shared/document.js';
import { createLlmProvider, parseJsonLoose } from '../../server/providers/llm.js';
import { evaluateSession } from '../../server/engine/evaluator.js';
import { followUpMessages } from '../../server/engine/prompts.js';
import { buildQuestionPlan } from '../../server/engine/questionPlanner.js';
import { detectScenario } from '../../server/engine/scenarioDetector.js';
import { coverageOfPoints, truncateText } from '../../server/engine/text.js';
import { renderSessionMarkdown } from '../../server/engine/exportMarkdown.js';
import { extensionForMime, newId, staticDb } from './db.js';
import { StaticHttpError } from './errors.js';
import { findStaticRubric, findStaticScenario, listStaticRubrics, listStaticScenarios } from './catalog.js';
import { getStaticConfig } from './config.js';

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

function requireSession(session: SessionRecord | null): SessionRecord {
  if (!session) throw new StaticHttpError(404, '找不到该演练会话');
  return session;
}

/** Scenario packs may be edited between sessions; keep old sessions runnable. */
function resolveScenarioForSession(session: SessionRecord): Scenario {
  const scenario = session.meta.scenarioSnapshot ?? findStaticScenario(session.scenarioId);
  if (scenario) return scenario;
  return {
    id: session.scenarioId,
    name: session.scenarioName,
    description: '',
    persona: {
      role: session.meta.personaRole,
      description: '',
      tone: '',
      followUpStyle: [],
    },
    questionCount: session.plan.length,
    strictGrounding: session.meta.strictGrounding,
    rubricId: session.rubricId,
  };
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

export interface StaticAnswerInput {
  transcript: string;
  durationSec: number;
  startedAt?: string;
  audio?: Blob | null;
  audioAnalysis?: unknown;
}

export const staticEngine = {
  async uploadDocument(file: File): Promise<ParsedDocument> {
    if (!file.name) throw new StaticHttpError(400, '上传文件缺少文件名');
    const bytes = new Uint8Array(await file.arrayBuffer());
    try {
      const doc = await parseDocument(
        { filename: file.name, mime: file.type || '', bytes },
        { id: newId('doc'), createdAt: new Date().toISOString() },
      );
      await staticDb.saveDocument(doc);
      return doc;
    } catch (error) {
      if (error instanceof DocumentParseError) throw new StaticHttpError(error.status, error.message);
      throw error;
    }
  },

  async getDocument(id: string): Promise<ParsedDocument> {
    const doc = await staticDb.getDocument(id);
    if (!doc) throw new StaticHttpError(404, '找不到该文档');
    return doc;
  },

  async createSession(input: { documentId: string; prompt?: string; title?: string }): Promise<SessionRecord> {
    const documentId = input.documentId.trim();
    if (!documentId) throw new StaticHttpError(400, '缺少 documentId');

    const document = await staticDb.getDocument(documentId);
    if (!document) throw new StaticHttpError(404, '找不到该文档，请重新上传');
    const config = await getStaticConfig();
    if (!config.llm.apiKey.trim()) {
      throw new StaticHttpError(400, '尚未配置模型 API Key，请先在设置中填写后再开始演练');
    }
    const prompt = (input.prompt ?? '').trim().slice(0, 1200);

    let scenario: Scenario;
    let rubric: Rubric;
    let scenarioReason = '';
    let scenarioAuto = false;

    try {
      const detected = await detectScenario({
        document,
        scenarios: listStaticScenarios(),
        rubrics: listStaticRubrics(),
        prompt,
        config,
      });
      scenario = detected.scenario;
      rubric = detected.rubric;
      scenarioReason = detected.reason;
      scenarioAuto = true;
    } catch (error) {
      throw new StaticHttpError(500, error instanceof Error ? error.message : '无法识别演练场景');
    }

    const planResult = await buildQuestionPlan({ document, scenario, rubric, config });
    if (planResult.plan.length === 0) {
      throw new StaticHttpError(422, '未能生成有效的问题列表，请检查文档内容');
    }

    const now = new Date().toISOString();
    const baseName = document.filename.replace(/\.[^.]+$/, '');
    const title = (input.title?.trim() || `${scenario.name} · ${baseName}`).slice(0, 80);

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
        scenarioPrompt: prompt || undefined,
        scenarioReason: scenarioReason || undefined,
        scenarioAuto,
      },
    };

    await staticDb.saveSession(session);
    return session;
  },

  async listSessions(): Promise<{ sessions: SessionSummary[] }> {
    return { sessions: await staticDb.listSessions() };
  },

  async getSession(id: string): Promise<SessionRecord> {
    return requireSession(await staticDb.getSession(id));
  },

  async startSession(id: string): Promise<SessionRecord> {
    const session = requireSession(await staticDb.getSession(id));
    if (session.status === 'finished') throw new StaticHttpError(409, '该演练已结束');
    if (session.status === 'ready') {
      session.status = 'running';
      session.startedAt = new Date().toISOString();
      session.updatedAt = session.startedAt;
    }
    if (!session.pending && session.turns.length === 0 && session.plan.length > 0) {
      session.pending = toPendingMain(session.plan[0]);
    }
    await staticDb.saveSession(session);
    return session;
  },

  async retryLastAnswer(id: string): Promise<{ session: SessionRecord; removedTurnId: string }> {
    const session = requireSession(await staticDb.getSession(id));
    const turn = session.turns[session.turns.length - 1];
    if (!turn) throw new StaticHttpError(409, '还没有可重答的作答');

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
    await staticDb.saveSession(session);

    if (turn.audioFile) await staticDb.deleteAudio(session.id, turn.audioFile);
    return { session, removedTurnId: turn.id };
  },

  async submitAnswer(
    id: string,
    answer: StaticAnswerInput,
  ): Promise<{ session: SessionRecord; turn: Turn; nextQuestion: PendingQuestion | null; done: boolean }> {
    const session = requireSession(await staticDb.getSession(id));
    if (session.status === 'finished') throw new StaticHttpError(409, '该演练已结束，不能继续作答');
    const pending = session.pending;
    if (!pending) {
      throw new StaticHttpError(409, '当前没有待回答的问题，请生成报告或重新开始演练');
    }

    const transcript = answer.transcript.trim();
    if (!transcript) {
      throw new StaticHttpError(400, '没有收到回答文字。请说话后等待识别，或在文本框中手动输入回答。');
    }
    if (transcript.length > 6000) {
      throw new StaticHttpError(413, '单次回答过长（超过 6000 字），请精简后重试');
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
    if (answer.audio && answer.audio.size > 0) {
      if (answer.audio.size > 30 * 1024 * 1024) {
        throw new StaticHttpError(413, '单次录音过大（超过 30MB），请缩短录音后重试');
      }
      const mime = answer.audio.type || 'audio/webm';
      const fileName = `${turnId}${extensionForMime(mime)}`;
      await staticDb.putAudio(session.id, fileName, answer.audio);
      audioFile = fileName;
      audioMime = mime;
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

    const scenario = resolveScenarioForSession(session);
    const config = await getStaticConfig();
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
    await staticDb.saveSession(session);

    return { session, turn, nextQuestion, done };
  },

  async finishSession(id: string): Promise<{ session: SessionRecord; report: SessionReport }> {
    const session = requireSession(await staticDb.getSession(id));
    if (session.turns.length === 0) {
      throw new StaticHttpError(400, '还没有任何回答，无法生成报告');
    }
    if (session.report && session.status === 'finished') {
      return { session, report: session.report };
    }

    const document = await staticDb.getDocument(session.documentId);
    if (!document) throw new StaticHttpError(409, '找不到该会话关联的文档，无法生成报告');
    const rubric: Rubric | undefined = findStaticRubric(session.rubricId);
    if (!rubric) throw new StaticHttpError(409, '找不到该会话关联的评价体系，无法生成报告');

    session.endedAt = session.endedAt || new Date().toISOString();
    const previousSessions = await staticDb.listFinishedSessionsForTrends({
      documentId: session.documentId,
      scenarioId: session.scenarioId,
      excludeSessionId: session.id,
      limit: 5,
    });
    const config = await getStaticConfig();
    const report = await evaluateSession({
      session,
      document,
      scenario: resolveScenarioForSession(session),
      rubric,
      config,
      previousSessions,
    });
    session.report = report;
    session.status = 'finished';
    session.pending = null;
    session.updatedAt = new Date().toISOString();
    await staticDb.saveSession(session);
    return { session, report };
  },

  async deleteSession(id: string): Promise<{ ok: boolean; id: string }> {
    requireSession(await staticDb.getSession(id));
    await staticDb.deleteSession(id);
    return { ok: true, id };
  },

  async getAudioBlob(sessionId: string, fileName: string): Promise<Blob> {
    const session = requireSession(await staticDb.getSession(sessionId));
    if (!session.turns.some((turn) => turn.audioFile === fileName)) {
      throw new StaticHttpError(404, '找不到该录音文件');
    }
    const blob = await staticDb.getAudio(sessionId, fileName);
    if (!blob) throw new StaticHttpError(404, '找不到该录音文件');
    return blob;
  },

  async getSessionMarkdown(sessionId: string): Promise<string> {
    const session = requireSession(await staticDb.getSession(sessionId));
    if (!session.report) throw new StaticHttpError(409, '请先生成评价报告，再导出 Markdown');
    return renderSessionMarkdown(session);
  },
};
