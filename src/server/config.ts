import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import YAML from 'yaml';
import { rubricSchema, scenarioSchema } from '../shared/schemas.js';
import {
  DEFAULT_OPENAI_TTS_VOICE,
  DEFAULT_TTS_BASE_URL,
  DEFAULT_TTS_CLONE_PATH,
  DEFAULT_TTS_MODEL,
  normalizeVoiceProfiles,
  parseTtsProvider,
} from '../shared/tts.js';
import type {
  AppConfig,
  AsrConfig,
  LlmConfig,
  ProviderKind,
  PublicAppConfig,
  Rubric,
  Scenario,
  TtsConfig,
  TtsProviderKind,
} from '../shared/types.js';

export const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

dotenv.config({ path: path.join(ROOT_DIR, '.env'), quiet: true });
dotenv.config({ path: path.join(ROOT_DIR, '.env.local'), override: true, quiet: true });

export const CONFIG_DIR = path.join(ROOT_DIR, 'config');
export const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.join(ROOT_DIR, 'data');

export const PATHS = {
  data: DATA_DIR,
  configFile: path.join(DATA_DIR, 'config.json'),
  dbFile: path.join(DATA_DIR, 'app.db'),
  uploads: path.join(DATA_DIR, 'uploads'),
  sessions: path.join(DATA_DIR, 'sessions'),
  tts: path.join(DATA_DIR, 'tts'),
  rubrics: path.join(CONFIG_DIR, 'rubrics'),
  scenarios: path.join(CONFIG_DIR, 'scenarios'),
};

