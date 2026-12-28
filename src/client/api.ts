import type {
  AppConfig,
  ParsedDocument,
  PublicAppConfig,
  Rubric,
  Scenario,
  SessionRecord,
  SessionReport,
  SessionSummary,
  PendingQuestion,
  Turn,
  TurnAudioAnalysis,
} from '../shared/types';
import { ApiError } from './errors';
import { STATIC_MODE } from './staticMode';
import { staticApi } from './static/api';

export { ApiError };

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, init);
  } catch {
    throw new ApiError('无法连接本地服务，请确认后端已启动（默认端口 8787）', 0);
  }
  const raw = await response.text();
  let data: unknown = null;
  if (raw) {
    try {
      data = JSON.parse(raw);
    } catch {
      data = null;
    }
  }
  if (!response.ok) {
    const payload = (data ?? {}) as { error?: string; details?: unknown };
    throw new ApiError(payload.error || `请求失败（HTTP ${response.status}）`, response.status, payload.details);
  }
  return data as T;
}

function jsonInit(method: string, body: unknown): RequestInit {
  return {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  };
}

function sessionPath(id: string): string {
  return `/api/sessions/${encodeURIComponent(id)}`;
}

function audioPath(sessionId: string, file: string): string {
  return `/api/sessions/${encodeURIComponent(sessionId)}/audio/${encodeURIComponent(file)}`;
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

async function downloadFromServer(url: string, filename: string): Promise<void> {
  let response: Response;
  try {
    response = await fetch(url);
  } catch {
    throw new ApiError('无法连接本地服务，请确认后端已启动（默认端口 8787）', 0);
  }
  if (!response.ok) {
    const raw = await response.text();
    let message = `导出失败（HTTP ${response.status}）`;
    try {
      const payload = JSON.parse(raw) as { error?: string };
      if (payload.error) message = payload.error;
    } catch {
      // ignore non-JSON error body
    }
    throw new ApiError(message, response.status);
  }
  triggerDownload(await response.blob(), filename);
}

export interface HealthResponse {
  ok: boolean;
  name: string;
  version: string;
  runtime: {
    llmProvider: string;
    llmConfiguredProvider: string;
    llmModel: string;
    llmConfigured?: boolean;
    ttsProvider: string;
    ttsVoice: string;
    asrProvider: string;
  };
}

export interface LlmTestResponse {
  ok: boolean;
  model?: string;
  latencyMs?: number;
  reply?: string;
  message?: string;
  error?: string;
}

export interface TtsTestResponse {
  ok: boolean;
  provider: string;
  voice?: string;
  latencyMs?: number;
  cached?: boolean;
  message?: string;
  error?: string;
}

export interface AnswerResponse {
  session: SessionRecord;
  turn: Turn;
  nextQuestion: PendingQuestion | null;
  done: boolean;
}

export interface FinishResponse {
  session: SessionRecord;
  report: SessionReport;
}

export interface TtsSynthesisResponse {
  url: string;
  voice: string;
  cached: boolean;
  mime: string;
}

export interface TtsCloneInput {
  file: Blob;
  filename?: string;
  name: string;
  text: string;
}

export interface TtsCloneResponse {
  ok: boolean;
  uri: string;
  name: string;
  provider: 'openai-compatible';
}

export const api = {
  health: () => (STATIC_MODE ? staticApi.health() : request<HealthResponse>('/api/health')),
  getCatalog: () =>
    STATIC_MODE
      ? staticApi.getCatalog()
      : request<{ scenarios: Scenario[]; rubrics: Rubric[] }>('/api/catalog'),
  getConfig: () => (STATIC_MODE ? staticApi.getConfig() : request<PublicAppConfig>('/api/config')),
  updateConfig: (patch: Partial<AppConfig> | Record<string, unknown>) =>
    STATIC_MODE
      ? staticApi.updateConfig(patch)
      : request<PublicAppConfig>('/api/config', jsonInit('PUT', patch)),
  testLlm: () => (STATIC_MODE ? staticApi.testLlm() : request<LlmTestResponse>('/api/config/test-llm', { method: 'POST' })),
  testTts: () => (STATIC_MODE ? staticApi.testTts() : request<TtsTestResponse>('/api/config/test-tts', { method: 'POST' })),
  synthesizeTts: (text: string) =>
    STATIC_MODE ? staticApi.synthesizeTts(text) : request<TtsSynthesisResponse>('/api/tts', jsonInit('POST', { text })),
  cloneTtsVoice: (input: TtsCloneInput) => {
    if (STATIC_MODE) return staticApi.cloneTtsVoice(input);
    const form = new FormData();
    form.append('file', input.file, input.filename || 'voice-sample.wav');
    form.append('name', input.name);
    form.append('text', input.text);
    return request<TtsCloneResponse>('/api/tts/clone', { method: 'POST', body: form });
  },

  uploadDocument: (file: File) => {
    if (STATIC_MODE) return staticApi.uploadDocument(file);
    const form = new FormData();
    form.append('file', file, file.name);
    return request<ParsedDocument>('/api/documents', { method: 'POST', body: form });
  },
  getDocument: (id: string) =>
    STATIC_MODE ? staticApi.getDocument(id) : request<ParsedDocument>(`/api/documents/${encodeURIComponent(id)}`),

  createSession: (input: { documentId: string; prompt?: string; title?: string }) =>
    STATIC_MODE ? staticApi.createSession(input) : request<SessionRecord>('/api/sessions', jsonInit('POST', input)),
  listSessions: () =>
    STATIC_MODE ? staticApi.listSessions() : request<{ sessions: SessionSummary[] }>('/api/sessions'),
  getSession: (id: string) =>
    STATIC_MODE ? staticApi.getSession(id) : request<SessionRecord>(sessionPath(id)),
  startSession: (id: string) =>
    STATIC_MODE ? staticApi.startSession(id) : request<SessionRecord>(`${sessionPath(id)}/start`, { method: 'POST' }),
  submitAnswer: (
    id: string,
    payload: {
      transcript: string;
      durationSec: number;
      startedAt?: string;
      audio?: Blob | null;
      audioAnalysis?: TurnAudioAnalysis | null;
    },
  ) => {
    if (STATIC_MODE) return staticApi.submitAnswer(id, payload);
    const form = new FormData();
    form.append('transcript', payload.transcript);
    form.append('durationSec', String(payload.durationSec));
    if (payload.startedAt) form.append('startedAt', payload.startedAt);
    if (payload.audio && payload.audio.size > 0) {
      const ext = payload.audio.type.includes('mp4') ? 'mp4' : payload.audio.type.includes('ogg') ? 'ogg' : 'webm';
      form.append('audio', payload.audio, `answer.${ext}`);
    }
    if (payload.audioAnalysis) {
      form.append('audioAnalysis', JSON.stringify(payload.audioAnalysis));
    }
    return request<AnswerResponse>(`${sessionPath(id)}/answer`, {
      method: 'POST',
      body: form,
    });
  },
  finishSession: (id: string) =>
    STATIC_MODE
      ? staticApi.finishSession(id)
      : request<FinishResponse>(`${sessionPath(id)}/finish`, { method: 'POST' }),
  retryLastAnswer: (id: string) =>
    STATIC_MODE
      ? staticApi.retryLastAnswer(id)
      : request<{ session: SessionRecord; removedTurnId: string }>(`${sessionPath(id)}/retry-last`, {
          method: 'POST',
        }),
  deleteSession: (id: string) =>
    STATIC_MODE
      ? staticApi.deleteSession(id)
      : request<{ ok: boolean; id: string }>(sessionPath(id), { method: 'DELETE' }),

  audioUrl: (sessionId: string, file: string) => audioPath(sessionId, file),
  sessionJsonUrl: (sessionId: string) => sessionPath(sessionId),
  sessionMarkdownUrl: (sessionId: string) => `${sessionPath(sessionId)}/export.md`,
  getAudioSource: (sessionId: string, file: string) =>
    STATIC_MODE ? staticApi.getAudioSource(sessionId, file) : Promise.resolve(audioPath(sessionId, file)),
  downloadSessionMarkdown: (sessionId: string) =>
    STATIC_MODE
      ? staticApi.downloadSessionMarkdown(sessionId)
      : downloadFromServer(`${sessionPath(sessionId)}/export.md`, `${sessionId}-report.md`),
  downloadSessionJson: (sessionId: string) =>
    STATIC_MODE
      ? staticApi.downloadSessionJson(sessionId)
      : downloadFromServer(sessionPath(sessionId), `${sessionId}.json`),
};
