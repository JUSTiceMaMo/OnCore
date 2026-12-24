import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type { ParsedDocument, SessionRecord, SessionSummary } from '../shared/types.js';
import { ensureDataDirs, PATHS } from './config.js';

let db: DatabaseSync | null = null;

function getDb(): DatabaseSync {
  if (db) return db;
  ensureDataDirs();
  db = new DatabaseSync(PATHS.dbFile);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS documents (
      id TEXT PRIMARY KEY,
      filename TEXT NOT NULL,
      created_at TEXT NOT NULL,
      data TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      status TEXT NOT NULL,
      data TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_sessions_updated ON sessions(updated_at DESC);
  `);
  return db;
}

export function newId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().slice(0, 8)}`;
}

export function saveDocument(doc: ParsedDocument): void {
  getDb()
    .prepare(
      `INSERT INTO documents (id, filename, created_at, data)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET filename = excluded.filename, data = excluded.data`,
    )
    .run(doc.id, doc.filename, doc.createdAt, JSON.stringify(doc));
}

export function getDocument(id: string): ParsedDocument | null {
  const row = getDb().prepare('SELECT data FROM documents WHERE id = ?').get(id) as
    | { data: string }
    | undefined;
  if (!row) return null;
  return JSON.parse(row.data) as ParsedDocument;
}

export function saveUploadOriginal(docId: string, filename: string, bytes: Uint8Array): string {
  ensureDataDirs();
  const ext = path.extname(filename).toLowerCase().slice(0, 10) || '.bin';
  const target = path.join(PATHS.uploads, `${docId}${ext}`);
  fs.writeFileSync(target, bytes);
  return target;
}

export function sessionDir(sessionId: string): string {
  const dir = path.join(PATHS.sessions, sessionId);
  fs.mkdirSync(path.join(dir, 'audio'), { recursive: true });
  return dir;
}

export function saveSession(session: SessionRecord): void {
  const now = new Date().toISOString();
  session.updatedAt = now;
  getDb()
    .prepare(
      `INSERT INTO sessions (id, created_at, updated_at, status, data)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         updated_at = excluded.updated_at,
         status = excluded.status,
         data = excluded.data`,
    )
    .run(session.id, session.createdAt, session.updatedAt, session.status, JSON.stringify(session));

  // Mirror the session as a portable JSON artifact alongside its audio files.
  const dir = sessionDir(session.id);
  const tmp = path.join(dir, `session.json.${process.pid}.tmp`);
  fs.writeFileSync(tmp, `${JSON.stringify(session, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, path.join(dir, 'session.json'));
}

export function getSession(id: string): SessionRecord | null {
  const row = getDb().prepare('SELECT data FROM sessions WHERE id = ?').get(id) as
    | { data: string }
    | undefined;
  if (!row) return null;
  return JSON.parse(row.data) as SessionRecord;
}

/**
 * Delete a session row and its local folder (session.json + audio).
 * IDs are validated against the generated shape before touching the filesystem.
 */
export function deleteSession(id: string): boolean {
  const row = getDb().prepare('SELECT id FROM sessions WHERE id = ?').get(id) as
    | { id: string }
    | undefined;
  if (!row) return false;
  getDb().prepare('DELETE FROM sessions WHERE id = ?').run(id);
  if (/^sess_[a-zA-Z0-9-]+$/.test(id)) {
    const dir = path.join(PATHS.sessions, id);
    if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
  }
  return true;
}

export function listSessions(): SessionSummary[] {
  const rows = getDb().prepare('SELECT data FROM sessions ORDER BY updated_at DESC').all() as {
    data: string;
  }[];
  return rows.map((row) => {
    const session = JSON.parse(row.data) as SessionRecord;
    return {
      id: session.id,
      title: session.title,
      scenarioName: session.scenarioName,
      documentName: session.documentName,
      status: session.status,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
      turnCount: session.turns.length,
      overallScore: session.report?.overallScore,
    };
  });
}

/**
 * Most recent finished sessions using the same document and scenario, used to
 * build the report's trend snapshot. Newest first, excluding the current session.
 */
export function listFinishedSessionsForTrends(params: {
  documentId: string;
  scenarioId: string;
  excludeSessionId?: string;
  limit?: number;
}): SessionRecord[] {
  const limit = Math.max(1, Math.min(10, params.limit ?? 5));
  const rows = getDb()
    .prepare("SELECT data FROM sessions WHERE status = 'finished' ORDER BY updated_at DESC")
    .all() as { data: string }[];
  const results: SessionRecord[] = [];
  for (const row of rows) {
    let session: SessionRecord;
    try {
      session = JSON.parse(row.data) as SessionRecord;
    } catch {
      continue;
    }
    if (!session.report) continue;
    if (session.id === params.excludeSessionId) continue;
    if (session.documentId !== params.documentId || session.scenarioId !== params.scenarioId) continue;
    results.push(session);
    if (results.length >= limit) break;
  }
  return results;
}

const MIME_EXT: Record<string, string> = {
  'audio/webm': '.webm',
  'audio/webm;codecs=opus': '.webm',
  'audio/ogg': '.ogg',
  'audio/mp4': '.m4a',
  'audio/mpeg': '.mp3',
  'audio/wav': '.wav',
  'audio/x-wav': '.wav',
};

const EXT_MIME: Record<string, string> = {
  '.webm': 'audio/webm',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
};

export function extensionForMime(mime: string): string {
  const normalized = mime.toLowerCase().split(';')[0].trim();
  return MIME_EXT[mime.toLowerCase()] || MIME_EXT[normalized] || '.webm';
}

export function mimeForFile(fileName: string): string {
  const lower = fileName.toLowerCase();
  // Audio recordings are always webm/opus in Chrome; fall back safely.
  const ext = path.extname(lower);
  return EXT_MIME[ext] || 'audio/webm';
}

export function saveTurnAudio(
  sessionId: string,
  turnId: string,
  bytes: Uint8Array,
  mime: string,
): { fileName: string; mime: string } {
  const dir = sessionDir(sessionId);
  const ext = extensionForMime(mime);
  const fileName = `${turnId}${ext}`;
  fs.writeFileSync(path.join(dir, 'audio', fileName), bytes);
  return { fileName, mime: mime || mimeForFile(fileName) };
}

export function getTurnAudioPath(sessionId: string, fileName: string): string | null {
  if (!/^[a-zA-Z0-9_.-]+$/.test(fileName)) return null;
  const target = path.join(PATHS.sessions, sessionId, 'audio', fileName);
  if (!fs.existsSync(target)) return null;
  return target;
}

export function deleteTurnAudio(sessionId: string, fileName: string): void {
  const target = getTurnAudioPath(sessionId, fileName);
  if (!target) return;
  try {
    fs.unlinkSync(target);
  } catch (error) {
    console.warn('[storage] Failed to remove turn audio:', error);
  }
}