export function ensureDataDirs(): void {
  for (const dir of [PATHS.data, PATHS.uploads, PATHS.sessions, PATHS.tts]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

export interface StoredConfig {
  llm?: Partial<LlmConfig>;
  tts?: Partial<TtsConfig>;
  asr?: Partial<AsrConfig>;
}

export interface ConfigPatch {
  llm?: Partial<LlmConfig>;
  tts?: Partial<TtsConfig>;
  asr?: Partial<AsrConfig>;
}

function envDefaults(): AppConfig {
  const env = process.env;
  const apiKey = env.LLM_API_KEY || env.DEEPSEEK_API_KEY || '';
  const provider: ProviderKind = 'openai-compatible';

  const model = env.LLM_MODEL || 'deepseek-flash';
  const ttsProvider: TtsProviderKind =
    parseTtsProvider(env.TTS_PROVIDER, true) || 'edge-tts';
  const ttsVoice =
    env.TTS_VOICE ||
    (ttsProvider === 'openai-compatible'
      ? DEFAULT_OPENAI_TTS_VOICE
      : ttsProvider === 'browser'
        ? 'browser-default'
        : 'zh-CN-YunxiNeural');

  return {
    llm: {
      provider,
      baseUrl: env.LLM_BASE_URL || 'https://api.deepseek.com',
      apiKey,
      model,
      judgeModel: env.LLM_JUDGE_MODEL || model,
      temperature: env.LLM_TEMPERATURE ? Number(env.LLM_TEMPERATURE) : 0.4,
      strictGrounding: env.LLM_STRICT_GROUNDING !== 'false',
    },
    tts: {
      provider: ttsProvider,
      voice: ttsVoice,
      edgeTtsBin: env.EDGE_TTS_BIN || 'edge-tts',
      baseUrl: env.TTS_BASE_URL || DEFAULT_TTS_BASE_URL,
      apiKey: env.TTS_API_KEY || '',
      model: env.TTS_MODEL || DEFAULT_TTS_MODEL,
      clonePath: env.TTS_CLONE_PATH || DEFAULT_TTS_CLONE_PATH,
      voiceProfiles: [],
    },
    asr: {
      provider: 'browser',
      language: env.ASR_LANGUAGE || 'zh-CN',
    },
  };
}

function readStoredConfig(): StoredConfig | null {
  try {
    if (!fs.existsSync(PATHS.configFile)) return null;
    const raw = fs.readFileSync(PATHS.configFile, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as StoredConfig) : null;
  } catch (error) {
    console.warn('[config] Failed to read config.json, using defaults:', error);
    return null;
  }
}

function writeStoredConfig(config: StoredConfig): void {
  fs.mkdirSync(PATHS.data, { recursive: true });
  const tmp = `${PATHS.configFile}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(config, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, PATHS.configFile);
}

export function getConfig(): AppConfig {
  const base = envDefaults();
  const stored = readStoredConfig();
  const storedLlm = stored?.llm ?? {};
  const hasStoredKey = Object.prototype.hasOwnProperty.call(storedLlm, 'apiKey');
  const storedTts = stored?.tts ?? {};
  const hasStoredTtsKey = Object.prototype.hasOwnProperty.call(storedTts, 'apiKey');

  const mergedTts: TtsConfig = {
    ...base.tts,
    ...storedTts,
    apiKey: hasStoredTtsKey ? (storedTts.apiKey ?? '') : base.tts.apiKey,
    voiceProfiles: normalizeVoiceProfiles(storedTts.voiceProfiles ?? base.tts.voiceProfiles),
  };
  if (mergedTts.provider === 'openai-compatible') {
    if (!mergedTts.voice.trim() || mergedTts.voice === 'browser-default') {
      mergedTts.voice = DEFAULT_OPENAI_TTS_VOICE;
    }
  }

  return {
    llm: {
      ...base.llm,
      ...storedLlm,
      apiKey: hasStoredKey ? (storedLlm.apiKey ?? '') : base.llm.apiKey,
    },
    tts: mergedTts,
    asr: { ...base.asr, ...(stored?.asr ?? {}) },
  };
}

export function updateConfig(patch: ConfigPatch): AppConfig {
  const stored = readStoredConfig() ?? {};
  const next: StoredConfig = { ...stored };

  if (patch.llm) {
    const { apiKey, ...rest } = patch.llm;
    next.llm = { ...(stored.llm ?? {}), ...rest };
    // An undefined apiKey must not erase an existing saved key.
    if (apiKey !== undefined) next.llm.apiKey = apiKey;
  }
  if (patch.tts) {
    const { apiKey, voiceProfiles, ...rest } = patch.tts;
    next.tts = { ...(stored.tts ?? {}), ...rest };
    // An undefined apiKey must not erase an existing saved TTS key.
    if (apiKey !== undefined) next.tts.apiKey = apiKey;
    if (voiceProfiles !== undefined) next.tts.voiceProfiles = normalizeVoiceProfiles(voiceProfiles);
  }
  if (patch.asr) next.asr = { ...(stored.asr ?? {}), ...patch.asr };

  writeStoredConfig(next);
  return getConfig();
}

export function maskApiKey(key: string): string {
  if (!key) return '';
  if (key.length <= 8) return '••••••••';
  return `${key.slice(0, 3)}••••${key.slice(-4)}`;
}

export function toPublicConfig(config: AppConfig): PublicAppConfig {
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

function readYamlDir<T>(dir: string, parse: (value: unknown, file: string) => T): T[] {
  if (!fs.existsSync(dir)) return [];
  const files = fs
    .readdirSync(dir)
    .filter((name) => /\.ya?ml$/i.test(name))
    .sort();

  return files.map((file) => {
    const fullPath = path.join(dir, file);
    const raw = YAML.parse(fs.readFileSync(fullPath, 'utf8'));
    return parse(raw, file);
  });
}

export function listRubrics(): Rubric[] {
  return readYamlDir(PATHS.rubrics, (raw, file) => {
    const result = rubricSchema.safeParse(raw);
    if (!result.success) {
      throw new Error(`Invalid rubric ${file}: ${result.error.message}`);
    }
    return result.data as Rubric;
  });
}

export function listScenarios(): Scenario[] {
  return readYamlDir(PATHS.scenarios, (raw, file) => {
    const result = scenarioSchema.safeParse(raw);
    if (!result.success) {
      throw new Error(`Invalid scenario ${file}: ${result.error.message}`);
    }
    return result.data as Scenario;
  });
}

export function findRubric(id: string): Rubric | undefined {
  return listRubrics().find((rubric) => rubric.id === id);
}

export function findScenario(id: string): Scenario | undefined {
  return listScenarios().find((scenario) => scenario.id === id);
}

export function getServerSettings(): { port: number; host: string } {
  return {
    port: Number(process.env.PORT || 8787),
    host: process.env.HOST || '127.0.0.1',
  };
}
