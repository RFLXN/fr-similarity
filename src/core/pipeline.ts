// Target -> per-DB download -> ranking.

import { DbInfo, PhoneEntry, comparableFiles, displayName, sameModel } from "./catalog";
import { Progress, loadCurves } from "./data";
import { ErrorCode } from "./errors";
import { Candidate, Range, Rankings, rank, rankAsync } from "./fr";

export interface TargetInDb { db: DbInfo; entry: PhoneEntry; refFile: string }

export interface Settings { range: Range; weightDb: number; topN: number }
export const DEFAULT_SETTINGS: Settings = { range: { lo: 20, hi: 10000 }, weightDb: 0.5, topN: 10 };

export interface DbResult {
  target: TargetInDb;
  rankings?: Rankings;
  error?: ErrorCode;
  missing: number;  // files without usable data
  curves?: Map<string, Float32Array>; // kept in memory so settings changes re-rank without the network
}

/** Candidate list for one DB: every other model, with its comparable files. */
export function candidatesFor(entries: PhoneEntry[], target: PhoneEntry): { name: string; files: string[] }[] {
  return entries
    .filter((e) => e !== target && !sameModel(e, target))
    .map((e) => ({ name: displayName(e), files: comparableFiles(e.files) }))
    .filter((c) => c.files.length);
}

/** Files that analysis of this DB needs: the reference plus every candidate's comparable files. */
export const filesFor = (t: TargetInDb, dbEntries: PhoneEntry[]) =>
  [t.refFile, ...new Set(candidatesFor(dbEntries, t.entry).flatMap((c) => c.files))];

/** Phase 1: make sure all curves for this DB are downloaded (or cached). */
export async function downloadDb(t: TargetInDb, dbEntries: PhoneEntry[], onProgress: (p: Progress) => void, signal?: AbortSignal): Promise<DbResult> {
  const files = filesFor(t, dbEntries);
  const curves = await loadCurves(t.db, files, t.refFile, onProgress, signal);
  const missing = files.filter((f) => !curves.has(f)).length;
  if (!curves.has(t.refFile)) return { target: t, missing, error: "refMissing" };
  return { target: t, missing, curves };
}

function candidatesWithCurves(res: DbResult, dbEntries: PhoneEntry[]): Candidate[] {
  const curves = res.curves!;
  return candidatesFor(dbEntries, res.target.entry).map((c) => ({
    name: c.name,
    variants: c.files.filter((f) => curves.has(f)).map((f) => ({ file: f, curve: curves.get(f)! })),
  }));
}

/** Phase 2: compare every candidate with the reference, reporting progress. */
export async function analyzeDownloaded(res: DbResult, dbEntries: PhoneEntry[], settings: Settings, onProgress: (done: number, total: number) => void): Promise<DbResult> {
  const ref = res.curves?.get(res.target.refFile);
  if (!ref) return res;
  const rankings = await rankAsync(ref, candidatesWithCurves(res, dbEntries), settings.range, settings.weightDb, onProgress);
  return { ...res, rankings };
}

/** Rank already downloaded curves with new settings. No network, synchronous. */
export function rerank(prev: DbResult, dbEntries: PhoneEntry[], settings: Settings): DbResult {
  const ref = prev.curves?.get(prev.target.refFile);
  if (!ref) return prev;
  return { ...prev, rankings: rank(ref, candidatesWithCurves(prev, dbEntries), settings.range, settings.weightDb) };
}
