// Polite fetching: a per-host concurrency limit, retries on transient errors, 404 -> null.

const PER_HOST = 12; // squiglink is served over HTTP/2 by Cloudflare; requests are small static files
const active = new Map<string, number>();
const queues = new Map<string, (() => void)[]>();

async function acquire(host: string) {
  const n = active.get(host) ?? 0;
  if (n < PER_HOST) { active.set(host, n + 1); return; }
  await new Promise<void>((res) => { const q = queues.get(host) ?? []; q.push(res); queues.set(host, q); });
}
function release(host: string) {
  const q = queues.get(host);
  const next = q?.shift();
  if (next) next(); // hand the slot over directly
  else active.set(host, (active.get(host) ?? 1) - 1);
}

export class AbortError extends Error { constructor() { super("aborted"); } }

/** Fetch text. Returns null for 404/410; throws after retries on other failures. */
export async function fetchText(url: string, signal?: AbortSignal, tries = 3): Promise<string | null> {
  const host = new URL(url).host;
  await acquire(host);
  try {
    for (let attempt = 1; ; attempt++) {
      if (signal?.aborted) throw new AbortError();
      try {
        const res = await fetch(url, { signal, cache: "no-cache" });
        if (res.status === 404 || res.status === 410) return null;
        if (res.ok) return await res.text();
        if (res.status < 500 && res.status !== 429) return null;
        throw new Error(`HTTP ${res.status}`);
      } catch (e) {
        if (signal?.aborted || (e as Error).name === "AbortError") throw new AbortError();
        if (attempt >= tries) throw e;
        await new Promise((r) => setTimeout(r, 400 * attempt * attempt));
      }
    }
  } finally {
    release(host);
  }
}

export async function fetchJson<T>(url: string, signal?: AbortSignal): Promise<T | null> {
  const t = await fetchText(url, signal);
  if (t == null) return null;
  try { return JSON.parse(t) as T; } catch { return null; }
}

/** Run tasks with a global concurrency cap, preserving result order. */
export async function pool<T, R>(items: T[], limit: number, fn: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); }
  });
  await Promise.all(workers);
  return out;
}
