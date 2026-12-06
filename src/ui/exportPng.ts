// Draws the current result view straight onto a canvas (no DOM screenshot), then hands back a PNG blob.

import { grade, levelCurve, octaveEdges, shapeCurve, Range, RankedRow } from "../core/fr";
import { DbResult } from "../core/pipeline";
import { t } from "../i18n";
import type { Theme } from "./theme";
import { View, axisLabels, dbUrlLabel, gridFreqs, heat, hz, nth, scoreText, sgn } from "./views";

/** Same colours as the site's light/dark CSS variables. bgRgb is the base the octave cells blend into. */
interface Palette { bg: string; bgRgb: readonly number[]; ink: string; slate: string; rule: string; soft: string; hl: string; hlInk: string; pos: readonly number[]; neg: readonly number[]; ref: string }
const PALETTES: Record<Theme, Palette> = {
  light: { bg: "#ffffff", bgRgb: [255, 255, 255], ink: "#101418", slate: "#5b6672", rule: "#dde2e7", soft: "#eef1f4", hl: "#ffd84a", hlInk: "#101418", pos: [228, 0, 43], neg: [31, 95, 191], ref: "#9aa3ad" },
  dark: { bg: "#101418", bgRgb: [16, 20, 24], ink: "#eef1f4", slate: "#9aa6b2", rule: "#2a323b", soft: "#1b222a", hl: "#ffd84a", hlInk: "#101418", pos: [255, 90, 116], neg: [106, 162, 255], ref: "#6b7682" },
};
const FONT = '"Manrope","Noto Sans KR","Apple SD Gothic Neo","Malgun Gothic",sans-serif';
const W = 1360, PAD = 56, SCALE = 2;
const ROW = 52, HEAD_ROW = 52;
/** curve: the column draws FR curves, so its header carries the frequency axis. */
interface Col { w: number; title: string; sub?: string; align?: "left" | "right" | "center"; curve?: boolean }

function columns(view: View, range: Range): Col[] {
  const rank: Col = { w: 52, title: t("table.rank") };
  if (view === "error")
    return [rank, { w: 300, title: t("table.model") }, { w: 260, title: t("table.errorScore") }, { w: 150, title: t("table.errorDb"), align: "right" }, { w: 130, title: t("table.shapeScoreRank"), align: "right" }, { w: 0, title: t("table.curve"), curve: true }];
  if (view === "shape")
    return [rank, { w: 300, title: t("table.model") }, { w: 260, title: t("table.shapeScore") }, { w: 90, title: t("table.r"), align: "right" }, { w: 130, title: t("table.errorScoreRank"), align: "right" }, { w: 0, title: t("table.shapeCurve"), curve: true }];
  const E = octaveEdges(range);
  return [rank, { w: 300, title: t("table.model") }, { w: 180, title: t("table.total") },
    ...E.slice(0, -1).map((lo, k) => ({ w: 0, title: `${hz(lo)}~${hz(E[k + 1])}`, sub: "Hz", align: "center" as const }))];
}

function layout(cols: Col[], inner: number) {
  const fixed = cols.reduce((s, c) => s + c.w, 0);
  const flex = cols.filter((c) => !c.w).length;
  const fw = flex ? (inner - fixed) / flex : 0;
  let x = PAD;
  return cols.map((c) => { const w = c.w || fw; const o = { ...c, x, w }; x += w; return o; });
}

function legend(view: View, targetLabel: string, theme: Theme): string[] {
  const label = targetLabel;
  const ink = t(`png.legend.ink.${theme}`);
  const l = [t("png.legend.top")]; // starts with "■": drawn as a highlight swatch
  if (view === "error") l.push(t("png.legend.errorScore"), t("png.legend.errorDb"), t("png.legend.errorCurve", { label, ink }));
  else if (view === "shape") l.push(t("png.legend.shapeScore"), t("png.legend.shapeCurve", { label, ink }), t("png.legend.absolute"));
  else l.push(t("png.legend.bandsTotal"), t("png.legend.bandsOctave", { label }), t("png.legend.bandsColors"));
  return l;
}

function ellipsize(ctx: CanvasRenderingContext2D, text: string, max: number) {
  if (ctx.measureText(text).width <= max) return text;
  let t = text;
  while (t.length > 1 && ctx.measureText(t + "…").width > max) t = t.slice(0, -1);
  return t + "…";
}

/** Blend `rgb` into `base` with weight a (0..1). */
const mix = (rgb: readonly number[], a: number, base: readonly number[]) => `rgb(${rgb.map((c, i) => Math.round(base[i] + (c - base[i]) * a)).join(",")})`;

