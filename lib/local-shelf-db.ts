// IndexedDB storage for the local recipe shelf. Browser only.

import type { LocalShelfEntry } from '../app/types';

// These locate data already saved in people's browsers. Changing any of them without a
// migration in onupgradeneeded makes existing shelves look empty after an update.
// test/local-shelf-format.test.ts pins them; update that test only together with a migration.
export const SHELF_DB_NAME = 'mealstorm-grimoire';
export const SHELF_DB_VERSION = 1;
export const SHELF_STORE = 'shelf';
export const SHELF_KEY_PATH = 'slug';

const DB_NAME = SHELF_DB_NAME;
const DB_VERSION = SHELF_DB_VERSION;
const STORE = SHELF_STORE;

let dbPromise: Promise<IDBDatabase> | null = null;

export function isShelfSupported(): boolean {
  return typeof indexedDB !== 'undefined';
}

function openDb(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE)) {
          db.createObjectStore(STORE, { keyPath: SHELF_KEY_PATH });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error('The recipe shelf is open in an older tab. Close other Grimoire tabs and reload.'));
    }).catch((error) => {
      dbPromise = null;
      throw error;
    });
  }
  return dbPromise;
}

async function withStore<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  const db = await openDb();
  return new Promise<T | undefined>((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const request = run(tx.objectStore(STORE));
    tx.oncomplete = () => resolve(request ? request.result : undefined);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('Shelf write was cancelled'));
  });
}

export async function getShelfEntries(): Promise<LocalShelfEntry[]> {
  return (await withStore<LocalShelfEntry[]>('readonly', (store) => store.getAll())) ?? [];
}

export async function putShelfEntries(entries: LocalShelfEntry[]): Promise<void> {
  await withStore('readwrite', (store) => {
    entries.forEach((entry) => store.put(entry));
  });
}

export async function deleteShelfEntry(slug: string): Promise<void> {
  await withStore('readwrite', (store) => store.delete(slug));
}

export type PersistState = 'persistent' | 'best-effort' | 'unsupported';

/** Asks the browser not to clear the shelf under storage pressure. Safe to call repeatedly. */
export async function requestPersistentStorage(): Promise<PersistState> {
  const storage = typeof navigator !== 'undefined' ? navigator.storage : undefined;
  if (!storage?.persist || !storage.persisted) return 'unsupported';
  try {
    if (await storage.persisted()) return 'persistent';
    return (await storage.persist()) ? 'persistent' : 'best-effort';
  } catch {
    return 'best-effort';
  }
}

export async function getPersistState(): Promise<PersistState> {
  const storage = typeof navigator !== 'undefined' ? navigator.storage : undefined;
  if (!storage?.persisted) return 'unsupported';
  try {
    return (await storage.persisted()) ? 'persistent' : 'best-effort';
  } catch {
    return 'best-effort';
  }
}
