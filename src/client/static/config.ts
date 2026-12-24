import type { AppConfig, AsrConfig, LlmConfig, ProviderKind, PublicAppConfig, TtsConfig } from '../../shared/types.js';
import { staticDb } from './db.js';
import { StaticHttpError } from './errors.js';

interface StoredConfig {
  llm?: Partial<LlmConfig>;
  tts?: Partial<TtsConfig>;
  asr?: Partial<AsrConfig>;
}

export interface StaticConfigPatch {
  llm?: Partial<LlmConfig>;
  tts?: Partial<TtsConfig>;
  asr?: Partial<AsrConfig>;
}

function defaultConfig(): AppConfig {
  return {
    llm: {
      provider: 'mock',
      baseUrl: 'https://api.deepseek.com',
      apiKey: '',
      model: 'deepseek-flash',
      judgeModel: 'deepseek-flash',
      temperature: 0.4,
      strictGrounding: true,
    },
    tts: {
      provider: 'browser',
      voice: 'browser-default',
      edgeTtsBin: 'edge-tts',
    },
    asr: {
      provider: 'browser',
      language: 'zh-CN',
    },
  };
}

export async function getStaticConfig(): Promise<AppConfig> {
  const base = defaultConfig();
  const stored = (await staticDb.getStoredConfig<StoredConfig>()) ?? {};
  const storedLlm = stored.llm ?? {};
  const hasStoredKey = Object.prototype.hasOwnProperty.call(storedLlm, 'apiKey');
  const provider: ProviderKind =
    storedLlm.provider === 'openai-compatible' || storedLlm.provider === 'mock'
      ? storedLlm.provider
      : base.llm.provider;

  return {
    llm: {
      ...base.llm,
      ...storedLlm,
      provider,
      apiKey: hasStoredKey ? (storedLlm.apiKey ?? '') : base.llm.apiKey,
    },
    // The static build has no Node sidecar, so speech synthesis is always in-browser.
    tts: { ...base.tts, ...(stored.tts ?? {}), provider: 'browser' },
    asr: { ...base.asr, ...(stored.asr ?? {}), provider: 'browser' },
  };
}

export async function updateStaticConfig(patch: StaticConfigPatch): Promise<PublicAppConfig> {
  const stored = (await staticDb.getStoredConfig<StoredConfig>()) ?? {};
  const next: StoredConfig = { ...stored };

  if (patch.llm) {
    const { apiKey, ...rest } = patch.llm;
    const llm: Partial<LlmConfig> = { ...(stored.llm ?? {}), ...rest };
    // An absent apiKey must not erase the previously saved browser-local key.
    if (apiKey !== undefined) llm.apiKey = apiKey;
    next.llm = llm;
  }
  if (patch.tts) {
    const { provider: _ignored, ...ttsRest } = patch.tts;
    next.tts = { ...(stored.tts ?? {}), ...ttsRest, provider: 'browser' };
  }
  if (patch.asr) next.asr = { ...(stored.asr ?? {}), ...patch.asr, provider: 'browser' };

  await staticDb.saveStoredConfig(next);
  return toPublicStaticConfig(await getStaticConfig());
}

export function toPublicStaticConfig(config: AppConfig): PublicAppConfig {
  const { apiKey, ...safeLlm } = config.llm;
  return {
    llm: {
      ...safeLlm,
      hasApiKey: Boolean(apiKey),
      apiKeyPreview: apiKey ? `••••${apiKey.slice(-4)}` : '',
    },
    tts: config.tts,
    asr: config.asr,
  };
}

export function normalizeStaticConfigPatch(input: Record<string, unknown>): StaticConfigPatch {
  const patch: StaticConfigPatch = {};

  if (input.llm && typeof input.llm === 'object') {
    const llm = input.llm as Record<string, unknown>;
    const llmPatch: Partial<LlmConfig> = {};
    if (llm.provider === 'mock' || llm.provider === 'openai-compatible') llmPatch.provider = llm.provider;
    if (typeof llm.baseUrl === 'string' && llm.baseUrl.trim()) llmPatch.baseUrl = llm.baseUrl.trim();
    if (typeof llm.model === 'string' && llm.model.trim()) llmPatch.model = llm.model.trim();
    if (typeof llm.judgeModel === 'string' && llm.judgeModel.trim()) {
      llmPatch.judgeModel = llm.judgeModel.trim();
    }
    if (typeof llm.temperature === 'number' && Number.isFinite(llm.temperature)) {
      llmPatch.temperature = Math.max(0, Math.min(1.5, llm.temperature));
    }
    if (typeof llm.strictGrounding === 'boolean') llmPatch.strictGrounding = llm.strictGrounding;
    if (typeof llm.apiKey === 'string' && llm.apiKey.trim()) llmPatch.apiKey = llm.apiKey.trim();
    patch.llm = llmPatch;
  }

  if (input.tts && typeof input.tts === 'object') {
    const tts = input.tts as Record<string, unknown>;
    const ttsPatch: Partial<TtsConfig> = { provider: 'browser' };
    if (typeof tts.voice === 'string' && tts.voice.trim()) ttsPatch.voice = tts.voice.trim();
    patch.tts = ttsPatch;
  }

  if (input.asr && typeof input.asr === 'object') {
    const asr = input.asr as Record<string, unknown>;
    const asrPatch: Partial<AsrConfig> = {};
    if (typeof asr.language === 'string' && asr.language.trim()) asrPatch.language = asr.language.trim();
    patch.asr = asrPatch;
  }

  return patch;
}

export function assertStaticConfigInput(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== 'object') throw new StaticHttpError(400, '配置格式不正确');
  return body as Record<string, unknown>;
}
