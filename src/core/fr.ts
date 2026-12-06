// Frequency-response math: parsing, resampling, comparison and ranking.
// Pure functions only, so they can be unit-tested in Node.

/** 1/48-octave log grid from 20 Hz to 20 kHz. */
export const GRID: number[] = (() => {
  const g: number[] = [];
  for (let f = 20; f <= 20000 * 1.0001; f *= Math.pow(2, 1 / 48)) g.push(f);
  return g;
})();
const LOG_GRID = GRID.map(Math.log);

export type Curve = Float32Array; // dB values on GRID

/** Parse a REW/squiglink text export into sorted [freq, dB] pairs. */
export function parseFR(text: string): [number, number][] {
  const pts: [number, number][] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line || line[0] === "*") continue;
    const p = line.trim().split(/[\s,;]+/).map(Number);
    if (p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]) && p[0] > 0) pts.push([p[0], p[1]]);
  }
  pts.sort((a, b) => a[0] - b[0]);
  return pts;
}

/** Linear interpolation in log-frequency onto GRID (flat extrapolation at the ends). */
export function resample(pts: [number, number][]): Float64Array {
  const x = pts.map((p) => Math.log(p[0]));
  const y = pts.map((p) => p[1]);
  const out = new Float64Array(GRID.length);
  let j = 0;
  for (let i = 0; i < LOG_GRID.length; i++) {
    const v = LOG_GRID[i];
    if (v <= x[0]) out[i] = y[0];
    else if (v >= x[x.length - 1]) out[i] = y[y.length - 1];
    else {
      while (x[j + 1] < v) j++;
      const t = (v - x[j]) / (x[j + 1] - x[j]);
      out[i] = y[j] + t * (y[j + 1] - y[j]);
    }
  }
  return out;
}

/** Moving average over +-half grid points (half=2 -> 5 points, about 1/10 octave). */
export function smooth(c: ArrayLike<number>, half = 2): Float64Array {
  const out = new Float64Array(c.length);
  for (let i = 0; i < c.length; i++) {
    let s = 0, n = 0;
    for (let k = i - half; k <= i + half; k++) if (k >= 0 && k < c.length) { s += c[k]; n++; }
    out[i] = s / n;
  }
  return out;
}

/** Average several channel/sample measurements (in dB) and smooth. Returns null if none are usable. */
export function buildCurve(texts: string[]): Curve | null {
  const curves = texts.map(parseFR).filter((p) => p.length > 10).map(resample);
  if (!curves.length) return null;
  const avg = new Float64Array(GRID.length);
  for (const c of curves) for (let i = 0; i < avg.length; i++) avg[i] += c[i] / curves.length;
  // Rounded to 0.001 dB so the compact cache encoding (codec.ts) is lossless: a curve read back
  // from the cache is bit-identical to a freshly downloaded one, and so are the rankings.
  return Float32Array.from(smooth(avg), (v) => Math.round(v * 1000) / 1000);
}

export interface Range { lo: number; hi: number }

export function rangeIndices({ lo, hi }: Range): number[] {
  const idx: number[] = [];
  GRID.forEach((f, i) => { if (f >= lo && f <= hi * 1.0001) idx.push(i); });
  return idx;
}

/** Octave band edges starting at lo, doubling until hi (last band may be shorter). */
export function octaveEdges({ lo, hi }: Range): number[] {
  const e = [lo];
  while (e[e.length - 1] * 2 < hi * 0.97) e.push(e[e.length - 1] * 2);
  e.push(hi);
  return e;
}

const mean = (a: ArrayLike<number>) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i]; return s / a.length; };

export function pearson(x: ArrayLike<number>, y: ArrayLike<number>): number {
  const mx = mean(x), my = mean(y);
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < x.length; i++) { const a = x[i] - mx, b = y[i] - my; sxy += a * b; sxx += a * a; syy += b * b; }
  return sxx && syy ? sxy / Math.sqrt(sxx * syy) : 0;
}

export interface Comparison {
  /** RMS of (model - ref) after removing the mean offset over the range, dB. */
  total: number;
  /** Per-octave mean signed difference (model - ref) using the same global offset, dB. */
  octaves: number[];
  /** Pearson correlation of the two curves over the range. */
  r: number;
}

export function compare(ref: Curve, c: Curve, range: Range): Comparison {
  const idx = rangeIndices(range);
  const off = mean(idx.map((i) => c[i] - ref[i]));
  const d = (i: number) => c[i] - ref[i] - off;
  const total = Math.sqrt(mean(idx.map((i) => d(i) ** 2)));
  const edges = octaveEdges(range);
  const octaves = edges.slice(0, -1).map((lo, k) => {
    const last = k === edges.length - 2;
    const band = idx.filter((i) => GRID[i] >= lo && (last ? true : GRID[i] < edges[k + 1]));
    return band.length ? mean(band.map(d)) : 0;
  });
  const r = pearson(idx.map((i) => ref[i]), idx.map((i) => c[i]));
  return { total, octaves, r };
}

