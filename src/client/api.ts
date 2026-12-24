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

export class ApiError extends Error {
  status: number;
  details?: unknown;
  constructor(message: string, status: number, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.details = details;
  }
}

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

export interface HealthResponse {
  ok: boolean;
  name: string;
  version: string;
  runtime: {
    llmProvider: string;
    llmConfiguredProvider: string;
    llmModel: string;
    ttsProvider: string;
    ttsVoice: string;
    asrProvider: string;
  };
}

export interface LlmTestResponse {
  ok: boolean;
  mock?: boolean;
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

export const api = {
  health: () => request<HealthResponse>('/api/health'),
  getCatalog: () => request<{ scenarios: Scenario[]; rubrics: Rubric[] }>('/api/catalog'),
  getConfig: () => request<PublicAppConfig>('/api/config'),
  updateConfig: (patch: Partial<AppConfig> | Record<string, unknown>) =>
    request<PublicAppConfig>('/api/config', jsonInit('PUT', patch)),
  testLlm: () => request<LlmTestResponse>('/api/config/test-llm', { method: 'POST' }),
  testTts: () => request<TtsTestResponse>('/api/config/test-tts', { method: 'POST' }),
  synthesizeTts: (text: string) => request<TtsSynthesisResponse>('/api/tts', jsonInit('POST', { text })),

  uploadDocument: (file: File) => {
    const form = new FormData();
    form.append('file', file, file.name);
    return request<ParsedDocument>('/api/documents', { method: 'POST', body: form });
  },
  getDocument: (id: string) => request<ParsedDocument>(`/api/documents/${encodeURIComponent(id)}`),

  createSession: (input: { documentId: string; scenarioId: string; title?: string }) =>
    request<SessionRecord>('/api/sessions', jsonInit('POST', input)),
  listSessions: () => request<{ sessions: SessionSummary[] }>('/api/sessions'),
  getSession: (id: string) => request<SessionRecord>(`/api/sessions/${encodeURIComponent(id)}`),
  startSession: (id: string) =>
    request<SessionRecord>(`/api/sessions/${encodeURIComponent(id)}/start`, { method: 'POST' }),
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
    return request<AnswerResponse>(`/api/sessions/${encodeURIComponent(id)}/answer`, {
      method: 'POST',
      body: form,
    });
  },
  finishSession: (id: string) =>
    request<FinishResponse>(`/api/sessions/${encodeURIComponent(id)}/finish`, { method: 'POST' }),
  retryLastAnswer: (id: string) =>
    request<{ session: SessionRecord; removedTurnId: string }>(
      `/api/sessions/${encodeURIComponent(id)}/retry-last`,
      { method: 'POST' },
    ),
  deleteSession: (id: string) =>
    request<{ ok: boolean; id: string }>(`/api/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  audioUrl: (sessionId: string, file: string) =>
    `/api/sessions/${encodeURIComponent(sessionId)}/audio/${encodeURIComponent(file)}`,
  sessionJsonUrl: (sessionId: string) => `/api/sessions/${encodeURIComponent(sessionId)}`,
  sessionMarkdownUrl: (sessionId: string) =>
    `/api/sessions/${encodeURIComponent(sessionId)}/export.md`,
};
