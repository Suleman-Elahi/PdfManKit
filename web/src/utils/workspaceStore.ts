import type { UploadedFile } from '../types';

const DB_NAME = 'pdfmankit-workspace';
const DB_VERSION = 1;
const STORE_NAME = 'files';
const ACTIVE_KEY = 'active-pdf';

interface StoredPdfRecord {
  id: string;
  name: string;
  buffer: ArrayBuffer;
  size: number;
  pageCount?: number;
  updatedAt: number;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open workspace DB'));
  });
}

/**
 * Persists the currently active workspace PDF locally in IndexedDB so
 * page reloads and tool switches keep the document without any server upload.
 */
export async function saveWorkspacePdf(file: UploadedFile): Promise<void> {
  try {
    const db = await openDb();
    const copy = new Uint8Array(file.bytes.byteLength);
    copy.set(file.bytes);
    const record: StoredPdfRecord = {
      id: file.id,
      name: file.name,
      buffer: copy.buffer,
      size: file.size,
      pageCount: file.pageCount,
      updatedAt: Date.now(),
    };
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(record, ACTIVE_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Failed to save PDF'));
    });
    db.close();
  } catch {
    // Ignore storage quota or private-browsing IndexedDB restrictions
  }
}

export async function loadWorkspacePdf(): Promise<UploadedFile | null> {
  try {
    const db = await openDb();
    const record = await new Promise<StoredPdfRecord | undefined>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(ACTIVE_KEY);
      req.onsuccess = () => resolve(req.result as StoredPdfRecord | undefined);
      req.onerror = () => reject(req.error ?? new Error('Failed to load PDF'));
    });
    db.close();
    if (!record || !(record.buffer instanceof ArrayBuffer) || record.buffer.byteLength === 0) {
      return null;
    }
    const bytes = new Uint8Array(record.buffer);
    return {
      id: record.id,
      name: record.name,
      bytes,
      size: record.size || bytes.byteLength,
      pageCount: record.pageCount,
    };
  } catch {
    return null;
  }
}

export async function clearWorkspacePdf(): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(ACTIVE_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Failed to clear PDF'));
    });
    db.close();
  } catch {
    // Ignore cleanup errors
  }
}
