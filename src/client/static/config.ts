import {
  DEFAULT_OPENAI_TTS_VOICE,
  DEFAULT_TTS_BASE_URL,
  DEFAULT_TTS_CLONE_PATH,
  DEFAULT_TTS_MODEL,
  normalizeTtsPatch,
  normalizeVoiceProfiles,
  parseTtsProvider,
} from '../../shared/tts.js';
import type { AppConfig, AsrConfig, LlmConfig, ProviderKind, PublicAppConfig, TtsConfig, TtsProviderKind } from '../../shared/types.js';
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
      provider: 'openai-compatible',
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
      baseUrl: DEFAULT_TTS_BASE_URL,
      apiKey: '',
      model: DEFAULT_TTS_MODEL,
      clonePath: DEFAULT_TTS_CLONE_PATH,
      voiceProfiles: [],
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
  const provider: ProviderKind = 'openai-compatible';
  const storedTts = stored.tts ?? {};
  const hasStoredTtsKey = Object.prototype.hasOwnProperty.call(storedTts, 'apiKey');
  // Static build has no Node sidecar: only browser speechSynthesis or direct
  // OpenAI-compatible TTS requests from the browser are possible.
  const ttsProvider: TtsProviderKind = parseTtsProvider(storedTts.provider, false) ?? 'browser';
  const tts: TtsConfig = {
    ...base.tts,
    ...storedTts,
    provider: ttsProvider,
    apiKey: hasStoredTtsKey ? (storedTts.apiKey ?? '') : base.tts.apiKey,
    voiceProfiles: normalizeVoiceProfiles(storedTts.voiceProfiles ?? base.tts.voiceProfiles),
  };
  if (ttsProvider === 'openai-compatible' && (!tts.voice.trim() || tts.voice === 'browser-default')) {
    tts.voice = DEFAULT_OPENAI_TTS_VOICE;
  }

  return {
    llm: {
      ...base.llm,
      ...storedLlm,
      provider,
      apiKey: hasStoredKey ? (storedLlm.apiKey ?? '') : base.llm.apiKey,
    },
    tts,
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
    const { apiKey, voiceProfiles, ...ttsRest } = patch.tts;
    const previous = stored.tts ?? {};
    let provider: TtsProviderKind = 'browser';
    if (patch.tts.provider === 'openai-compatible') provider = 'openai-compatible';
    else if (patch.tts.provider === 'browser') provider = 'browser';
    else provider = parseTtsProvider(previous.provider, false) ?? 'browser';
    const tts: Partial<TtsConfig> = { ...previous, ...ttsRest, provider };
    // An absent apiKey must not erase the previously saved TTS key.
    if (apiKey !== undefined) tts.apiKey = apiKey;
    if (voiceProfiles !== undefined) tts.voiceProfiles = normalizeVoiceProfiles(voiceProfiles);
    next.tts = tts;
  }
  if (patch.asr) next.asr = { ...(stored.asr ?? {}), ...patch.asr, provider: 'browser' };

  await staticDb.saveStoredConfig(next);
  return toPublicStaticConfig(await getStaticConfig());
}

export function toPublicStaticConfig(config: AppConfig): PublicAppConfig {
  const { apiKey, ...safeLlm } = config.llm;
  const { apiKey: ttsApiKey, ...safeTts } = config.tts;
  return {
    llm: {
      ...safeLlm,
      hasApiKey: Boolean(apiKey),
      apiKeyPreview: apiKey ? `••••${apiKey.slice(-4)}` : '',
    },
    tts: {
      ...safeTts,
      hasApiKey: Boolean(ttsApiKey),
      apiKeyPreview: ttsApiKey ? `••••${ttsApiKey.slice(-4)}` : '',
    },
    asr: config.asr,
  };
}

export function normalizeStaticConfigPatch(input: Record<string, unknown>): StaticConfigPatch {
  const patch: StaticConfigPatch = {};

  if (input.llm && typeof input.llm === 'object') {
    const llm = input.llm as Record<string, unknown>;
    const llmPatch: Partial<LlmConfig> = {};
    if (llm.provider === 'openai-compatible') llmPatch.provider = llm.provider;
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
    patch.tts = normalizeTtsPatch(input.tts, { allowEdgeTts: false });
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
