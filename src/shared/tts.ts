/**
 * Shared TTS helpers used by both the Node server and the static browser build.
 * Supports OpenAI-compatible `/audio/speech` endpoints and SiliconFlow-style
 * reference-audio voice cloning (`/uploads/audio/voice`).
 */
import type { TtsConfig, TtsProviderKind, TtsVoiceProfile } from './types.js';

export const DEFAULT_TTS_BASE_URL = 'https://api.siliconflow.cn/v1';
export const DEFAULT_TTS_MODEL = 'FunAudioLLM/CosyVoice2-0.5B';
export const DEFAULT_TTS_CLONE_PATH = '/uploads/audio/voice';
export const DEFAULT_OPENAI_TTS_VOICE = `${DEFAULT_TTS_MODEL}:alex`;
export const MAX_TTS_VOICE_PROFILES = 20;
export const MAX_TTS_VOICE_SAMPLE_BYTES = 10 * 1024 * 1024;

function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, '');
}

/** Resolve the speech endpoint from a base URL or a full `/audio/speech` URL. */
export function ttsSpeechEndpoint(baseUrl: string): string {
  const base = normalizeBaseUrl(baseUrl);
  if (!base) return '';
  if (/\/audio\/speech$/i.test(base)) return base;
  return `${base}/audio/speech`;
}

/** Resolve the voice-clone endpoint from baseUrl + clonePath. */
export function ttsCloneEndpoint(baseUrl: string, clonePath?: string): string {
  const rawPath = (clonePath || DEFAULT_TTS_CLONE_PATH).trim();
  if (/^https?:\/\//i.test(rawPath)) return rawPath.replace(/\/+$/, '');
  const base = normalizeBaseUrl(baseUrl);
  if (!base) return '';
  const root = base.replace(/\/audio\/speech$/i, '').replace(/\/audio$/i, '');
  const suffix = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;
  return `${root}${suffix}`;
}

function extractErrorMessage(raw: string): string {
  if (!raw) return '';
  try {
    const data = JSON.parse(raw) as Record<string, unknown>;
    const candidates: unknown[] = [
      data.error,
      typeof data.error === 'object' && data.error ? (data.error as Record<string, unknown>).message : undefined,
      data.message,
      data.detail,
      typeof data.detail === 'object' && data.detail ? JSON.stringify(data.detail) : undefined,
      data.msg,
    ];
    for (const candidate of candidates) {
      if (typeof candidate === 'string' && candidate.trim()) return candidate.trim().slice(0, 300);
    }
  } catch {
    // fall through to plain text
  }
  return raw.replace(/\s+/g, ' ').trim().slice(0, 300);
}

async function fetchWithTimeout(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal });
  } catch (error) {
    const isAbort =
      (error instanceof DOMException && error.name === 'AbortError') ||
      (typeof error === 'object' && error !== null && (error as { name?: string }).name === 'AbortError');
    if (isAbort) {
      throw new Error(`请求超时（${Math.round(timeoutMs / 1000)} 秒），请检查网络或稍后重试`);
    }
    throw new Error(
      '无法连接 TTS 服务：请检查 Base URL 与网络连接；静态网页由浏览器直连时，还需目标服务允许跨域（CORS）。',
    );
  } finally {
    clearTimeout(timer);
  }
}

