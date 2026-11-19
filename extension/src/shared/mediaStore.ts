// Holds captured media (snapshots, recordings, dropped files) between capture and upload.
// IndexedDB is shared by every extension-origin context, so the panel, the offscreen document
// and the service worker all see the same store. Chrome's messaging can't carry large blobs.
export type StoredMedia = { id: string; blob: Blob; mime: string; fileName: string; created: number };

const DB_NAME = 'dc-extension';
const STORE = 'media';
const DAY_MS = 86_400_000;

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(STORE, { keyPath: 'id' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** Runs one transaction and resolves with `work`'s result once the transaction has committed. */
async function withStore<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  const db = await openDb();
  try {
    return await new Promise<T | undefined>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const request = work(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(request ? request.result : undefined);
      // A failed request bubbles to the transaction; its own error is the useful one (tx.error is often null here).
      tx.onerror = event => reject((event.target as IDBRequest | null)?.error ?? tx.error ?? new Error('IndexedDB request failed'));
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
    });
  } finally {
    db.close();
  }
}

export async function putMedia(m: Omit<StoredMedia, 'created'>): Promise<void> {
  const record: StoredMedia = { ...m, created: Date.now() };
  await withStore('readwrite', store => store.put(record));
}

export function getMedia(id: string): Promise<StoredMedia | undefined> {
  return withStore<StoredMedia | undefined>('readonly', store => store.get(id) as IDBRequest<StoredMedia | undefined>);
}

export async function deleteMedia(id: string): Promise<void> {
  await withStore('readwrite', store => store.delete(id));
}

/** Removes entries older than `olderThanMs` and returns how many went. Leftovers come from saves that never finished. */
export async function sweepMedia(olderThanMs = DAY_MS, now = Date.now()): Promise<number> {
  const cutoff = now - olderThanMs;
  let removed = 0;
  await withStore('readwrite', store => {
    const cursorRequest = store.openCursor();
    cursorRequest.onsuccess = () => {
      const cursor = cursorRequest.result;
      if (!cursor) return;
      if ((cursor.value as StoredMedia).created < cutoff) {
        cursor.delete();
        removed++;
      }
      cursor.continue();
    };
  });
  return removed;
}
