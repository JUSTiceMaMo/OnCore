import fs from 'node:fs';
import { Hono } from 'hono';
import type { Rubric, Scenario } from '../../shared/types.js';
import { findRubric, findScenario, getConfig, listRubrics, listScenarios } from '../config.js';
import { HttpError } from '../errors.js';
import {
  deleteSession,
  getDocument,
  getSession,
  getTurnAudioPath,
  listSessions,
  mimeForFile,
} from '../storage.js';
import { renderSessionMarkdown } from '../engine/exportMarkdown.js';
import {
  createRehearsalSession,
  finishSession,
  markSessionStarted,
  retryLastAnswer,
  submitAnswer,
} from '../engine/rehearsal.js';
import { detectScenario } from '../engine/scenarioDetector.js';

export const sessionRoutes = new Hono();

function isFile(value: unknown): value is File {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as File).arrayBuffer === 'function' &&
    typeof (value as File).name === 'string'
  );
}

function requireSession(id: string) {
  const session = getSession(id);
  if (!session) throw new HttpError(404, '找不到该演练会话');
  return session;
}

/** Scenario packs may be edited between sessions; keep old sessions runnable. */
function resolveScenarioForSession(session: ReturnType<typeof requireSession>): Scenario {
  const scenario = session.meta.scenarioSnapshot ?? findScenario(session.scenarioId);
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

sessionRoutes.post('/sessions', async (c) => {
  let body: { documentId?: unknown; scenarioId?: unknown; prompt?: unknown; title?: unknown };
  try {
    body = (await c.req.json()) as typeof body;
  } catch {
    throw new HttpError(400, '请求体必须是 JSON');
  }
  const documentId = typeof body.documentId === 'string' ? body.documentId.trim() : '';
  if (!documentId) throw new HttpError(400, '缺少 documentId');
  const scenarioId = typeof body.scenarioId === 'string' ? body.scenarioId.trim() : '';
  const prompt = typeof body.prompt === 'string' ? body.prompt.trim().slice(0, 1200) : '';

  const document = getDocument(documentId);
  if (!document) throw new HttpError(404, '找不到该文档，请重新上传');

  const config = getConfig();
  if (!config.llm.apiKey.trim()) {
    throw new HttpError(400, '尚未配置模型 API Key，请先在设置中填写后再开始演练');
  }
  let scenario: Scenario;
  let rubric: Rubric;
  let scenarioReason = '';
  let scenarioAuto = false;

  if (scenarioId) {
    // Backwards compatibility for explicit scenario selection.
    const explicitScenario = findScenario(scenarioId);
    if (!explicitScenario) throw new HttpError(404, '找不到该演练场景');
    const explicitRubric = findRubric(explicitScenario.rubricId);
    if (!explicitRubric) throw new HttpError(500, `场景引用的评价体系 ${explicitScenario.rubricId} 不存在`);
    scenario = explicitScenario;
    rubric = explicitRubric;
  } else {
    let detected;
    try {
      detected = await detectScenario({
        document,
        scenarios: listScenarios(),
        rubrics: listRubrics(),
        prompt,
        config,
      });
    } catch (error) {
      throw new HttpError(500, error instanceof Error ? error.message : '无法识别演练场景');
    }
    scenario = detected.scenario;
    rubric = detected.rubric;
    scenarioReason = detected.reason;
    scenarioAuto = true;
  }

  const session = await createRehearsalSession({
    document,
    scenario,
    rubric,
    config,
    title: typeof body.title === 'string' ? body.title : undefined,
    scenarioPrompt: prompt,
    scenarioReason,
    scenarioAuto,
  });
  return c.json(session, 201);
});

sessionRoutes.get('/sessions', (c) => {
  return c.json({ sessions: listSessions() });
});

sessionRoutes.get('/sessions/:id', (c) => {
  return c.json(requireSession(c.req.param('id')));
});

sessionRoutes.delete('/sessions/:id', (c) => {
  const session = requireSession(c.req.param('id'));
  deleteSession(session.id);
  return c.json({ ok: true, id: session.id });
});

sessionRoutes.post('/sessions/:id/retry-last', (c) => {
  const session = requireSession(c.req.param('id'));
  const result = retryLastAnswer(session);
  return c.json(result);
});

sessionRoutes.get('/sessions/:id/export.md', (c) => {
  const session = requireSession(c.req.param('id'));
  if (!session.report) throw new HttpError(409, '请先生成评价报告，再导出 Markdown');
  const markdown = renderSessionMarkdown(session);
  return c.body(markdown, 200, {
    'content-type': 'text/markdown; charset=utf-8',
    'content-disposition': `attachment; filename="${session.id}-report.md"`,
    'cache-control': 'no-store',
  });
});

sessionRoutes.post('/sessions/:id/start', (c) => {
  const session = requireSession(c.req.param('id'));
  if (session.status === 'finished') throw new HttpError(409, '该演练已结束');
  const started = markSessionStarted(session);
  return c.json(started);
});

sessionRoutes.post('/sessions/:id/answer', async (c) => {
  const session = requireSession(c.req.param('id'));
  if (session.status === 'finished') throw new HttpError(409, '该演练已结束，不能继续作答');

  let body: Record<string, unknown>;
  try {
    body = (await c.req.parseBody()) as Record<string, unknown>;
  } catch (error) {
    throw new HttpError(400, `无法解析回答内容：${error instanceof Error ? error.message : String(error)}`);
  }

  const transcript = typeof body.transcript === 'string' ? body.transcript : '';
  const durationSec = typeof body.durationSec === 'string' ? Number(body.durationSec) : Number(body.durationSec ?? 0);
  const startedAt = typeof body.startedAt === 'string' ? body.startedAt : undefined;

  // Optional browser-side acoustic analysis. Invalid JSON is ignored so the
  // answer itself is never lost because of a metric-enhancement failure.
  let audioAnalysis: unknown;
  if (typeof body.audioAnalysis === 'string' && body.audioAnalysis.trim()) {
    try {
      audioAnalysis = JSON.parse(body.audioAnalysis);
    } catch {
      audioAnalysis = undefined;
    }
  }

  let audio: { bytes: Uint8Array; mime: string } | undefined;
  const audioFile = body.audio;
  if (isFile(audioFile) && audioFile.size > 0) {
    audio = {
      bytes: new Uint8Array(await audioFile.arrayBuffer()),
      mime: audioFile.type || 'audio/webm',
    };
  }

  const result = await submitAnswer({
    session,
    scenario: resolveScenarioForSession(session),
    config: getConfig(),
    answer: { transcript, durationSec, startedAt, audio, audioAnalysis },
  });

  return c.json({
    session,
    turn: result.turn,
    nextQuestion: result.nextQuestion,
    done: result.done,
  });
});

sessionRoutes.post('/sessions/:id/finish', async (c) => {
  const session = requireSession(c.req.param('id'));
  const document = getDocument(session.documentId);
  if (!document) throw new HttpError(409, '找不到该会话关联的文档，无法生成报告');
  const rubric = findRubric(session.rubricId);
  if (!rubric) throw new HttpError(409, '找不到该会话关联的评价体系，无法生成报告');

  const result = await finishSession({
    session,
    document,
    scenario: resolveScenarioForSession(session),
    rubric,
    config: getConfig(),
  });
  return c.json(result);
});

sessionRoutes.get('/sessions/:id/audio/:file', (c) => {
  const session = requireSession(c.req.param('id'));
  const file = c.req.param('file');
  const filePath = getTurnAudioPath(session.id, file);
  if (!filePath) throw new HttpError(404, '找不到该录音文件');

  const turn = session.turns.find((item) => item.audioFile === file);
  const mime = turn?.audioMime || mimeForFile(file);
  const stat = fs.statSync(filePath);
  const range = c.req.header('range');

  if (range) {
    const match = range.match(/^bytes=(\d*)-(\d*)$/);
    if (match) {
      const start = match[1] ? Number(match[1]) : 0;
      const end = match[2] ? Math.min(Number(match[2]), stat.size - 1) : stat.size - 1;
      if (Number.isFinite(start) && start <= end && start < stat.size) {
        const length = end - start + 1;
        const buffer = Buffer.alloc(length);
        const fd = fs.openSync(filePath, 'r');
        try {
          fs.readSync(fd, buffer, 0, length, start);
        } finally {
          fs.closeSync(fd);
        }
        return new Response(new Uint8Array(buffer), {
          status: 206,
          headers: {
            'content-type': mime,
            'content-range': `bytes ${start}-${end}/${stat.size}`,
            'content-length': String(length),
            'accept-ranges': 'bytes',
            'cache-control': 'private, max-age=3600',
          },
        });
      }
    }
  }

  const data = fs.readFileSync(filePath);
  return new Response(new Uint8Array(data), {
    status: 200,
    headers: {
      'content-type': mime,
      'content-length': String(stat.size),
      'accept-ranges': 'bytes',
      'cache-control': 'private, max-age=3600',
    },
  });
});
