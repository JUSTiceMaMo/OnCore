import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import type { AppConfig } from '../../shared/types.js';
import { ensureDataDirs, PATHS } from '../config.js';
import { HttpError } from '../errors.js';
import type { TtsProvider, TtsResult } from './types.js';

function runProcess(bin: string, args: string[], timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    let settled = false;

    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve();
    };

    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish(new Error(`edge-tts 超时（${Math.round(timeoutMs / 1000)}s）`));
    }, timeoutMs);

    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
      if (stderr.length > 2000) stderr = stderr.slice(-2000);
    });
    child.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') {
        finish(
          new Error(
            `找不到 edge-tts 可执行文件“${bin}”。请安装 edge-tts（pip install edge-tts），或在设置中填写正确路径。`,
          ),
        );
      } else {
        finish(error);
      }
    });
    child.on('close', (code) => {
      if (code === 0) finish();
      else finish(new Error(`edge-tts 退出码 ${code}：${stderr.trim().slice(-300) || '无错误输出'}`));
    });
  });
}

function stripForSpeech(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[#*_`>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export class EdgeTtsProvider implements TtsProvider {
  readonly id = 'edge-tts';
  readonly voice: string;
  private readonly bin: string;

  constructor(voice: string, bin: string) {
    this.voice = voice;
    this.bin = bin;
  }

  async synthesize(text: string): Promise<TtsResult> {
    const clean = stripForSpeech(text);
    if (!clean) throw new HttpError(400, '用于语音合成的文本为空');
    ensureDataDirs();

    const hash = crypto.createHash('sha256').update(`${this.voice}:${clean}`).digest('hex').slice(0, 24);
    const fileName = `${hash}.mp3`;
    const filePath = path.join(PATHS.tts, fileName);

    if (fs.existsSync(filePath) && fs.statSync(filePath).size > 100) {
      return { fileName, filePath, mime: 'audio/mpeg', voice: this.voice, cached: true };
    }

    const tmp = path.join(PATHS.tts, `${hash}.${process.pid}.part.mp3`);
    try {
      await runProcess(this.bin, ['--voice', this.voice, '--text', clean, '--write-media', tmp], 45_000);
      if (!fs.existsSync(tmp) || fs.statSync(tmp).size <= 100) {
        throw new Error('edge-tts 未生成有效的音频文件');
      }
      fs.renameSync(tmp, filePath);
    } catch (error) {
      try {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
      } catch {
        // ignore cleanup failure
      }
      throw error;
    }

    return { fileName, filePath, mime: 'audio/mpeg', voice: this.voice, cached: false };
  }
}

export function createTtsProvider(config: AppConfig): TtsProvider | null {
  if (config.tts.provider === 'browser') return null;
  return new EdgeTtsProvider(config.tts.voice, config.tts.edgeTtsBin);
}

export interface TtsTestResult {
  ok: boolean;
  provider: string;
  voice?: string;
  latencyMs?: number;
  cached?: boolean;
  message?: string;
  error?: string;
}

export async function testTts(config: AppConfig): Promise<TtsTestResult> {
  const provider = createTtsProvider(config);
  if (!provider) {
    return {
      ok: true,
      provider: 'browser',
      voice: '浏览器 speechSynthesis',
      message: '当前为浏览器朗读模式：语音由客户端合成，不经过服务端。',
    };
  }
  const startedAt = Date.now();
  try {
    const result = await provider.synthesize('这是一段语音测试。如果你能听到这句话，说明语音播报工作正常。');
    return {
      ok: true,
      provider: provider.id,
      voice: provider.voice,
      latencyMs: Date.now() - startedAt,
      cached: result.cached,
    };
  } catch (error) {
    return {
      ok: false,
      provider: provider.id,
      voice: provider.voice,
      latencyMs: Date.now() - startedAt,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
