// Two-handle slider for the comparison range. Both handles snap to the 1/3-octave preferred
// frequencies (ISO 266), and are kept at least one octave apart so every range has an octave band.

import { Range } from "../core/fr";

export const RANGE_STEPS = [
  20, 25, 31.5, 40, 50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630, 800,
  1000, 1250, 1600, 2000, 2500, 3150, 4000, 5000, 6300, 8000, 10000, 12500, 16000, 20000,
];
/** Minimum distance between the handles, in steps (3 steps = 1 octave). */
const MIN_GAP = 3;

/** "31.5Hz", "1.25kHz", "20kHz" */
export const fmtHz = (f: number) => (f >= 1000 ? `${+(f / 1000).toFixed(2)}kHz` : `${f}Hz`);

const nearest = (f: number) =>
  RANGE_STEPS.reduce((best, s, i) => (Math.abs(Math.log(s / f)) < Math.abs(Math.log(RANGE_STEPS[best] / f)) ? i : best), 0);

/**
 * Wire #range-lo / #range-hi / #range-fill / #range-out. `onChange` runs when a handle is released
 * (or moved with the keyboard), not on every drag step, because re-ranking every DB is not free.
 */
export function initRangeSlider(initial: Range, onChange: (range: Range) => void) {
  const lo = document.getElementById("range-lo") as HTMLInputElement;
  const hi = document.getElementById("range-hi") as HTMLInputElement;
  const fill = document.getElementById("range-fill") as HTMLElement;
  const out = document.getElementById("range-out") as HTMLOutputElement;
  const max = RANGE_STEPS.length - 1;
  for (const el of [lo, hi]) { el.min = "0"; el.max = String(max); el.step = "1"; }
  lo.value = String(nearest(initial.lo));
  hi.value = String(nearest(initial.hi));

  const current = (): Range => ({ lo: RANGE_STEPS[Number(lo.value)], hi: RANGE_STEPS[Number(hi.value)] });
  const paint = () => {
    const a = Number(lo.value), b = Number(hi.value);
    fill.style.left = `${(a / max) * 100}%`;
    fill.style.right = `${100 - (b / max) * 100}%`;
    const r = current();
    lo.setAttribute("aria-valuetext", fmtHz(r.lo));
    hi.setAttribute("aria-valuetext", fmtHz(r.hi));
    out.textContent = `${fmtHz(r.lo)} ~ ${fmtHz(r.hi)}`;
  };
  // keep the handles apart: the one being moved stops at the gap
  lo.addEventListener("input", () => { if (Number(lo.value) > Number(hi.value) - MIN_GAP) lo.value = String(Number(hi.value) - MIN_GAP); paint(); });
  hi.addEventListener("input", () => { if (Number(hi.value) < Number(lo.value) + MIN_GAP) hi.value = String(Number(lo.value) + MIN_GAP); paint(); });
  let last = `${lo.value}-${hi.value}`;
  const commit = () => {
    const key = `${lo.value}-${hi.value}`;
    if (key !== last) { last = key; onChange(current()); }
  };
  lo.addEventListener("change", commit);
  hi.addEventListener("change", commit);
  paint();
}