export interface OpenAiCompatibleSpeechOptions {
  baseUrl: string;
  apiKey: string;
  model: string;
  voice: string;
  text: string;
  responseFormat?: 'mp3' | 'wav' | 'opus' | 'pcm';
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/** Request speech audio from an OpenAI-compatible `/audio/speech` endpoint. */
export async function requestOpenAiCompatibleSpeech(options: OpenAiCompatibleSpeechOptions): Promise<Blob> {
  const endpoint = ttsSpeechEndpoint(options.baseUrl);
  const apiKey = options.apiKey.trim();
  const model = options.model.trim();
  const voice = options.voice.trim();
  const input = options.text.trim();
  if (!endpoint) throw new Error('尚未填写 TTS Base URL');
  if (!apiKey) throw new Error('尚未填写 TTS API Key');
  if (!model) throw new Error('尚未填写 TTS 模型');
  if (!voice) throw new Error('尚未填写音色 ID（voice）');
  if (!input) throw new Error('用于语音合成的文本为空');

  const response = await fetchWithTimeout(
    options.fetchImpl ?? fetch,
    endpoint,
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        input,
        voice,
        response_format: options.responseFormat ?? 'mp3',
      }),
    },
    options.timeoutMs ?? 60_000,
  );

  if (!response.ok) {
    const detail = extractErrorMessage(await response.text().catch(() => ''));
    throw new Error(`TTS 合成失败（HTTP ${response.status}）${detail ? `：${detail}` : ''}`);
  }

  const contentType = (response.headers.get('content-type') || '').toLowerCase();
  if (contentType.includes('application/json') || contentType.includes('text/')) {
    const detail = extractErrorMessage(await response.text().catch(() => ''));
    throw new Error(`TTS 服务返回了非音频内容${detail ? `：${detail}` : ''}`);
  }
  if (contentType && !contentType.startsWith('audio/') && !contentType.includes('octet-stream') && !contentType.includes('binary')) {
    throw new Error(`TTS 服务返回的内容不是音频（${contentType.split(';')[0]}）`);
  }

  const blob = await response.blob();
  if (!blob || blob.size === 0) throw new Error('TTS 服务返回了空音频');
  return blob;
}

