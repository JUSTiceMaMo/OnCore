import fs from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { logger } from 'hono/logger';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { ensureDataDirs, getConfig, getServerSettings, ROOT_DIR } from './config.js';
import { HttpError } from './errors.js';
import { documentRoutes } from './routes/documents.js';
import { sessionRoutes } from './routes/sessions.js';
import { systemRoutes } from './routes/system.js';

ensureDataDirs();

const app = new Hono();

app.use(logger());
app.use(
  '/api/*',
  cors({
    origin: (origin) => {
      if (!origin) return undefined;
      return /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin) ? origin : undefined;
    },
  }),
);

app.route('/api', systemRoutes);
app.route('/api', documentRoutes);
app.route('/api', sessionRoutes);

const DIST_DIR = path.join(ROOT_DIR, 'dist');
const hasDist = fs.existsSync(DIST_DIR);

if (!hasDist) {
  app.get('/', (c) =>
    c.json({
      name: 'rehearsal-workbench',
      message: 'API server is running. Open the Vite dev server (default http://localhost:5173) or build the web app.',
    }),
  );
}

if (hasDist) {
  const relativeRoot = path.relative(process.cwd(), DIST_DIR) || '.';
  app.use('*', serveStatic({ root: relativeRoot }));
  app.get('*', (c) => {
    if (c.req.path.startsWith('/api')) return c.json({ error: '接口不存在' }, 404);
    const html = fs.readFileSync(path.join(DIST_DIR, 'index.html'), 'utf8');
    return c.html(html);
  });
}

app.notFound((c) => c.json({ error: '接口不存在' }, 404));

app.onError((error, c) => {
  if (error instanceof HttpError) {
    return c.json({ error: error.message, details: error.details }, error.status as 400);
  }
  console.error('[server] Unhandled error:', error);
  const message = error instanceof Error ? error.message : String(error);
  return c.json({ error: `服务器内部错误：${message}` }, 500);
});

const { port, host } = getServerSettings();
const config = getConfig();
const liveLlm = config.llm.provider === 'openai-compatible' && Boolean(config.llm.apiKey.trim());

serve({ fetch: app.fetch, port, hostname: host }, (info) => {
  console.log(`[server] Rehearsal Workbench API listening on http://${host}:${info.port}`);
  console.log(
    `[server] LLM: ${liveLlm ? `${config.llm.provider} / ${config.llm.model}` : 'mock (无 Key 或 Mock 模式)'}`,
  );
  console.log(`[server] TTS: ${config.tts.provider} / ${config.tts.voice}`);
  console.log(`[server] ASR: ${config.asr.provider} (browser Web Speech API + 手动兜底)`);
});
