/**
 * Browser-local persistence for the static (GitHub Pages) build.
 * Documents, sessions, settings and audio blobs live in this browser's IndexedDB.
 */
import type { ParsedDocument, SessionRecord, SessionSummary } from '../../shared/types.js';

const DB_NAME = 'oncore-rehearsal';
const DB_VERSION = 1;

const STORES = {
  documents: 'documents',
  sessions: 'sessions',
  audio: 'audio',
  config: 'config',
} as const;

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('当前浏览器不支持 IndexedDB，无法保存演练数据'));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORES.documents)) {
        db.createObjectStore(STORES.documents, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORES.sessions)) {
        db.createObjectStore(STORES.sessions, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORES.audio)) {
        db.createObjectStore(STORES.audio);
      }
      if (!db.objectStoreNames.contains(STORES.config)) {
        db.createObjectStore(STORES.config);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('无法打开本地数据库'));
    request.onblocked = () => reject(new Error('本地数据库被其他页面占用，请关闭其他标签页后重试'));
  });
  return dbPromise;
}

async function withStore<T>(
  storeName: string,
  mode: IDBTransactionMode,
  action: (store: IDBObjectStore) => IDBRequest<T> | Promise<T>,
): Promise<T> {
  const db = await openDb();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    let result: T;
    let settled = false;
    tx.oncomplete = () => {
      if (!settled) resolve(result);
    };
    tx.onerror = () => {
      if (!settled) {
        settled = true;
        reject(tx.error ?? new Error('本地数据库事务失败'));
      }
    };
    tx.onabort = () => {
      if (!settled) {
        settled = true;
        reject(tx.error ?? new Error('本地数据库事务中止'));
      }
    };
    try {
      const store = tx.objectStore(storeName);
      const output = action(store);
      if (output instanceof Promise) {
        output.then(
          (value) => {
            result = value;
          },
          (error) => {
            settled = true;
            try {
              tx.abort();
            } catch {
              // ignore
            }
            reject(error);
          },
        );
      } else {
        output.onsuccess = () => {
          result = output.result;
        };
      }
    } catch (error) {
      settled = true;
      reject(error);
    }
  });
}

export function newId(prefix: string): string {
  const uuid =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : Array.from({ length: 16 }, () => Math.floor(Math.random() * 16).toString(16)).join('');
  return `${prefix}_${uuid.slice(0, 8)}`;
}

export function extensionForMime(mime: string): string {
  const normalized = mime.toLowerCase().split(';')[0].trim();
  if (normalized === 'audio/ogg') return '.ogg';
  if (normalized === 'audio/mp4') return '.m4a';
  if (normalized === 'audio/mpeg') return '.mp3';
  if (normalized === 'audio/wav' || normalized === 'audio/x-wav') return '.wav';
  return '.webm';
}

export const staticDb = {
  async saveDocument(doc: ParsedDocument): Promise<void> {
    await withStore(STORES.documents, 'readwrite', (store) => store.put(doc));
  },

  async getDocument(id: string): Promise<ParsedDocument | null> {
    const value = await withStore<ParsedDocument | undefined>(STORES.documents, 'readonly', (store) =>
      store.get(id),
    );
    return value ?? null;
  },

  async saveSession(session: SessionRecord): Promise<void> {
    session.updatedAt = new Date().toISOString();
    // Structured clone of plain session data; audio lives in the separate audio store.
    await withStore(STORES.sessions, 'readwrite', (store) => store.put(session));
  },

  async getSession(id: string): Promise<SessionRecord | null> {
    const value = await withStore<SessionRecord | undefined>(STORES.sessions, 'readonly', (store) =>
      store.get(id),
    );
    return value ?? null;
  },

  async deleteSession(id: string): Promise<boolean> {
    const existing = await this.getSession(id);
    if (!existing) return false;
    await withStore(STORES.sessions, 'readwrite', (store) => store.delete(id));
    await this.deleteSessionAudio(id);
    return true;
  },

  async listSessions(): Promise<SessionSummary[]> {
    const all = await withStore<SessionRecord[]>(STORES.sessions, 'readonly', (store) => store.getAll());
    return all
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map((session) => ({
        id: session.id,
        title: session.title,
        scenarioName: session.scenarioName,
        documentName: session.documentName,
        status: session.status,
        createdAt: session.createdAt,
        updatedAt: session.updatedAt,
        turnCount: session.turns.length,
        overallScore: session.report?.overallScore,
      }));
  },

  async listAllSessions(): Promise<SessionRecord[]> {
    return withStore<SessionRecord[]>(STORES.sessions, 'readonly', (store) => store.getAll());
  },

  async listFinishedSessionsForTrends(params: {
    documentId: string;
    scenarioId: string;
    excludeSessionId?: string;
    limit?: number;
  }): Promise<SessionRecord[]> {
    const limit = Math.max(1, Math.min(10, params.limit ?? 5));
    const all = await this.listAllSessions();
    return all
      .filter(
        (session) =>
          session.status === 'finished' &&
          Boolean(session.report) &&
          session.id !== params.excludeSessionId &&
          session.documentId === params.documentId &&
          session.scenarioId === params.scenarioId,
      )
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, limit);
  },

  async putAudio(sessionId: string, fileName: string, blob: Blob): Promise<void> {
    await withStore(STORES.audio, 'readwrite', (store) => store.put(blob, `${sessionId}/${fileName}`));
  },

  async getAudio(sessionId: string, fileName: string): Promise<Blob | null> {
    const value = await withStore<Blob | undefined>(STORES.audio, 'readonly', (store) =>
      store.get(`${sessionId}/${fileName}`),
    );
    return value ?? null;
  },

  async deleteAudio(sessionId: string, fileName: string): Promise<void> {
    await withStore(STORES.audio, 'readwrite', (store) => store.delete(`${sessionId}/${fileName}`));
  },

  async deleteSessionAudio(sessionId: string): Promise<void> {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORES.audio, 'readwrite');
      const store = tx.objectStore(STORES.audio);
      const range = IDBKeyRange.bound(`${sessionId}/`, `${sessionId}/￿`);
      const keysRequest = store.getAllKeys(range);
      keysRequest.onsuccess = () => {
        for (const key of keysRequest.result) store.delete(key);
      };
      keysRequest.onerror = () => {
        try {
          tx.abort();
        } catch {
          // ignore
        }
        reject(keysRequest.error ?? new Error('读取本地录音失败'));
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('删除本地录音失败'));
      tx.onabort = () => reject(tx.error ?? new Error('删除本地录音事务中止'));
    });
  },

  async getStoredConfig<T>(): Promise<T | null> {
    const value = await withStore<T | undefined>(STORES.config, 'readonly', (store) => store.get('app'));
    return value ?? null;
  },

  async saveStoredConfig<T>(config: T): Promise<void> {
    await withStore(STORES.config, 'readwrite', (store) => store.put(config, 'app'));
  },
};