/** Curve over the range, level-matched (mean removed), sampled every `step` grid points. */
export function levelCurve(c: Curve, range: Range, step = 4): number[] {
  const idx = rangeIndices(range);
  const m = mean(idx.map((i) => c[i]));
  return idx.filter((_, k) => k % step === 0).map((i) => +(c[i] - m).toFixed(2));
}

/** Curve over the range, z-normalized (mean 0, sd 1), sampled every `step` grid points. */
export function shapeCurve(c: Curve, range: Range, step = 4): number[] {
  const idx = rangeIndices(range);
  const v = idx.map((i) => c[i]);
  const m = mean(v);
  const sd = Math.sqrt(mean(v.map((x) => (x - m) ** 2))) || 1;
  return v.filter((_, k) => k % step === 0).map((x) => +((x - m) / sd).toFixed(2));
}

// ---------------------------------------------------------------- ranking

export interface Variant { file: string; curve: Curve }
export interface Candidate { name: string; variants: Variant[] }

export interface Scored extends Comparison { file: string; curve: Curve }
export interface RankedRow {
  name: string;
  pick: Scored;          // variant shown for this view
  dbRank: number;        // rank of pick.total among other models' best totals
  rRank: number;         // rank of pick.r among other models' best r
  score?: number;        // combined score, 0-100
  pd?: number; pr?: number;
}
export interface Rankings { compared: number; combined: RankedRow[]; db: RankedRow[]; shape: RankedRow[] }

/**
 * Rank candidates against a reference curve.
 * - db: lowest RMS difference (each model at its best variant)
 * - shape: highest correlation r
 * - combined: weighted mean of the two percentile ranks within this DB (weightDb in 0..1)
 */
export function rank(ref: Curve, cands: Candidate[], range: Range, weightDb = 0.5): Rankings {
  return finalizeRanking(cands.map((c) => scoreCandidate(ref, c, range)), weightDb);
}

/** Same as rank(), but compares candidates in chunks and reports progress, yielding to the UI between chunks. */
export async function rankAsync(
  ref: Curve, cands: Candidate[], range: Range, weightDb: number,
  onProgress: (done: number, total: number) => void, chunk = 8,
): Promise<Rankings> {
  const scored: ScoredModel[] = [];
  for (let i = 0; i < cands.length; i += chunk) {
    for (const c of cands.slice(i, i + chunk)) scored.push(scoreCandidate(ref, c, range));
    onProgress(Math.min(i + chunk, cands.length), cands.length);
    await new Promise((r) => setTimeout(r, 0));
  }
  return finalizeRanking(scored, weightDb);
}

interface ScoredModel { name: string; scored: Scored[] }

export function scoreCandidate(ref: Curve, c: Candidate, range: Range): ScoredModel {
  return { name: c.name, scored: c.variants.map((v) => ({ file: v.file, curve: v.curve, ...compare(ref, v.curve, range) })) };
}

export function finalizeRanking(scoredModels: ScoredModel[], weightDb = 0.5): Rankings {
  const models = scoredModels.filter((m) => m.scored.length);
  const best = models.map((m) => ({
    name: m.name,
    scored: m.scored,
    byDb: m.scored.reduce((a, b) => (b.total < a.total ? b : a)),
    byR: m.scored.reduce((a, b) => (b.r > a.r ? b : a)),
  }));
  const N = best.length;
  const denom = Math.max(1, N - 1);
  const pctDb = (v: number, self: unknown) => (100 * best.filter((o) => o !== self && o.byDb.total > v).length) / denom;
  const pctR = (v: number, self: unknown) => (100 * best.filter((o) => o !== self && o.byR.r < v).length) / denom;
  const rankDb = (v: number, self: unknown) => 1 + best.filter((o) => o !== self && o.byDb.total < v).length;
  const rankR = (v: number, self: unknown) => 1 + best.filter((o) => o !== self && o.byR.r > v).length;

  const row = (b: (typeof best)[number], pick: Scored): RankedRow => ({ name: b.name, pick, dbRank: rankDb(pick.total, b), rRank: rankR(pick.r, b) });

  const db = [...best].sort((a, b) => a.byDb.total - b.byDb.total).map((b) => row(b, b.byDb));
  const shape = [...best].sort((a, b) => b.byR.r - a.byR.r).map((b) => row(b, b.byR));
  const combined = best
    .map((b) => {
      const opts = b.scored.map((s) => {
        const pd = pctDb(s.total, b), pr = pctR(s.r, b);
        return { s, pd, pr, score: weightDb * pd + (1 - weightDb) * pr };
      });
      const top = opts.reduce((a, c) => (c.score > a.score ? c : a));
      return { ...row(b, top.s), score: top.score, pd: top.pd, pr: top.pr };
    })
    .sort((a, b) => b.score! - a.score! || a.pick.total - b.pick.total);
  return { compared: N, combined, db, shape };
}