export async function renderPng(results: DbResult[], view: View, range: Range, topN: number, targetLabel: string, theme: Theme = "light"): Promise<Blob> {
  const C = PALETTES[theme];
  await Promise.all(["800 40px Manrope", "700 16px Manrope", "800 16px Noto Sans KR", "700 13px Noto Sans KR", "500 13px Noto Sans KR"].map((f) => document.fonts?.load(f).catch(() => undefined)));
  const usable = results.filter((r) => r.rankings);
  const cols = layout(columns(view, range), W - 2 * PAD);
  const legendLines = legend(view, targetLabel, theme);
  const headerH = 44 + Math.max(110, legendLines.length * 26) + 24;
  const key = view === "shape" ? "shape" : "error";
  const sectionH = (r: DbResult) => 30 + 46 + HEAD_ROW + Math.min(topN, r.rankings![key].length) * ROW + 18;
  const H = headerH + usable.reduce((s, r) => s + sectionH(r), 0) + 40;

  const canvas = document.createElement("canvas");
  canvas.width = W * SCALE;
  canvas.height = H * SCALE;
  const ctx = canvas.getContext("2d")!;
  ctx.scale(SCALE, SCALE);
  ctx.fillStyle = C.bg;
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = C.ink;
  ctx.fillRect(0, 0, W, 8);
  const text = (t: string, x: number, y: number, font: string, color: string = C.ink, align: CanvasTextAlign = "left") => {
    ctx.font = `${font} ${FONT}`; ctx.fillStyle = color; ctx.textAlign = align; ctx.textBaseline = "alphabetic"; ctx.fillText(t, x, y);
  };

  // header: title left, legend right
  ctx.font = `500 14px ${FONT}`;
  const lw = Math.max(...legendLines.map((l) => ctx.measureText(l).width)) + 8;
  ctx.font = `800 40px ${FONT}`;
  text(ellipsize(ctx, t("png.title", { label: targetLabel }), W - 2 * PAD - lw - 24), PAD, 44 + 60, "800 40px");
  text(t(`png.sub.${view}`), PAD, 44 + 96, "700 22px", C.slate);
  legendLines.forEach((l, i) => {
    const y = 44 + 18 + i * 26;
    if (l.startsWith("■")) { ctx.fillStyle = C.hl; ctx.fillRect(W - PAD - lw, y - 11, 28, 12); text(l.slice(2), W - PAD - lw + 36, y, "500 14px", C.slate); }
    else text(l, W - PAD - lw, y, "500 14px", C.slate);
  });
  let y = headerH;
  ctx.fillStyle = C.ink;
  ctx.fillRect(PAD, y - 2, W - 2 * PAD, 2);

  for (const [si, res] of usable.entries()) {
    const rk = res.rankings!;
    const rows = rk[key].slice(0, topN);
    const ref = res.curves!.get(res.target.refFile)!;
    if (si) { ctx.fillStyle = C.rule; ctx.fillRect(PAD, y, W - 2 * PAD, 1); }
    y += 30;
    text(res.target.db.site, PAD, y + 28, "800 28px");
    ctx.font = `800 28px ${FONT}`;
    text(res.target.db.type, PAD + ctx.measureText(res.target.db.site).width + 12, y + 28, "700 15px", C.slate);
    text(t("png.dbMeta", { url: dbUrlLabel(res.target.db), count: rk.compared }), W - PAD, y + 26, "500 15px", C.slate, "right");
    y += 46;
    // table header
    for (const c of cols) {
      if (c.curve) {
        // title above, frequency axis labels below it
        text(c.title, c.x + 10, y + 24, "700 13px", C.slate);
        for (const [f, tick] of axisLabels(range)) {
          const fx = c.x + 10 + (Math.log(f / range.lo) / Math.log(range.hi / range.lo)) * (c.w - 20);
          text(tick, fx, y + 44, "500 11px", C.slate, f === range.lo ? "left" : f === range.hi ? "right" : "center");
        }
        continue;
      }
      const tx = c.align === "right" ? c.x + c.w - 10 : c.align === "center" ? c.x + c.w / 2 : c.x + 10;
      text(c.title, tx, y + (c.sub ? 26 : 40), "700 13px", C.slate, c.align ?? "left");
      if (c.sub) text(c.sub, tx, y + 42, "500 12px", C.slate, c.align ?? "left");
    }
    y += HEAD_ROW;
    ctx.fillStyle = C.ink;
    ctx.fillRect(PAD, y - 2, W - 2 * PAD, 2);
    const refCurve = view === "error" ? levelCurve(ref, range) : view === "shape" ? shapeCurve(ref, range) : [];
    const maxT = Math.ceil(Math.max(...rows.map((r) => r.pick.total), 1) * 2) / 2;

    rows.forEach((r: RankedRow, i) => {
      const top = y, mid = y + ROW / 2 + 5;
      // rank
      if (i === 0) { ctx.fillStyle = C.hl; ctx.fillRect(cols[0].x + 8, top + 14, 26, 25); }
      text(String(i + 1), cols[0].x + 12, mid + 1, "800 18px", i === 0 ? C.hlInk : C.ink);
      ctx.font = `700 16px ${FONT}`;
      text(ellipsize(ctx, r.name, cols[1].w - 20), cols[1].x + 10, mid, "700 16px");
      const barCell = (c: (typeof cols)[number], frac: number, label: string, labelW = 62) => {
        const bw = c.w - 20 - labelW;
        ctx.fillStyle = C.soft; ctx.fillRect(c.x + 10, top + ROW / 2 - 6, bw, 12);
        ctx.fillStyle = i === 0 ? C.hl : C.ink; ctx.fillRect(c.x + 10, top + ROW / 2 - 6, bw * Math.max(0, Math.min(1, frac)), 12);
        text(label, c.x + 10 + bw + (labelW === 62 ? labelW : 44), mid, "700 16px", C.ink, "right");
      };
      // absolute score: bar, integer, then the grade word at the right edge
      const scoreCell = (c: (typeof cols)[number], score: number) => {
        barCell(c, score / 100, scoreText(score), 128);
        text(t(`grade.${grade(score)}`), c.x + c.w - 10, mid, "500 13px", C.slate, "right");
      };
      const numRank = (c: (typeof cols)[number], value: string, rank: string) => {
        text(value, c.x + c.w - 62, mid, "700 16px", C.ink, "right");
        text(rank, c.x + c.w - 10, mid, "500 13px", C.slate, "right");
      };
      const curveCell = (c: (typeof cols)[number], refC: number[], model: number[], yr: number) => {
        const x0 = c.x + 10, w = c.w - 20, h = ROW - 10, y0 = top + 5;
        const yy = (v: number) => y0 + h / 2 - (Math.max(-yr, Math.min(yr, v)) / yr) * (h / 2 - 1);
        ctx.strokeStyle = C.rule; ctx.lineWidth = 1;
        for (const f of gridFreqs(range)) { const fx = x0 + (Math.log(f / range.lo) / Math.log(range.hi / range.lo)) * w; ctx.beginPath(); ctx.moveTo(fx, y0); ctx.lineTo(fx, y0 + h); ctx.stroke(); }
        const draw = (a: number[], color: string, lw: number) => {
          ctx.strokeStyle = color; ctx.lineWidth = lw; ctx.lineJoin = "round"; ctx.beginPath();
          a.forEach((v, k) => { const px = x0 + (k / (a.length - 1)) * w; if (k) ctx.lineTo(px, yy(v)); else ctx.moveTo(px, yy(v)); });
          ctx.stroke();
        };
        draw(refC, C.ref, 2.2);
        draw(model, C.ink, 1.4);
      };
      if (view === "error") {
        scoreCell(cols[2], r.errorScore);
        text(r.pick.total.toFixed(2), cols[3].x + cols[3].w - 10, mid - 7, "700 16px", C.ink, "right");
        text(t("table.p90Value", { v: r.pick.p90.toFixed(2) }), cols[3].x + cols[3].w - 10, mid + 11, "500 12px", C.slate, "right");
        numRank(cols[4], scoreText(r.shapeScore), nth(r.shapeRank));
        curveCell(cols[5], refCurve, levelCurve(r.pick.curve, range), 12);
      } else if (view === "shape") {
        scoreCell(cols[2], r.shapeScore);
        text(r.pick.r.toFixed(3), cols[3].x + cols[3].w - 10, mid, "700 16px", C.ink, "right");
        numRank(cols[4], scoreText(r.errorScore), nth(r.errorRank));
        curveCell(cols[5], refCurve, shapeCurve(r.pick.curve, range), 3);
      } else {
        barCell(cols[2], r.pick.total / maxT, r.pick.total.toFixed(2));
        r.pick.octaves.forEach((v, k) => {
          const c = cols[3 + k];
          ctx.fillStyle = mix(v >= 0 ? C.pos : C.neg, heat(v) * 0.5, C.bgRgb);
          ctx.fillRect(c.x, top, c.w, ROW);
          text(sgn(v), c.x + c.w / 2, mid, "500 15px", C.ink, "center");
        });
      }
      y += ROW;
      if (i < rows.length - 1) { ctx.fillStyle = C.rule; ctx.fillRect(PAD, y - 1, W - 2 * PAD, 1); }
    });
    y += 18;
  }

  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error(t("errors.pngFailed")))), "image/png"));
}
