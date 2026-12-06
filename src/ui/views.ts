// HTML rendering of the result tables. All values pass through esc() before joining markup.

import { DbInfo, shareUrl } from "../core/catalog";
import { Range, RankedRow, grade, levelCurve, octaveEdges, shapeCurve } from "../core/fr";
import { DbResult } from "../core/pipeline";
import { t } from "../i18n";
import { ic } from "./icons";
import { fmtHz } from "./rangeSlider";

export type View = "error" | "shape" | "bands";

export const esc = (s: unknown) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
export const fmt = (v: number) => v.toFixed(2);
export const sgn = (v: number) => (v >= 0.05 ? "+" : v <= -0.05 ? "−" : "") + Math.abs(v).toFixed(1);
export const hz = (f: number) => (f >= 1000 ? `${Math.round(f / 100) / 10}k` : String(Math.round(f)));
export const dbUrlLabel = (db: DbInfo) => db.base.replace(/^https?:\/\//, "").replace(/\/$/, "");

/** Colour strength 0..1 for a signed octave difference (full at 4 dB). */
export const heat = (v: number) => Math.min(Math.abs(v) / 4, 1);

const xOf = (f: number, range: Range) => Math.log(f / range.lo) / Math.log(range.hi / range.lo);

/** Decade grid lines inside the range. */
export const gridFreqs = (range: Range) => [100, 1000, 10000].filter((f) => f > range.lo * 1.2 && f < range.hi / 1.2);

export function axisLabels(range: Range): [number, string][] {
  // labels need more room than lines: skip a decade label within ~1 octave of an edge label
  const mid = gridFreqs(range).filter((f) => f > range.lo * 2.2 && f < range.hi / 2.2);
  return [[range.lo, fmtHz(range.lo)], ...mid.map((f): [number, string] => [f, f >= 1000 ? `${f / 1000}k` : String(f)]), [range.hi, fmtHz(range.hi)]];
}

function axisHtml(range: Range) {
  return '<div class="axis">' + axisLabels(range).map(([f, t]) => {
    const x = xOf(f, range);
    const tr = x <= 0 ? "0" : x >= 1 ? "-100%" : "-50%";
    return `<span style="left:${(x * 100).toFixed(1)}%;transform:translateX(${tr})">${esc(t)}</span>`;
  }).join("") + "</div>";
}

/** SVG overlay of the reference (grey) and the model (ink). */
function overlay(ref: number[], model: number[], range: Range, mode: "level" | "shape") {
  const W = 400, H = 54, YR = mode === "level" ? 12 : 3;
  const y = (v: number) => (H / 2 - (Math.max(-YR, Math.min(YR, v)) / YR) * (H / 2 - 2)).toFixed(1);
  const path = (a: number[]) => a.map((v, k) => `${k ? "L" : "M"}${((k / (a.length - 1)) * W).toFixed(1)} ${y(v)}`).join(" ");
  const grid = gridFreqs(range).map((f) => { const x = (xOf(f, range) * W).toFixed(1); return `<line x1="${x}" x2="${x}" y1="0" y2="${H}" stroke="var(--rule)"/>`; }).join("")
    + `<line x1="0" x2="${W}" y1="${y(0)}" y2="${y(0)}" stroke="var(--soft)"/>`;
  return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">${grid}`
    + `<path d="${path(ref)}" fill="none" stroke="var(--ref)" stroke-width="2.5" vector-effect="non-scaling-stroke"/>`
    + `<path d="${path(model)}" fill="none" stroke="var(--ink)" stroke-width="1.5" vector-effect="non-scaling-stroke"/></svg>`;
}

const cellStyle = (v: number) =>
  `background:color-mix(in srgb,${v >= 0 ? "var(--pos)" : "var(--neg)"} ${Math.round(heat(v) * 50)}%,var(--cellbase))`;

function modelCell(r: RankedRow) {
  const showFile = r.pick.file.replace(/\s+/g, " ") !== r.name;
  return `<td><span class="model" title="${esc(r.name)}">${esc(r.name)}</span>${showFile ? `<span class="file" title="${esc(r.pick.file)}">${esc(r.pick.file)}</span>` : ""}</td>`;
}

function bar(value: number, max: number, label: string) {
  return `<div class="dev"><span class="track"><i style="width:${Math.max(0, Math.min(100, (value / max) * 100)).toFixed(1)}%"></i></span><b>${label}</b></div>`;
}

export const viewNote = (view: View) => t(`results.note.${view}`);

/** Scores are absolute (0..100) and shown as integers with a grade word, never as a percentage. */
export const scoreText = (score: number) => String(Math.round(score));

function scoreCell(score: number) {
  const g = grade(score);
  return `<td>${bar(score, 100, scoreText(score))}<small class="grade g-${g}">${esc(t(`grade.${g}`))}</small></td>`;
}

/** "2위" / "#2" */
export const nth = (n: number) => t("table.nth", { n });

/** `index`: position in the results list, used by the per-DB PNG button (data-png-db). */
export function renderDb(res: DbResult, view: View, range: Range, topN: number, targetLabel: string, index = 0): string {
  const { db, refFile } = res.target;
  // Details live in a tooltip on the "?" badge (hover, keyboard focus, or tap), not in the header line.
  const info: [string, string][] = [
    ...(res.rankings ? [[t("dbInfo.compared"), t("dbInfo.comparedValue", { count: res.rankings.compared })] as [string, string]] : []),
    [t("dbInfo.refFile"), refFile],
    ...(res.missing ? [[t("dbInfo.missing"), t("dbInfo.missingValue", { count: res.missing })] as [string, string]] : []),
  ];
  const tip = `<span class="tip" tabindex="0" role="button" aria-label="${esc(t("dbInfo.label", { details: info.map(([k, v]) => `${k} ${v}`).join(", ") }))}">`
    + `<span class="qmark" aria-hidden="true">?</span>`
    + `<span class="tipbox" role="tooltip"><dl>${info.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("")}</dl></span></span>`;
  const pngBtn = res.rankings
    ? `<button type="button" class="dbpng" data-png-db="${index}" title="${esc(t("results.dbPngTitle", { db: db.site }))}" aria-label="${esc(t("results.dbPngTitle", { db: db.site }))}">${ic("share")}<span>${esc(t("results.dbPng"))}</span></button>`
    : "";
  const head = `<div class="dbhead"><h3>${esc(db.site)} <small class="meta">${esc(db.type)}</small></h3>`
    + `<div class="meta"><a href="${esc(db.base)}" target="_blank" rel="noopener">${esc(dbUrlLabel(db))}</a>${tip}${pngBtn}</div></div>`;
  if (res.error || !res.rankings) return `<section class="dbsec">${head}<p class="err">${esc(res.error ? t(`errors.${res.error}`) : t("table.noResult"))}</p></section>`;

  const rows = res.rankings[view === "shape" ? "shape" : "error"].slice(0, topN);
  const ref = res.curves!.get(refFile)!;
  const link = (r: RankedRow) => `<td class="go"><a href="${esc(shareUrl(db, [refFile, r.pick.file]))}" target="_blank" rel="noopener" title="${esc(t("table.overlayTitle", { label: targetLabel }))}">${esc(t("table.overlay"))}${ic("external")}</a></td>`;
  const rk = (i: number) => `<td class="rk"><span>${i + 1}</span></td>`;
  let cols = "", th = "", body = "";
  const h = (key: Parameters<typeof t>[0], cls = "") => `<th${cls ? ` class="${cls}"` : ""}>${esc(t(key))}`;
  const lead = `${h("table.rank")}</th>${h("table.model")}</th>`;
  const tail = `${h("table.squiglink")}</th>`;

  if (view === "error") {
    const refLv = levelCurve(ref, range);
    cols = '<col style="width:52px"><col style="width:24%"><col style="width:190px"><col style="width:120px"><col style="width:112px"><col><col style="width:104px">';
    th = `${lead}${h("table.errorScore")}</th>${h("table.errorDb", "n")}</th>${h("table.shapeScoreRank", "n")}</th>${h("table.curve")}${axisHtml(range)}</th>${tail}`;
    body = rows.map((r, i) => `<tr${i ? "" : ' class="top"'}>${rk(i)}${modelCell(r)}${scoreCell(r.errorScore)}`
      + `<td class="num">${fmt(r.pick.total)}<span class="sub">${esc(t("table.p90Value", { v: fmt(r.pick.p90) }))}</span></td>`
      + `<td class="num">${scoreText(r.shapeScore)}<span class="rkn">${esc(nth(r.shapeRank))}</span></td>`
      + `<td class="sp">${overlay(refLv, levelCurve(r.pick.curve, range), range, "level")}</td>${link(r)}</tr>`).join("");
  } else if (view === "shape") {
    const refSh = shapeCurve(ref, range);
    cols = '<col style="width:52px"><col style="width:24%"><col style="width:190px"><col style="width:76px"><col style="width:112px"><col><col style="width:104px">';
    th = `${lead}${h("table.shapeScore")}</th>${h("table.r", "n")}</th>${h("table.errorScoreRank", "n")}</th>${h("table.shapeCurve")}${axisHtml(range)}</th>${tail}`;
    body = rows.map((r, i) => `<tr${i ? "" : ' class="top"'}>${rk(i)}${modelCell(r)}${scoreCell(r.shapeScore)}`
      + `<td class="num">${r.pick.r.toFixed(3)}</td>`
      + `<td class="num">${scoreText(r.errorScore)}<span class="rkn">${esc(nth(r.errorRank))}</span></td>`
      + `<td class="sp">${overlay(refSh, shapeCurve(r.pick.curve, range), range, "shape")}</td>${link(r)}</tr>`).join("");
  } else {
    const E = octaveEdges(range);
    const max = Math.ceil(Math.max(...rows.map((r) => r.pick.total), 1) * 2) / 2;
    cols = '<col style="width:52px"><col style="width:22%"><col style="width:170px">' + E.slice(1).map(() => "<col>").join("") + '<col style="width:104px">';
    th = `${lead}${h("table.total")}</th>` + E.slice(0, -1).map((lo, k) => `<th class="c">${hz(lo)}~${hz(E[k + 1])}<small>Hz</small></th>`).join("") + tail;
    body = rows.map((r, i) => `<tr${i ? "" : ' class="top"'}>${rk(i)}${modelCell(r)}<td>${bar(r.pick.total, max, fmt(r.pick.total))}</td>`
      + r.pick.octaves.map((v) => `<td class="o" style="${cellStyle(v)}">${sgn(v)}</td>`).join("") + `${link(r)}</tr>`).join("");
  }
  return `<section class="dbsec">${head}<div class="scroll"><table class="res"><colgroup>${cols}</colgroup><thead><tr>${th}</tr></thead><tbody>${body}</tbody></table></div></section>`;
}
