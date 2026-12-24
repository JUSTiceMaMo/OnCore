/**
 * API facade for the client-only build. Keeps the exact method surface used by
 * pages, but stores data in IndexedDB and calls LLM endpoints directly.
 */
import type {
  AppConfig,
  ParsedDocument,
  PublicAppConfig,
  Rubric,
  Scenario,
  SessionRecord,
  SessionSummary,
  TurnAudioAnalysis,
} from '../../shared/types.js';
import { testLlmConnection } from '../../server/providers/llm.js';
import { ApiError } from '../errors.js';
import type { AnswerResponse, FinishResponse, HealthResponse, LlmTestResponse, TtsSynthesisResponse, TtsTestResponse } from '../api.js';
import { listStaticRubrics, listStaticScenarios } from './catalog.js';
import {
  assertStaticConfigInput,
  getStaticConfig,
  normalizeStaticConfigPatch,
  toPublicStaticConfig,
  updateStaticConfig,
} from './config.js';
import { staticEngine } from './engine.js';
import { StaticHttpError } from './errors.js';

const audioObjectUrls = new Map<string, string>();

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function guard<T>(action: () => Promise<T>): Promise<T> {
  try {
    return await action();
  } catch (error) {
    if (error instanceof StaticHttpError) {
      throw new ApiError(error.message, error.status, error.details);
    }
    if (error instanceof ApiError) throw error;
    throw new ApiError(error instanceof Error ? error.message : '浏览器本地操作失败', 500);
  }
}

export const staticApi = {
  health: () =>
    guard<HealthResponse>(async () => {
      const config = await getStaticConfig();
      const liveLlm = config.llm.provider === 'openai-compatible' && Boolean(config.llm.apiKey.trim());
      return {
        ok: true,
        name: 'rehearsal-workbench',
        version: '0.1.0',
        runtime: {
          llmProvider: liveLlm ? 'openai-compatible' : 'mock',
          llmConfiguredProvider: config.llm.provider,
          llmModel: liveLlm ? config.llm.model : 'mock',
          ttsProvider: 'browser',
          ttsVoice: config.tts.voice,
          asrProvider: 'browser',
        },
      };
    }),

  getCatalog: () =>
    guard<{ scenarios: Scenario[]; rubrics: Rubric[] }>(async () => ({
      scenarios: listStaticScenarios(),
      rubrics: listStaticRubrics(),
    })),

  getConfig: () =>
    guard<PublicAppConfig>(async () => toPublicStaticConfig(await getStaticConfig())),

  updateConfig: (patch: Partial<AppConfig> | Record<string, unknown>) =>
    guard<PublicAppConfig>(async () => {
      const input = assertStaticConfigInput(patch);
      return updateStaticConfig(normalizeStaticConfigPatch(input));
    }),

  testLlm: () =>
    guard<LlmTestResponse>(async () => testLlmConnection(await getStaticConfig())),

  testTts: () =>
    guard<TtsTestResponse>(async () => {
      if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
        return {
          ok: false,
          provider: 'browser',
          error: '当前浏览器不支持 speechSynthesis 浏览器朗读',
        };
      }
      return {
        ok: true,
        provider: 'browser',
        message: '浏览器朗读模式可用：点击“保存并试听”会直接朗读测试文本。',
      };
    }),

  synthesizeTts: (_text: string) =>
    guard<TtsSynthesisResponse>(async () => {
      // Static mode always reads questions with speechSynthesis; callers fall back on 503.
      throw new StaticHttpError(503, '当前为浏览器朗读模式', { fallback: 'browser' });
    }),

  uploadDocument: (file: File) =>
    guard<ParsedDocument>(() => staticEngine.uploadDocument(file)),
  getDocument: (id: string) => guard<ParsedDocument>(() => staticEngine.getDocument(id)),

  createSession: (input: { documentId: string; scenarioId: string; title?: string }) =>
    guard<SessionRecord>(() => staticEngine.createSession(input)),
  listSessions: () => guard<{ sessions: SessionSummary[] }>(() => staticEngine.listSessions()),
  getSession: (id: string) => guard<SessionRecord>(() => staticEngine.getSession(id)),
  startSession: (id: string) => guard<SessionRecord>(() => staticEngine.startSession(id)),
  submitAnswer: (
    id: string,
    payload: {
      transcript: string;
      durationSec: number;
      startedAt?: string;
      audio?: Blob | null;
      audioAnalysis?: TurnAudioAnalysis | null;
    },
  ) =>
    guard<AnswerResponse>(() =>
      staticEngine.submitAnswer(id, {
        transcript: payload.transcript,
        durationSec: payload.durationSec,
        startedAt: payload.startedAt,
        audio: payload.audio,
        audioAnalysis: payload.audioAnalysis,
      }),
    ),
  finishSession: (id: string) => guard<FinishResponse>(() => staticEngine.finishSession(id)),
  retryLastAnswer: (id: string) => guard(() => staticEngine.retryLastAnswer(id)),
  deleteSession: (id: string) =>
    guard<{ ok: boolean; id: string }>(async () => {
      const result = await staticEngine.deleteSession(id);
      for (const [key, url] of audioObjectUrls) {
        if (key.startsWith(`${id}/`)) {
          URL.revokeObjectURL(url);
          audioObjectUrls.delete(key);
        }
      }
      return result;
    }),

  getAudioSource: (sessionId: string, fileName: string) =>
    guard<string>(async () => {
      const key = `${sessionId}/${fileName}`;
      const cached = audioObjectUrls.get(key);
      if (cached) return cached;
      const blob = await staticEngine.getAudioBlob(sessionId, fileName);
      const url = URL.createObjectURL(blob);
      audioObjectUrls.set(key, url);
      return url;
    }),

  downloadSessionMarkdown: (sessionId: string) =>
    guard<void>(async () => {
      const markdown = await staticEngine.getSessionMarkdown(sessionId);
      triggerDownload(new Blob([markdown], { type: 'text/markdown;charset=utf-8' }), `${sessionId}-report.md`);
    }),

  downloadSessionJson: (sessionId: string) =>
    guard<void>(async () => {
      const session = await staticEngine.getSession(sessionId);
      triggerDownload(
        new Blob([JSON.stringify(session, null, 2)], { type: 'application/json;charset=utf-8' }),
        `${sessionId}.json`,
      );
    }),
};
