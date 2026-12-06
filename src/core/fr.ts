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

/**
 * Frequency weight. The ends of the range count half: below 30 Hz the seal and above 8 kHz the
 * coupler and insertion depth move a measurement more than the headphone itself does.
 */
export const weightAt = (f: number) => (f < 30 || f > 8000 ? 0.5 : 1);

export interface Comparison {
  /** Weighted RMS of (model - ref) after matching the weighted mean level over the range, dB. */
  total: number;
  /** 90th percentile of |model - ref| (weighted) under the same level match, dB: the large local gaps. */
  p90: number;
  /** Error used for the error score: 0.7 × total + 0.3 × p90, dB. */
  error: number;
  /** Per-octave mean signed difference (model - ref) using the same level match, dB. */
  octaves: number[];
  /** Weighted Pearson correlation of the two curves over the range (shape only: ignores level and scale). */
  r: number;
}

export function compare(ref: Curve, c: Curve, range: Range): Comparison {
  const idx = rangeIndices(range);
  const w = idx.map((i) => weightAt(GRID[i]));
  const sw = w.reduce((a, b) => a + b, 0);
  const wmean = (v: number[]) => v.reduce((s, x, k) => s + w[k] * x, 0) / sw;

  const off = wmean(idx.map((i) => c[i] - ref[i]));
  const d = idx.map((i) => c[i] - ref[i] - off);
  const total = Math.sqrt(wmean(d.map((x) => x * x)));
  const byGap = d.map((x, k) => [Math.abs(x), w[k]]).sort((a, b) => a[0] - b[0]);
  let acc = 0, p90 = byGap[byGap.length - 1]?.[0] ?? 0;
  for (const [x, wk] of byGap) { acc += wk; if (acc >= 0.9 * sw) { p90 = x; break; } }

  const edges = octaveEdges(range);
  const octaves = edges.slice(0, -1).map((lo, k) => {
    const last = k === edges.length - 2;
    const band = d.filter((_, j) => GRID[idx[j]] >= lo && (last ? true : GRID[idx[j]] < edges[k + 1]));
    return band.length ? mean(band) : 0;
  });

  const mr = wmean(idx.map((i) => ref[i])), mc = wmean(idx.map((i) => c[i]));
  let sxy = 0, sxx = 0, syy = 0;
  idx.forEach((i, k) => { const a = ref[i] - mr, b = c[i] - mc; sxy += w[k] * a * b; sxx += w[k] * a * a; syy += w[k] * b * b; });
  const r = sxx && syy ? sxy / Math.sqrt(sxx * syy) : 0;
  return { total, p90, error: 0.7 * total + 0.3 * p90, octaves, r };
}

// ---------------------------------------------------------------- absolute scores (0-100)
// Both scores are absolute: 100 only when the curves match, independent of the other models in the DB.

/** Error (dB) that scores 50. */
export const ERROR_HALF_DB = 3;
/** Error score: 100 / (1 + (error / 3 dB)²). 1 dB → 90, 2 dB → 69, 3 dB → 50, 5 dB → 26. */
export const errorScore = (error: number) => 100 / (1 + (error / ERROR_HALF_DB) ** 2);
/**
 * Shape score from r. The RMS gap between the two z-normalized curves is √(2(1−r)); scoring it like
 * the error with a 1σ half point gives 100 / (3 − 2r): r 1 → 100, 0.95 → 91, 0.8 → 71, 0.5 → 50, 0 → 33.
 */
export const shapeScore = (r: number) => 100 / (3 - 2 * Math.min(1, r));

export type Grade = "same" | "close" | "similar" | "different";
/** Wording band for a score (same thresholds for both scores). */
/** Graded on the rounded score, so the word always matches the integer shown next to it. */
export const grade = (score: number): Grade => {
  const s = Math.round(score);
  return s >= 85 ? "same" : s >= 70 ? "close" : s >= 50 ? "similar" : "different";
};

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
  pick: Scored;          // variant shown for this view (best variant for the view's metric)
  errorScore: number;    // of pick
  shapeScore: number;    // of pick
  errorRank: number;     // rank of pick.error among the other models' best errors
  shapeRank: number;     // rank of pick.r among the other models' best r
}
export interface Rankings { compared: number; error: RankedRow[]; shape: RankedRow[] }

/**
 * Rank candidates against a reference curve, each model at its best variant per metric.
 * - error: lowest error (level-matched dB difference), i.e. highest error score
 * - shape: highest correlation r, i.e. highest shape score
 */
export function rank(ref: Curve, cands: Candidate[], range: Range): Rankings {
  return finalizeRanking(cands.map((c) => scoreCandidate(ref, c, range)));
}

/** Same as rank(), but compares candidates in chunks and reports progress, yielding to the UI between chunks. */
export async function rankAsync(
  ref: Curve, cands: Candidate[], range: Range,
  onProgress: (done: number, total: number) => void, chunk = 8,
): Promise<Rankings> {
  const scored: ScoredModel[] = [];
  for (let i = 0; i < cands.length; i += chunk) {
    for (const c of cands.slice(i, i + chunk)) scored.push(scoreCandidate(ref, c, range));
    onProgress(Math.min(i + chunk, cands.length), cands.length);
    await new Promise((r) => setTimeout(r, 0));
  }
  return finalizeRanking(scored);
}

interface ScoredModel { name: string; scored: Scored[] }

export function scoreCandidate(ref: Curve, c: Candidate, range: Range): ScoredModel {
  return { name: c.name, scored: c.variants.map((v) => ({ file: v.file, curve: v.curve, ...compare(ref, v.curve, range) })) };
}

export function finalizeRanking(scoredModels: ScoredModel[]): Rankings {
  const best = scoredModels.filter((m) => m.scored.length).map((m) => ({
    name: m.name,
    byError: m.scored.reduce((a, b) => (b.error < a.error ? b : a)),
    byR: m.scored.reduce((a, b) => (b.r > a.r ? b : a)),
  }));
  const rankError = (v: number, self: unknown) => 1 + best.filter((o) => o !== self && o.byError.error < v).length;
  const rankR = (v: number, self: unknown) => 1 + best.filter((o) => o !== self && o.byR.r > v).length;
  const row = (b: (typeof best)[number], pick: Scored): RankedRow => ({
    name: b.name, pick,
    errorScore: errorScore(pick.error), shapeScore: shapeScore(pick.r),
    errorRank: rankError(pick.error, b), shapeRank: rankR(pick.r, b),
  });
  return {
    compared: best.length,
    error: [...best].sort((a, b) => a.byError.error - b.byError.error).map((b) => row(b, b.byError)),
    shape: [...best].sort((a, b) => b.byR.r - a.byR.r).map((b) => row(b, b.byR)),
  };
}