export interface OpenAiCompatibleVoiceUploadOptions {
  baseUrl: string;
  apiKey: string;
  clonePath?: string;
  name: string;
  text: string;
  file: Blob;
  filename?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface VoiceUploadResult {
  uri: string;
  name: string;
}

function pickString(source: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const value = source[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

/** Upload a reference recording and create a custom voice (SiliconFlow-style). */
export async function uploadOpenAiCompatibleVoice(
  options: OpenAiCompatibleVoiceUploadOptions,
): Promise<VoiceUploadResult> {
  const endpoint = ttsCloneEndpoint(options.baseUrl, options.clonePath);
  const apiKey = options.apiKey.trim();
  const name = options.name.trim();
  const text = options.text.trim();
  if (!endpoint) throw new Error('尚未填写 TTS Base URL');
  if (!apiKey) throw new Error('尚未填写 TTS API Key');
  if (!name) throw new Error('请填写音色名称');
  if (name.length > 40) throw new Error('音色名称不能超过 40 个字符');
  if (!text) throw new Error('请填写参考音频对应的文字内容（声音复刻通常必需）');
  if (!options.file || options.file.size <= 0) throw new Error('缺少参考音频文件');
  if (options.file.size > MAX_TTS_VOICE_SAMPLE_BYTES) throw new Error('参考音频不能超过 10MB');

  const form = new FormData();
  form.append('file', options.file, options.filename || 'voice-sample.wav');
  form.append('customName', name);
  form.append('text', text);

  const response = await fetchWithTimeout(
    options.fetchImpl ?? fetch,
    endpoint,
    {
      method: 'POST',
      headers: { authorization: `Bearer ${apiKey}` },
      body: form,
    },
    options.timeoutMs ?? 90_000,
  );

  const raw = await response.text().catch(() => '');
  if (!response.ok) {
    const detail = extractErrorMessage(raw);
    throw new Error(`创建自定义音色失败（HTTP ${response.status}）${detail ? `：${detail}` : ''}`);
  }

  let uri = '';
  try {
    const data = JSON.parse(raw) as unknown;
    if (typeof data === 'string') {
      uri = data.trim();
    } else if (data && typeof data === 'object') {
      const record = data as Record<string, unknown>;
      const nested =
        record.data && typeof record.data === 'object' ? (record.data as Record<string, unknown>) : {};
      uri = pickString(record, ['uri', 'voice', 'voice_id', 'id']) || pickString(nested, ['uri', 'voice', 'voice_id', 'id']);
    }
  } catch {
    const detail = extractErrorMessage(raw);
    throw new Error(`音色创建接口返回的不是 JSON${detail ? `：${detail}` : ''}`);
  }
  if (!uri) {
    const detail = extractErrorMessage(raw);
    throw new Error(`音色创建接口未返回音色 URI${detail ? `：${detail}` : ''}`);
  }
  return { uri, name };
}

/** Sanitize stored voice profiles (used both on read and on config writes). */
export function normalizeVoiceProfiles(input: unknown): TtsVoiceProfile[] {
  if (!Array.isArray(input)) return [];
  const profiles: TtsVoiceProfile[] = [];
  const seenUris = new Set<string>();
  const seenIds = new Set<string>();
  for (const raw of input) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    const uri = typeof item.uri === 'string' ? item.uri.trim().slice(0, 500) : '';
    if (!uri || seenUris.has(uri)) continue;
    const name = (typeof item.name === 'string' ? item.name.trim().slice(0, 40) : '') || '自定义音色';
    let id = typeof item.id === 'string' ? item.id.trim().slice(0, 60) : '';
    if (!id || seenIds.has(id)) id = `voice_${profiles.length + 1}`;
    const createdAt =
      typeof item.createdAt === 'string' && item.createdAt.trim()
        ? item.createdAt.trim()
        : new Date().toISOString();
    profiles.push({ id, name, uri, provider: 'openai-compatible', createdAt });
    seenUris.add(uri);
    seenIds.add(id);
    if (profiles.length >= MAX_TTS_VOICE_PROFILES) break;
  }
  return profiles;
}

/** Parse a TTS provider name, rejecting unknown values (and edge-tts in static mode). */
export function parseTtsProvider(value: unknown, allowEdgeTts: boolean): TtsProviderKind | undefined {
  if (typeof value !== 'string') return undefined;
  const provider = value.trim();
  if (provider === 'openai-compatible' || provider === 'browser') return provider;
  if (provider === 'edge-tts' && allowEdgeTts) return 'edge-tts';
  return undefined;
}

/** Normalize a TTS section from an untrusted config PUT body. */
export function normalizeTtsPatch(
  input: unknown,
  options: { allowEdgeTts: boolean },
): Partial<TtsConfig> {
  if (!input || typeof input !== 'object') return {};
  const raw = input as Record<string, unknown>;
  const patch: Partial<TtsConfig> = {};
  const provider = parseTtsProvider(raw.provider, options.allowEdgeTts);
  if (provider) patch.provider = provider;
  if (typeof raw.voice === 'string' && raw.voice.trim()) patch.voice = raw.voice.trim().slice(0, 300);
  if (typeof raw.edgeTtsBin === 'string') patch.edgeTtsBin = raw.edgeTtsBin.trim().slice(0, 300) || 'edge-tts';
  if (typeof raw.baseUrl === 'string' && raw.baseUrl.trim()) {
    patch.baseUrl = raw.baseUrl.trim().replace(/\/+$/, '').slice(0, 500);
  }
  if (typeof raw.apiKey === 'string' && raw.apiKey.trim()) patch.apiKey = raw.apiKey.trim().slice(0, 500);
  if (typeof raw.model === 'string' && raw.model.trim()) patch.model = raw.model.trim().slice(0, 200);
  if (typeof raw.clonePath === 'string') {
    patch.clonePath = raw.clonePath.trim().slice(0, 300) || DEFAULT_TTS_CLONE_PATH;
  }
  if (Array.isArray(raw.voiceProfiles)) {
    patch.voiceProfiles = normalizeVoiceProfiles(raw.voiceProfiles);
  }
  return patch;
}
