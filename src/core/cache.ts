// IndexedDB cache. Everything lives in the viewer's browser; nothing is sent anywhere.
// Values are stored compressed (see codec.ts) and decoded on read; uncompressed entries
// written by older versions are still read as they are and converted by compactLegacy().

import { CurveRec, Packed, isPacked, packCurveRec, packJson, unpack } from "./codec";

const DB_NAME = "squig-similar";
const VERSION = 1;
export const STORES = { json: "json", curves: "curves" } as const;
type Store = (typeof STORES)[keyof typeof STORES];

export interface Cached<T> { key: string; value: T; ts: number }

const encoders: Record<Store, (v: unknown) => Promise<Packed>> = {
  json: packJson,
  curves: (v) => packCurveRec(v as CurveRec),
};
/** Decode, treating a corrupt record as a cache miss. */
const decode = <T>(v: unknown): Promise<T | undefined> => unpack<T>(v).catch(() => undefined);

let dbPromise: Promise<IDBDatabase | null> | null = null;

function open(): Promise<IDBDatabase | null> {
  if (!dbPromise) {
    dbPromise = new Promise((resolve) => {
      try {
        const req = indexedDB.open(DB_NAME, VERSION);
        req.onupgradeneeded = () => {
          for (const s of Object.values(STORES)) if (!req.result.objectStoreNames.contains(s)) req.result.createObjectStore(s, { keyPath: "key" });
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null); // private mode etc.: run without a cache
      } catch {
        resolve(null);
      }
    });
  }
  return dbPromise;
}

export async function get<T>(store: Store, key: string, maxAgeMs: number): Promise<T | undefined> {
  return (await getMany<T>(store, [key], maxAgeMs)).get(key);
}

export async function getMany<T>(store: Store, keys: string[], maxAgeMs: number): Promise<Map<string, T>> {
  const db = await open();
  const out = new Map<string, T>();
  if (!db || !keys.length) return out;
  const raw = new Map<string, unknown>();
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(store);
      const os = tx.objectStore(store);
      const now = Date.now();
      for (const k of keys) {
        const req = os.get(k);
        req.onsuccess = () => {
          const rec = req.result as Cached<unknown> | undefined;
          if (rec && now - rec.ts <= maxAgeMs) raw.set(k, rec.value);
        };
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
  // Decoding is async (DecompressionStream), so it happens after the transaction has finished.
  await Promise.all([...raw].map(async ([k, v]) => { const d = await decode<T>(v); if (d !== undefined) out.set(k, d); }));
  return out;
}

export async function putMany<T>(store: Store, items: { key: string; value: T }[]): Promise<void> {
  const db = await open();
  if (!db || !items.length) return;
  // Encode first: an IndexedDB transaction closes as soon as it is left idle across an await.
  const packed = await Promise.all(items.map((it) => encoders[store](it.value)));
  await writeRaw(db, store, items.map((it, i) => ({ key: it.key, value: packed[i], ts: Date.now() })));
}

function writeRaw(db: IDBDatabase, store: Store, recs: Cached<unknown>[]): Promise<void> {
  return new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(store, "readwrite");
      const os = tx.objectStore(store);
      for (const r of recs) os.put(r);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

/**
 * Re-encode entries written uncompressed by older versions, in small batches, keeping their
 * timestamps so expiry is unchanged. Safe to run in the background: a record refreshed by a
 * download in the meantime is at worst overwritten with the older copy of the same data.
 * Returns how many records were converted.
 */
export async function compactLegacy(batchSize = 300): Promise<number> {
  const db = await open();
  if (!db) return 0;
  let converted = 0;
  for (const store of Object.values(STORES)) {
    let after: IDBValidKey | undefined;
    for (;;) {
      const { legacy, last } = await new Promise<{ legacy: Cached<unknown>[]; last?: IDBValidKey }>((resolve) => {
        const legacy: Cached<unknown>[] = [];
        let last: IDBValidKey | undefined;
        let seen = 0;
        try {
          const range = after === undefined ? undefined : IDBKeyRange.lowerBound(after, true);
          const req = db.transaction(store).objectStore(store).openCursor(range);
          req.onsuccess = () => {
            const cur = req.result;
            if (!cur || seen >= batchSize) return resolve({ legacy, last: cur ? last : undefined });
            seen++;
            last = cur.key;
            const rec = cur.value as Cached<unknown>;
            if (!isPacked(rec.value)) legacy.push(rec);
            cur.continue();
          };
          req.onerror = () => resolve({ legacy: [] });
        } catch {
          resolve({ legacy: [] });
        }
      });
      if (legacy.length) {
        const packed = await Promise.all(legacy.map((r) => encoders[store](r.value)));
        await writeRaw(db, store, legacy.map((r, i) => ({ key: r.key, value: packed[i], ts: r.ts })));
        converted += legacy.length;
      }
      if (last === undefined) break;
      after = last;
      await new Promise((r) => setTimeout(r, 0)); // stay out of the way of the UI
    }
  }
  return converted;
}

export const put = <T>(store: Store, key: string, value: T) => putMany(store, [{ key, value }]);

export async function count(store: Store): Promise<number> {
  const db = await open();
  if (!db) return 0;
  return new Promise((resolve) => {
    try {
      const req = db.transaction(store).objectStore(store).count();
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(0);
    } catch {
      resolve(0);
    }
  });
}

export async function clearAll(): Promise<void> {
  const db = await open();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(Object.values(STORES), "readwrite");
      for (const s of Object.values(STORES)) tx.objectStore(s).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function estimateBytes(): Promise<number | undefined> {
  try {
    return (await navigator.storage?.estimate?.())?.usage;
  } catch {
    return undefined;
  }
}
