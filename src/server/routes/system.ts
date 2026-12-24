import fs from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import {
  findRubric,
  getConfig,
  listRubrics,
  listScenarios,
  PATHS,
  toPublicConfig,
  updateConfig,
  type ConfigPatch,
} from '../config.js';
import { HttpError } from '../errors.js';
import { createTtsProvider, testTts } from '../providers/tts.js';
import { testLlmConnection } from '../providers/llm.js';

export const systemRoutes = new Hono();

systemRoutes.get('/health', (c) => {
  const config = getConfig();
  const liveLlm = config.llm.provider === 'openai-compatible' && Boolean(config.llm.apiKey.trim());
  return c.json({
    ok: true,
    name: 'rehearsal-workbench',
    version: '0.1.0',
    time: new Date().toISOString(),
    runtime: {
      llmProvider: liveLlm ? 'openai-compatible' : 'mock',
      llmConfiguredProvider: config.llm.provider,
      llmModel: liveLlm ? config.llm.model : 'mock',
      ttsProvider: config.tts.provider,
      ttsVoice: config.tts.voice,
      asrProvider: config.asr.provider,
    },
  });
});

systemRoutes.get('/config', (c) => {
  return c.json(toPublicConfig(getConfig()));
});

systemRoutes.put('/config', async (c) => {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    throw new HttpError(400, '请求体必须是 JSON');
  }
  if (!body || typeof body !== 'object') throw new HttpError(400, '配置格式不正确');
  const input = body as Record<string, unknown>;
  const patch: ConfigPatch = {};

  if (input.llm && typeof input.llm === 'object') {
    const llm = input.llm as Record<string, unknown>;
    const llmPatch: NonNullable<ConfigPatch['llm']> = {};
    if (llm.provider === 'mock' || llm.provider === 'openai-compatible') {
      llmPatch.provider = llm.provider;
    }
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
    const ttsPatch: NonNullable<ConfigPatch['tts']> = {};
    if (tts.provider === 'edge-tts' || tts.provider === 'browser') ttsPatch.provider = tts.provider;
    if (typeof tts.voice === 'string' && tts.voice.trim()) ttsPatch.voice = tts.voice.trim();
    if (typeof tts.edgeTtsBin === 'string') ttsPatch.edgeTtsBin = tts.edgeTtsBin.trim() || 'edge-tts';
    patch.tts = ttsPatch;
  }

  if (input.asr && typeof input.asr === 'object') {
    const asr = input.asr as Record<string, unknown>;
    const asrPatch: NonNullable<ConfigPatch['asr']> = {};
    if (typeof asr.language === 'string' && asr.language.trim()) asrPatch.language = asr.language.trim();
    patch.asr = asrPatch;
  }

  const config = updateConfig(patch);
  return c.json(toPublicConfig(config));
});

systemRoutes.post('/config/test-llm', async (c) => {
  const result = await testLlmConnection(getConfig());
  return c.json(result);
});

systemRoutes.post('/config/test-tts', async (c) => {
  const result = await testTts(getConfig());
  return c.json(result);
});

systemRoutes.get('/catalog', (c) => {
  return c.json({
    scenarios: listScenarios(),
    rubrics: listRubrics(),
  });
});

systemRoutes.get('/rubrics/:id', (c) => {
  const rubric = findRubric(c.req.param('id'));
  if (!rubric) throw new HttpError(404, '找不到该评价体系');
  return c.json(rubric);
});

systemRoutes.post('/tts', async (c) => {
  let body: { text?: unknown };
  try {
    body = (await c.req.json()) as { text?: unknown };
  } catch {
    throw new HttpError(400, '请求体必须是 JSON');
  }
  const text = typeof body.text === 'string' ? body.text.trim() : '';
  if (!text) throw new HttpError(400, '缺少要朗读的文本');
  if (text.length > 2000) throw new HttpError(413, '朗读文本过长');

  const provider = createTtsProvider(getConfig());
  if (!provider) {
    return c.json({ error: '当前设置为浏览器朗读模式', fallback: 'browser' }, 503);
  }
  try {
    const result = await provider.synthesize(text);
    return c.json({
      url: `/api/tts/${result.fileName}`,
      voice: result.voice,
      cached: result.cached,
      mime: result.mime,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn('[tts] synthesis failed:', message);
    return c.json({ error: message, fallback: 'browser' }, 502);
  }
});

systemRoutes.get('/tts/:file', (c) => {
  const file = c.req.param('file');
  if (!/^[a-f0-9]{16,64}\.mp3$/.test(file)) throw new HttpError(400, '无效的音频文件名');
  const filePath = path.join(PATHS.tts, file);
  if (!fs.existsSync(filePath)) throw new HttpError(404, '音频不存在或已过期');
  const data = fs.readFileSync(filePath);
  return new Response(new Uint8Array(data), {
    status: 200,
    headers: {
      'content-type': 'audio/mpeg',
      'content-length': String(data.byteLength),
      'cache-control': 'public, max-age=86400',
    },
  });
});
