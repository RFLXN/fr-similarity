// Loading squiglink data through the cache: site list, phone books, and FR curves.

import * as cache from "./cache";
import { DbInfo, PhoneEntry, SITES_URL, dataUrl, parsePhoneBook, parseSites, phoneBookUrl } from "./catalog";
import { CurveRec } from "./codec";
import { AppError } from "./errors";
import { Curve, buildCurve } from "./fr";
import { fetchJson, fetchText, pool } from "./net";

const HOUR = 3600_000, DAY = 24 * HOUR;
export const TTL = { sites: DAY, phoneBook: DAY, curve: 30 * DAY, scheme: 30 * DAY };

export interface Progress { done: number; total: number; cached: number; failed: number; label?: string }
type OnProgress = (p: Progress) => void;

export async function loadSites(signal?: AbortSignal, force = false): Promise<DbInfo[]> {
  if (!force) {
    const hit = await cache.get<DbInfo[]>(cache.STORES.json, "sites", TTL.sites);
    if (hit) return hit;
  }
  const raw = await fetchJson<unknown[]>(SITES_URL, signal);
  if (!raw) throw new AppError("sitesUnavailable");
  const dbs = parseSites(raw as never);
  await cache.put(cache.STORES.json, "sites", dbs);
  return dbs;
}

export interface Catalog { dbs: DbInfo[]; entries: PhoneEntry[]; failed: DbInfo[] }

/** Load every DB's phone book (cached for a day). */
export async function loadCatalog(dbs: DbInfo[], onProgress: OnProgress, signal?: AbortSignal, force = false): Promise<Catalog> {
  const keys = dbs.map((d) => "pb:" + d.id);
  const cached = force ? new Map<string, PhoneEntry[]>() : await cache.getMany<PhoneEntry[]>(cache.STORES.json, keys, TTL.phoneBook);
  const p: Progress = { done: 0, total: dbs.length, cached: 0, failed: 0, label: "phone book" };
  const failed: DbInfo[] = [];
  const fresh: { key: string; value: PhoneEntry[] }[] = [];
  const lists = await pool(dbs, 12, async (db, i) => {
    const hit = cached.get(keys[i]);
    if (hit) { p.cached++; p.done++; onProgress({ ...p }); return hit; }
    let list: PhoneEntry[] = [];
    try {
      list = parsePhoneBook(db.id, await fetchJson(phoneBookUrl(db), signal));
    } catch (e) {
      if (signal?.aborted) throw e;
    }
    if (!list.length) { failed.push(db); p.failed++; }
    else fresh.push({ key: keys[i], value: list });
    p.done++;
    onProgress({ ...p });
    return list;
  });
  await cache.putMany(cache.STORES.json, fresh);
  return { dbs, entries: lists.flat(), failed };
}

// ---------------------------------------------------------------- channel naming scheme

/** "plain": "<file> L.txt"/"R.txt". "numbered": "<file> L1.txt".."Ln.txt". */
export interface Scheme { kind: "plain" | "numbered"; n: number }

const channelsFor = (s: Scheme) =>
  s.kind === "plain" ? ["L", "R"] : Array.from({ length: s.n }, (_, k) => [`L${k + 1}`, `R${k + 1}`]).flat();

/** Probe the reference file once per DB to learn how channel files are named. */
async function detectScheme(db: DbInfo, refFile: string, signal?: AbortSignal): Promise<Scheme> {
  const key = "scheme:" + db.id;
  const known = await cache.get<Scheme>(cache.STORES.json, key, TTL.scheme);
  if (known) return known;
  const exists = async (ch: string) => (await fetchText(dataUrl(db, refFile, ch), signal)) != null;
  let scheme: Scheme = { kind: "plain", n: 1 };
  if (!(await exists("L"))) {
    let n = 0;
    while (n < 8 && (await exists(`L${n + 1}`))) n++;
    if (n) scheme = { kind: "numbered", n };
  }
  await cache.put(cache.STORES.json, key, scheme);
  return scheme;
}

async function fetchCurve(db: DbInfo, file: string, scheme: Scheme, signal?: AbortSignal): Promise<Curve | null> {
  const tryChannels = async (chs: string[]) =>
    (await Promise.all(chs.map((ch) => fetchText(dataUrl(db, file, ch), signal)))).filter((t): t is string => t != null);
  let texts = await tryChannels(channelsFor(scheme));
  if (!texts.length) texts = await tryChannels(scheme.kind === "plain" ? ["L1", "R1"] : ["L", "R"]);
  return buildCurve(texts);
}

const curveKey = (db: DbInfo, file: string) => `${db.id}|${file}`;


/**
 * Make sure every file in `files` has a curve in the cache, downloading what is missing.
 * Returns the curves that exist (missing/invalid files are left out).
 */
export async function loadCurves(db: DbInfo, files: string[], refFile: string, onProgress: OnProgress, signal?: AbortSignal): Promise<Map<string, Curve>> {
  const keys = files.map((f) => curveKey(db, f));
  const hits = await cache.getMany<CurveRec>(cache.STORES.curves, keys, TTL.curve);
  const out = new Map<string, Curve>();
  const p: Progress = { done: 0, total: files.length, cached: 0, failed: 0 };
  const todo: string[] = [];
  files.forEach((f, i) => {
    const h = hits.get(keys[i]);
    if (h) {
      p.cached++; p.done++;
      if (h.c) out.set(f, h.c);
      else p.failed++;
    } else todo.push(f);
  });
  onProgress({ ...p });
  if (!todo.length) return out;

  const scheme = await detectScheme(db, refFile, signal);
  let batch: { key: string; value: CurveRec }[] = [];
  const flush = async () => { const b = batch; batch = []; await cache.putMany(cache.STORES.curves, b); };
  await pool(todo, 12, async (f) => {
    let c: Curve | null = null;
    let ok = true;
    try {
      c = await fetchCurve(db, f, scheme, signal);
    } catch (e) {
      if (signal?.aborted) throw e;
      ok = false; // network trouble: do not cache, try again next time
    }
    if (c) out.set(f, c);
    else p.failed++;
    if (ok) batch.push({ key: curveKey(db, f), value: { c } });
    if (batch.length >= 25) await flush();
    p.done++;
    onProgress({ ...p });
  });
  await flush();
  return out;
}
