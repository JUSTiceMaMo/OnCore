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
import { requestOpenAiCompatibleSpeech, uploadOpenAiCompatibleVoice } from '../../shared/tts.js';
import { testLlmConnection } from '../../server/providers/llm.js';
import { ApiError } from '../errors.js';
import type {
  AnswerResponse,
  FinishResponse,
  HealthResponse,
  LlmTestResponse,
  TtsCloneInput,
  TtsCloneResponse,
  TtsSynthesisResponse,
  TtsTestResponse,
} from '../api.js';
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
const ttsObjectUrls = new Map<string, string>();

function cacheTtsBlobUrl(key: string, blob: Blob): string {
  const existing = ttsObjectUrls.get(key);
  if (existing) return existing;
  const url = URL.createObjectURL(blob);
  ttsObjectUrls.set(key, url);
  if (ttsObjectUrls.size > 24) {
    const oldest = ttsObjectUrls.keys().next().value;
    if (oldest !== undefined) {
      const oldUrl = ttsObjectUrls.get(oldest);
      ttsObjectUrls.delete(oldest);
      if (oldUrl) URL.revokeObjectURL(oldUrl);
    }
  }
  return url;
}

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
      const llmConfigured = Boolean(config.llm.apiKey.trim());
      return {
        ok: true,
        name: 'rehearsal-workbench',
        version: '0.1.0',
        runtime: {
          llmProvider: 'openai-compatible',
          llmConfiguredProvider: config.llm.provider,
          llmModel: config.llm.model,
          llmConfigured,
          ttsProvider: config.tts.provider,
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
      const config = await getStaticConfig();
      if (config.tts.provider === 'openai-compatible') {
        const startedAt = Date.now();
        try {
          await requestOpenAiCompatibleSpeech({
            baseUrl: config.tts.baseUrl,
            apiKey: config.tts.apiKey,
            model: config.tts.model,
            voice: config.tts.voice,
            text: '这是一段语音测试。如果你能听到这句话，说明语音播报工作正常。',
            responseFormat: 'mp3',
            timeoutMs: 45_000,
          });
          return {
            ok: true,
            provider: 'openai-compatible',
            voice: config.tts.voice,
            latencyMs: Date.now() - startedAt,
            cached: false,
          };
        } catch (error) {
          return {
            ok: false,
            provider: 'openai-compatible',
            voice: config.tts.voice,
            latencyMs: Date.now() - startedAt,
            error: error instanceof Error ? error.message : String(error),
          };
        }
      }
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

  synthesizeTts: (text: string) =>
    guard<TtsSynthesisResponse>(async () => {
      const config = await getStaticConfig();
      if (config.tts.provider !== 'openai-compatible') {
        // Browser speechSynthesis mode; callers fall back on 503.
        throw new StaticHttpError(503, '当前为浏览器朗读模式', { fallback: 'browser' });
      }
      const clean = text.trim();
      if (!clean) throw new StaticHttpError(400, '缺少要朗读的文本');
      let blob: Blob;
      try {
        blob = await requestOpenAiCompatibleSpeech({
          baseUrl: config.tts.baseUrl,
          apiKey: config.tts.apiKey,
          model: config.tts.model,
          voice: config.tts.voice,
          text: clean,
          responseFormat: 'mp3',
        });
      } catch (error) {
        throw new StaticHttpError(502, error instanceof Error ? error.message : 'TTS 合成失败');
      }
      const normalizedBlob = blob.type.startsWith('audio/') ? blob : new Blob([blob], { type: 'audio/mpeg' });
      const key = `${config.tts.model}:${config.tts.voice}:${clean}`;
      const url = cacheTtsBlobUrl(key, normalizedBlob);
      return {
        url,
        voice: config.tts.voice,
        cached: false,
        mime: normalizedBlob.type || 'audio/mpeg',
      };
    }),

  cloneTtsVoice: (input: TtsCloneInput) =>
    guard<TtsCloneResponse>(async () => {
      const config = await getStaticConfig();
      if (config.tts.provider !== 'openai-compatible') {
        throw new StaticHttpError(400, '请先在设置中把 TTS 引擎切换为 OpenAI 兼容并保存');
      }
      if (!config.tts.baseUrl.trim()) throw new StaticHttpError(400, '尚未填写 TTS Base URL');
      if (!config.tts.apiKey.trim()) throw new StaticHttpError(400, '尚未填写 TTS API Key');
      const name = input.name.trim();
      const text = input.text.trim();
      if (!name) throw new StaticHttpError(400, '请填写音色名称');
      if (name.length > 40) throw new StaticHttpError(400, '音色名称不能超过 40 个字符');
      if (!text) throw new StaticHttpError(400, '请填写参考音频对应的文字内容（声音复刻通常必需）');
      if (!input.file || input.file.size <= 0) throw new StaticHttpError(400, '缺少参考音频文件');
      if (input.file.size > 10 * 1024 * 1024) throw new StaticHttpError(413, '参考音频不能超过 10MB');
      try {
        const result = await uploadOpenAiCompatibleVoice({
          baseUrl: config.tts.baseUrl,
          apiKey: config.tts.apiKey,
          clonePath: config.tts.clonePath,
          name,
          text,
          file: input.file,
          filename: input.filename || 'voice-sample.wav',
        });
        return { ok: true, uri: result.uri, name: result.name, provider: 'openai-compatible' };
      } catch (error) {
        throw new StaticHttpError(502, error instanceof Error ? error.message : '音色创建失败');
      }
    }),

  uploadDocument: (file: File) =>
    guard<ParsedDocument>(() => staticEngine.uploadDocument(file)),
  getDocument: (id: string) => guard<ParsedDocument>(() => staticEngine.getDocument(id)),

  createSession: (input: { documentId: string; prompt?: string; title?: string }) =>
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
