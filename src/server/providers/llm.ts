import type { AppConfig } from '../../shared/types.js';
import type { ChatMessage, ChatOptions, LlmProvider } from './types.js';

export class MockLlmProvider implements LlmProvider {
  readonly id = 'mock';
  readonly model = 'mock';
  readonly isMock = true;

  async chat(): Promise<string> {
    throw new Error('Mock LLM provider has no live endpoint. Use the local heuristic path instead.');
  }
}

export interface OpenAiCompatibleOptions {
  baseUrl: string;
  apiKey: string;
  model: string;
  temperature: number;
}

function endpointFor(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '');
  if (trimmed.endsWith('/chat/completions')) return trimmed;
  return `${trimmed}/chat/completions`;
}

function extractErrorMessage(rawBody: string, status: number): string {
  try {
    const parsed = JSON.parse(rawBody) as {
      error?: { message?: string } | string;
      message?: string;
    };
    if (typeof parsed.error === 'string') return parsed.error;
    if (parsed.error && typeof parsed.error.message === 'string') return parsed.error.message;
    if (typeof parsed.message === 'string') return parsed.message;
  } catch {
    // fall through
  }
  const snippet = rawBody.replace(/\s+/g, ' ').trim().slice(0, 300);
  return snippet || `HTTP ${status}`;
}

export class OpenAiCompatibleProvider implements LlmProvider {
  readonly id = 'openai-compatible';
  readonly model: string;
  readonly isMock = false;
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly temperature: number;

  constructor(options: OpenAiCompatibleOptions) {
    this.baseUrl = options.baseUrl;
    this.apiKey = options.apiKey;
    this.model = options.model;
    this.temperature = options.temperature;
  }

  async chat(messages: ChatMessage[], options: ChatOptions = {}): Promise<string> {
    const body: Record<string, unknown> = {
      model: options.model || this.model,
      messages,
      temperature: options.temperature ?? this.temperature,
      stream: false,
    };
    if (options.maxTokens) body.max_tokens = options.maxTokens;
    if (options.json) body.response_format = { type: 'json_object' };

    try {
      return await this.request(body, options.timeoutMs ?? 90_000);
    } catch (error) {
      // Some compatible endpoints reject response_format; retry once as plain chat.
      if (options.json && error instanceof LlmHttpError && error.status === 400) {
        delete body.response_format;
        return await this.request(body, options.timeoutMs ?? 90_000);
      }
      throw error;
    }
  }

  private async request(body: Record<string, unknown>, timeoutMs: number): Promise<string> {
    let response: Response;
    try {
      response = await fetch(endpointFor(this.baseUrl), {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new LlmHttpError(0, `无法连接模型服务（${this.baseUrl}）：${reason}`);
    }

    const raw = await response.text();
    if (!response.ok) {
      throw new LlmHttpError(response.status, extractErrorMessage(raw, response.status));
    }

    let parsed: {
      choices?: { message?: { content?: string | { text?: string }[] } }[];
    };
    try {
      parsed = JSON.parse(raw) as typeof parsed;
    } catch {
      throw new LlmHttpError(response.status, `模型服务返回了非 JSON 响应：${raw.slice(0, 200)}`);
    }

    const content = parsed.choices?.[0]?.message?.content;
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) {
      return content.map((part) => part.text ?? '').join('');
    }
    throw new LlmHttpError(response.status, '模型响应中没有可用的 content 字段');
  }
}

export class LlmHttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'LlmHttpError';
    this.status = status;
  }
}

export function createLlmProvider(config: AppConfig): LlmProvider {
  const llm = config.llm;
  if (llm.provider === 'openai-compatible' && llm.apiKey.trim()) {
    return new OpenAiCompatibleProvider({
      baseUrl: llm.baseUrl,
      apiKey: llm.apiKey.trim(),
      model: llm.model,
      temperature: llm.temperature,
    });
  }
  return new MockLlmProvider();
}

/** Extract JSON from a model reply that may be wrapped in fences or prose. */
export function parseJsonLoose<T>(raw: string): T {
  const text = raw.trim().replace(/^﻿/, '');
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : text;

  const tryParse = (value: string): T | null => {
    try {
      return JSON.parse(value) as T;
    } catch {
      return null;
    }
  };

  const direct = tryParse(candidate);
  if (direct !== null) return direct;

  const objectStart = candidate.indexOf('{');
  const objectEnd = candidate.lastIndexOf('}');
  if (objectStart >= 0 && objectEnd > objectStart) {
    const sliced = tryParse(candidate.slice(objectStart, objectEnd + 1));
    if (sliced !== null) return sliced;
  }
  const arrayStart = candidate.indexOf('[');
  const arrayEnd = candidate.lastIndexOf(']');
  if (arrayStart >= 0 && arrayEnd > arrayStart) {
    const sliced = tryParse(candidate.slice(arrayStart, arrayEnd + 1));
    if (sliced !== null) return sliced;
  }
  throw new Error(`模型返回的不是合法 JSON：${candidate.slice(0, 160)}`);
}

export interface LlmTestResult {
  ok: boolean;
  mock?: boolean;
  model?: string;
  latencyMs?: number;
  reply?: string;
  message?: string;
  error?: string;
}

export async function testLlmConnection(config: AppConfig): Promise<LlmTestResult> {
  const provider = createLlmProvider(config);
  if (provider.isMock) {
    return {
      ok: true,
      mock: true,
      model: 'mock',
      message: '当前为 Mock 模式：无需 API Key 即可走通流程；填写 Key 后切换为真实模型。',
    };
  }
  const startedAt = Date.now();
  try {
    const reply = await provider.chat(
      [
        { role: 'system', content: '你是连接测试助手。' },
        { role: 'user', content: '请只回复“连接正常”四个字。' },
      ],
      { maxTokens: 16, timeoutMs: 20_000 },
    );
    return {
      ok: true,
      model: provider.model,
      latencyMs: Date.now() - startedAt,
      reply: reply.trim().slice(0, 80),
    };
  } catch (error) {
    return {
      ok: false,
      model: provider.model,
      latencyMs: Date.now() - startedAt,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
