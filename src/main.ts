import "./styles.css";
import * as cache from "./core/cache";
import { DbInfo, PhoneEntry, SearchHit, comparableFiles, defaultReferenceFile, search } from "./core/catalog";
import { Catalog, Progress, loadCatalog, loadSites } from "./core/data";
import { AppError } from "./core/errors";
import { AbortError } from "./core/net";
import { DEFAULT_SETTINGS, DbResult, Settings, analyzeDownloaded, candidatesFor, downloadDb, filesFor, rerank } from "./core/pipeline";
import { renderPng } from "./ui/exportPng";
import { applyDom, detectLocale, onLocaleChange, setLocale, t } from "./i18n";
import { hydrateIcons } from "./ui/icons";
import { initLangMenu } from "./ui/langMenu";
import { Theme, onThemeChange, setTheme, theme } from "./ui/theme";
import { View, dbUrlLabel, esc, renderDb, viewNote } from "./ui/views";

setLocale(detectLocale());
applyDom();
hydrateIcons();

{
  type Stage = "search" | "dbs" | "download" | "analyze" | "results";
  const ORDER: Stage[] = ["search", "dbs", "download", "analyze", "results"];
  /** History depth of each stage: search=0, dbs=1, the run (download/analyze/results) shares one entry. */
  const depth = (s: Stage) => Math.min(ORDER.indexOf(s), 2);

  const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
  const el = {
    stepper: $("stepper"), topProg: $("topprog"), home: $<HTMLAnchorElement>("home"),
    status: $("catalog-status"), q: $<HTMLInputElement>("q"), types: $("type-filter"), hits: $("hits"),
    dbsTitle: $("dbs-title"), dbsHint: $("dbs-hint"), dblist: $("dblist"), run: $<HTMLButtonElement>("run"), runHint: $("run-hint"),
    dlGauge: $("dl-gauge"), dlRows: $("dl-rows"), cancel: $<HTMLButtonElement>("cancel"),
    anGauge: $("an-gauge"), anRows: $("an-rows"),
    resTitle: $("res-title"), tabs: $("tabs"), weight: $<HTMLInputElement>("weight"), weightOut: $("weight-out"),
    topn: $<HTMLSelectElement>("topn"), range: $<HTMLSelectElement>("range"), png: $<HTMLButtonElement>("png"), pngLabel: $("png-label"),
    note: $("view-note"), results: $("results"), cacheInfo: $("cache-info"), refresh: $<HTMLButtonElement>("refresh"), clear: $<HTMLButtonElement>("clear"),
    theme: $("theme"),
  };

  interface DbRow { entry: PhoneEntry; db: DbInfo; refFile: string; checked: boolean }
  const state = {
    stage: "search" as Stage,
    catalog: null as Catalog | null,
    dbs: [] as DbInfo[],
    byDb: new Map<string, PhoneEntry[]>(),
    dbById: new Map<string, DbInfo>(),
    type: "all",
    hits: [] as SearchHit[],
    active: -1,
    hit: null as SearchHit | null,
    rows: [] as DbRow[],
    results: [] as DbResult[],
    view: "combined" as View,
    settings: { ...DEFAULT_SETTINGS } as Settings,
    abort: null as AbortController | null,
  };
  const label = () => state.hit?.label ?? "";
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  /** Error text for the user: our own codes are translated, anything else is shown as is. */
  const errText = (e: unknown) => (e instanceof AppError ? t(`errors.${e.code}`) : String((e as Error)?.message || e));

  // ------------------------------------------------------------ stage switching + history

  function show(stage: Stage, mode: "push" | "replace" | "none") {
    state.stage = stage;
    for (const s of document.querySelectorAll<HTMLElement>(".stage")) s.hidden = s.dataset.stage !== stage;
    const i = ORDER.indexOf(stage);
    for (const li of el.stepper.querySelectorAll("li")) {
      const k = ORDER.indexOf(li.dataset.step as Stage);
      li.className = k < i ? "done" : k === i ? "now" : "";
      if (k === i) li.setAttribute("aria-current", "step"); else li.removeAttribute("aria-current");
    }
    // download/analyze start empty and are filled by their gauge (see Gauge.draw)
    setTopProgress(stage, stage === "download" || stage === "analyze" ? 0 : 1);
    const url = stage === "search" ? location.pathname + location.search : "#" + encodeURIComponent(label());
    if (mode === "push") history.pushState({ stage }, "", url);
    if (mode === "replace") history.replaceState({ stage }, "", url);
    window.scrollTo(0, 0);
    if (stage === "search") setTimeout(() => el.q.focus(), 50);
  }

  /** Thin bar under the top bar: each step is 1/5 of the width, `within` is how far into this step. */
  function setTopProgress(stage: Stage, within: number) {
    el.topProg.style.width = `${((ORDER.indexOf(stage) + within) / ORDER.length) * 100}%`;
  }

  /** Navigate back to an earlier stage through the browser history, so the Back button stays consistent. */
  function goBack(to: Stage) {
    const steps = depth(to) - depth(state.stage);
    if (steps < 0) history.go(steps);
  }

  window.addEventListener("popstate", (ev) => {
    state.abort?.abort();
    state.abort = null; // the cancelled run notices via its own signal; a new run may start right away
    let s = ((ev.state as { stage?: Stage } | null)?.stage ?? "search") as Stage;
    if (s === "download" || s === "analyze") s = "dbs";
    if (s === "results" && !state.results.length) s = "dbs";
    if (s === "dbs" && !state.hit) s = "search";
    show(s, "none");
  });
  for (const b of document.querySelectorAll<HTMLButtonElement>("[data-go]")) b.addEventListener("click", () => goBack(b.dataset.go as Stage));
  el.home.addEventListener("click", (ev) => { ev.preventDefault(); if (state.stage !== "search") goBack("search"); });

  // ------------------------------------------------------------ 1. catalog + search

  const meter = (p: Progress) => `<span class="meter"><i style="width:${p.total ? ((p.done / p.total) * 100).toFixed(1) : 0}%"></i></span>`;

  /** Catalog status line. Kept as a function so a language switch can redraw it. */
  let statusHtml = () => "";
  const setStatus = (f: () => string) => { statusHtml = f; el.status.innerHTML = f(); };

  async function loadAll(force = false) {
    el.q.disabled = true;
    setStatus(() => esc(t("catalog.loadingSites")));
    try {
      const dbs = await loadSites(undefined, force);
      const cat = await loadCatalog(dbs, (p) => {
        setStatus(() => esc(t("catalog.loadingBooks", { done: p.done, total: p.total, cached: p.cached })) + meter(p));
      }, undefined, force);
      state.catalog = cat;
      state.byDb = new Map();
      for (const e of cat.entries) { const l = state.byDb.get(e.db) ?? []; l.push(e); state.byDb.set(e.db, l); }
      state.dbById = new Map(dbs.map((d) => [d.id, d]));
      state.dbs = dbs;
      setStatus(() => esc(t("catalog.ready", { dbs: dbs.length - cat.failed.length, entries: cat.entries.length })
        + (cat.failed.length ? t("catalog.readyFailed", { count: cat.failed.length }) : "")));
      renderTypes();
      el.q.disabled = false;
      const fromHash = pendingHash;
      pendingHash = "";
      if (fromHash) {
        el.q.value = fromHash;
        runSearch(false);
        const exact = state.hits.find((h) => h.label === fromHash) ?? state.hits[0];
        if (exact) selectHit(exact);
      } else if (state.stage === "search") el.q.focus();
    } catch (e) {
      setStatus(() => `<span class="err">${esc(errText(e))}</span> ${esc(t("catalog.failed", { refresh: t("footer.refresh") }))}`);
    }
    void showCacheInfo();
  }

  function renderTypes() {
    const types = ["all", ...new Set(state.dbs.map((d) => d.type))];
    el.types.innerHTML = types.map((ty) => `<button type="button" data-type="${esc(ty)}" aria-pressed="${ty === state.type}">${esc(ty === "all" ? t("search.allTypes") : ty)}</button>`).join("");
  }
  el.types.addEventListener("click", (ev) => {
    const b = (ev.target as HTMLElement).closest("button");
    if (!b) return;
    state.type = b.dataset.type!;
    for (const x of el.types.querySelectorAll("button")) x.setAttribute("aria-pressed", String(x === b));
    runSearch();
    el.q.focus();
  });

  function setOpen(open: boolean) {
    el.hits.hidden = !open;
    el.q.setAttribute("aria-expanded", String(open));
  }

  function runSearch(open = true) {
    if (!state.catalog) return;
    const entries = state.type === "all" ? state.catalog.entries : state.catalog.entries.filter((e) => state.dbById.get(e.db)?.type === state.type);
    state.hits = search(entries, el.q.value, 40);
    state.active = state.hits.length ? 0 : -1;
    if (el.q.value.trim().length < 2) { setOpen(false); return; }
    el.hits.innerHTML = state.hits.length
      ? state.hits.map((h, i) => {
          const dbs = new Set(h.entries.map((e) => e.db));
          const types = [...new Set(h.entries.map((e) => state.dbById.get(e.db)?.type))].join(", ");
          return `<li role="option" id="hit${i}" aria-selected="${i === state.active}"><button type="button" tabindex="-1" data-i="${i}"><b>${esc(h.label)}</b><span class="meta">${esc(t("search.hitMeta", { count: dbs.size, types }))}</span></button></li>`;
        }).join("")
      : `<li class="none">${esc(t("search.noMatch"))}</li>`;
    setOpen(open);
  }
  function moveActive(d: number) {
    if (!state.hits.length) return;
    state.active = (state.active + d + state.hits.length) % state.hits.length;
    for (const li of el.hits.querySelectorAll("li[role=option]")) li.setAttribute("aria-selected", String(li.id === `hit${state.active}`));
    el.hits.querySelector(`#hit${state.active}`)?.scrollIntoView({ block: "nearest" });
    el.q.setAttribute("aria-activedescendant", `hit${state.active}`);
  }
  let searchTimer = 0;
  el.q.addEventListener("input", () => { clearTimeout(searchTimer); searchTimer = window.setTimeout(runSearch, 100); });
  el.q.addEventListener("focus", () => { if (el.q.value.trim().length >= 2) runSearch(); });
  el.q.addEventListener("keydown", (ev) => {
    if (ev.key === "ArrowDown") { ev.preventDefault(); if (el.hits.hidden) runSearch(); else moveActive(1); }
    else if (ev.key === "ArrowUp") { ev.preventDefault(); moveActive(-1); }
    else if (ev.key === "Enter") { ev.preventDefault(); clearTimeout(searchTimer); if (el.hits.hidden) runSearch(); const h = state.hits[Math.max(0, state.active)]; if (h) selectHit(h); }
    else if (ev.key === "Escape") setOpen(false);
  });
  el.hits.addEventListener("mousedown", (ev) => ev.preventDefault()); // keep focus in the input
  el.hits.addEventListener("click", (ev) => {
    const b = (ev.target as HTMLElement).closest("button");
    if (b?.dataset.i != null) selectHit(state.hits[Number(b.dataset.i)]);
  });
  document.addEventListener("click", (ev) => { if (!(ev.target as HTMLElement).closest(".searchbox")) setOpen(false); });

  // ------------------------------------------------------------ 2. DB selection

  function selectHit(h: SearchHit) {
    setOpen(false);
    state.hit = h;
    state.results = [];
    state.rows = h.entries
      .map((entry) => ({ entry, db: state.dbById.get(entry.db)!, refFile: defaultReferenceFile(entry.files), checked: true }))
      .filter((r) => r.db)
      .sort((a, b) => a.db.type.localeCompare(b.db.type) || a.db.site.localeCompare(b.db.site));
    el.dbsTitle.textContent = h.label;
    renderDbList();
    show("dbs", "push");
  }

  function renderDbList() {
    el.dbsHint.textContent = t("dbs.hint", { count: state.rows.length });
    el.dblist.innerHTML = state.rows.map((r, i) => {
      const files = [...new Set([...comparableFiles(r.entry.files), ...r.entry.files])];
      const models = state.byDb.get(r.db.id)?.length ?? 0;
      const ref = files.length > 1
        ? `<div class="ref"><label for="ref${i}">${esc(t("dbs.refFile"))}</label><select id="ref${i}" data-i="${i}">${files.map((f) => `<option${f === r.refFile ? " selected" : ""}>${esc(f)}</option>`).join("")}</select></div>`
        : "";
      return `<li class="${r.checked ? "" : "off"}"><input type="checkbox" id="db${i}" data-i="${i}" ${r.checked ? "checked" : ""}>` +
        `<label for="db${i}"><span class="name">${esc(r.db.site)}</span> <small class="hint">${esc(r.db.type)}</small><span class="u">${esc(dbUrlLabel(r.db))}</span></label>` +
        `<span class="cnt">${esc(t("dbs.models", { count: models }))}</span>${ref}</li>`;
    }).join("");
    updateRunButton();
  }
  el.dblist.addEventListener("change", (ev) => {
    const tgt = ev.target as HTMLInputElement | HTMLSelectElement;
    const i = Number(tgt.dataset.i);
    if (Number.isNaN(i)) return;
    if (tgt instanceof HTMLInputElement) { state.rows[i].checked = tgt.checked; tgt.closest("li")!.classList.toggle("off", !tgt.checked); }
    else state.rows[i].refFile = tgt.value;
    updateRunButton();
  });
  function updateRunButton() {
    const chosen = state.rows.filter((r) => r.checked);
    const files = chosen.reduce((s, r) => s + filesFor(r, state.byDb.get(r.db.id) ?? []).length, 0);
    el.run.disabled = !chosen.length;
    el.runHint.textContent = chosen.length ? t("dbs.runHint", { count: chosen.length, files }) : t("dbs.runHintNone");
  }

  // ------------------------------------------------------------ 3-4. download, then analysis

  /**
   * Big progress gauge. The shown value eases toward the real one at no more than
   * 100% per `fullMs`, so a fast (cached) run still visibly fills instead of jumping to 100%.
   * Driven by setTimeout rather than rAF so it keeps moving while the tab is in the background.
   */
  class Gauge {
    private shown = 0;
    private target = 0;
    private timer = 0;
    private last = 0;
    private start = 0;
    private waiters: (() => void)[] = [];
    /** shown: the gauge's eased value. ramp: 0..1 over the first fullMs, a cap for per-row bars. */
    onDraw: ((shown: number, ramp: number) => void) | null = null;
    constructor(private g: HTMLElement, private fullMs: number, private stage: Stage) {}
    reset() {
      clearTimeout(this.timer);
      this.timer = 0;
      this.shown = this.target = 0;
      this.start = performance.now();
      this.onDraw = null;
      this.g.querySelector(".sub")!.textContent = "";
      this.draw();
      this.flush();
    }
    set(done: number, total: number) {
      this.target = total ? Math.min(1, done / total) : 1;
      if (this.timer) return;
      if (this.busy()) { this.last = performance.now(); this.tick(); }
      else this.draw(); // already caught up: still let onDraw reflect newly finished work
    }
    /** Resolves once the shown value has caught up with the target. */
    settled() { return this.shown >= this.target ? Promise.resolve() : new Promise<void>((r) => this.waiters.push(r)); }
    private ramp() { return Math.min(1, (performance.now() - this.start) / this.fullMs); }
    private busy() { return this.shown < this.target || this.ramp() < 1; }
    private tick() {
      this.timer = window.setTimeout(() => {
        const now = performance.now();
        this.shown = Math.min(this.target, this.shown + (now - this.last) / this.fullMs);
        this.last = now;
        this.draw();
        if (this.shown >= this.target) this.flush();
        if (this.busy()) this.tick(); else this.timer = 0;
      }, 16);
    }
    private flush() { const w = this.waiters; this.waiters = []; w.forEach((f) => f()); }
    private draw() {
      this.g.querySelector(".pct")!.textContent = `${Math.floor(this.shown * 100)}%`;
      (this.g.querySelector(".track i") as HTMLElement).style.width = `${this.shown * 100}%`;
      this.onDraw?.(this.shown, this.ramp());
      if (state.stage === this.stage) setTopProgress(this.stage, this.shown);
    }
  }
  const dlGauge = new Gauge(el.dlGauge, 600, "download");
  const anGauge = new Gauge(el.anGauge, 1200, "analyze");
  function rowsHtml(prefix: string, rows: DbRow[]) {
    return rows.map((r, i) => `<div class="prow" id="${prefix}${i}"><b>${esc(r.db.site)} <small>${esc(r.db.type)}</small></b><span class="pbar"><i></i></span><span class="pn">${esc(t("progress.waiting"))}</span></div>`).join("");
  }
  function setRow(id: string, frac: number | null, msg: string, cls = "") {
    const row = $(id);
    if (!row) return;
    row.className = "prow " + cls;
    if (frac != null) (row.querySelector(".pbar i") as HTMLElement).style.width = `${Math.min(100, frac * 100)}%`;
    row.querySelector(".pn")!.textContent = msg;
  }

  el.run.addEventListener("click", async () => {
    const chosen = state.rows.filter((r) => r.checked);
    if (!chosen.length || state.abort) return;
    const ctrl = new AbortController();
    state.abort = ctrl;
    const signal = ctrl.signal;
    const release = () => { if (state.abort === ctrl) state.abort = null; }; // a later run may own state.abort by now

    // download
    show("download", "push");
    el.dlRows.innerHTML = rowsHtml("dl", chosen);
    const totals = chosen.map((r) => filesFor(r, state.byDb.get(r.db.id) ?? []).length);
    const done = totals.map(() => 0), cached = totals.map(() => 0);
    const total = totals.reduce((a, b) => a + b, 0);
    // Rows ease in over the first moments (never ahead of the real progress) and the caption follows
    // the gauge, so a cached run fills visibly instead of showing "완료" under a still-empty gauge.
    // Final row text is a function so it follows a language switch made while the row is shown.
    const final: ({ msg: () => string; cls: string } | null)[] = totals.map(() => null);
    const dlSub = el.dlGauge.querySelector(".sub")!;
    dlGauge.reset();
    dlGauge.onDraw = (shown, ramp) => {
      chosen.forEach((_, i) => {
        const d = Math.min(done[i], Math.round(ramp * totals[i]));
        const f = final[i];
        if (f && d >= totals[i]) setRow(`dl${i}`, 1, f.msg(), f.cls);
        else setRow(`dl${i}`, totals[i] ? d / totals[i] : 0, d ? t("download.row", { done: d, total: totals[i] }) : t("progress.waiting"));
      });
      const d = Math.round(shown * total), c = Math.min(d, cached.reduce((a, b) => a + b, 0));
      dlSub.textContent = t("download.sub", { done: d, total, cached: c });
    };
    const updateDl = () => dlGauge.set(done.reduce((a, b) => a + b, 0), total);
    updateDl();
    let downloaded: DbResult[];
    try {
      downloaded = await Promise.all(chosen.map(async (r, i) => {
        try {
          const res = await downloadDb({ db: r.db, entry: r.entry, refFile: r.refFile }, state.byDb.get(r.db.id) ?? [], (p) => {
            done[i] = p.done; cached[i] = p.cached; updateDl();
          }, signal);
          final[i] = res.error ? { msg: () => t(`errors.${res.error!}`), cls: "err" } : { msg: () => (res.missing ? t("download.doneMissing", { count: res.missing }) : t("download.done")), cls: "done" };
          done[i] = totals[i]; updateDl();
          return res;
        } catch (e) {
          if (e instanceof AbortError || signal.aborted) throw e;
          final[i] = { msg: () => t("download.failed"), cls: "err" };
          done[i] = totals[i]; updateDl();
          return { target: { db: r.db, entry: r.entry, refFile: r.refFile }, missing: 0, error: "fetchFailed" } satisfies DbResult;
        }
      }));
    } catch (e) {
      release();
      if (!(e instanceof AbortError) && !signal.aborted) throw e;
      void showCacheInfo();
      return; // cancelled: popstate (or the cancel button) already moved back to the DB list
    }
    void showCacheInfo();
    await dlGauge.settled();
    await sleep(400);
    if (signal.aborted) { release(); return; }

    // analysis
    show("analyze", "replace");
    el.anRows.innerHTML = rowsHtml("an", chosen);
    const work = downloaded.map((r) => (r.curves ? candidatesFor(state.byDb.get(r.target.db.id) ?? [], r.target.entry).length : 0));
    const workTotal = Math.max(1, work.reduce((a, b) => a + b, 0));
    let workDone = 0;
    anGauge.reset();
    // Rows follow the gauge's shown value, so the gauge and the rows always agree.
    const starts = work.map((_, i) => work.slice(0, i).reduce((a, b) => a + b, 0));
    const finished: (DbResult | null)[] = downloaded.map(() => null);
    const anSub = el.anGauge.querySelector(".sub")!;
    anGauge.onDraw = (shown) => {
      const at = Math.round(shown * workTotal);
      downloaded.forEach((r, i) => {
        if (!r.curves) return;
        const d = Math.max(0, Math.min(work[i], at - starts[i]));
        const res = finished[i];
        if (d >= work[i] && res) setRow(`an${i}`, 1, t("analyze.rowDone", { count: res.rankings?.compared ?? 0 }), "done");
        else setRow(`an${i}`, work[i] ? d / work[i] : 0, d ? t("analyze.row", { done: d, total: work[i] }) : t("progress.waiting"));
        if (d > 0 && d < work[i]) anSub.textContent = t("analyze.sub", { db: r.target.db.site, done: at, total: workTotal });
      });
      if (shown >= 1) anSub.textContent = t("analyze.finished", { count: workTotal });
    };
    const results: DbResult[] = [];
    for (const [i, r] of downloaded.entries()) {
      if (signal.aborted) { release(); return; }
      if (!r.curves) { setRow(`an${i}`, 1, t("analyze.rowSkipped"), "err"); results.push(r); continue; }
      const res = await analyzeDownloaded(r, state.byDb.get(r.target.db.id) ?? [], state.settings, (d) => anGauge.set(workDone + d, workTotal));
      workDone += work[i];
      finished[i] = res;
      results.push(res);
    }
    anGauge.set(workTotal, workTotal);
    await anGauge.settled();
    await sleep(500); // let the finished gauge register
    release();
    if (signal.aborted) return;

    // results
    state.results = results;
    renderResults();
    show("results", "replace");
  });
  el.cancel.addEventListener("click", () => { state.abort?.abort(); goBack("dbs"); });

  // ------------------------------------------------------------ 5. results

  function renderResults() {
    el.resTitle.textContent = t("results.title", { label: label() });
    el.note.textContent = viewNote(state.view, state.settings);
    el.results.innerHTML = state.results.map((r, i) => renderDb(r, state.view, state.settings.range, state.settings.topN, label(), i)).join("");
    el.png.disabled = !state.results.some((r) => r.rankings);
  }
  function applySettings() {
    state.results = state.results.map((r) => (r.curves ? rerank(r, state.byDb.get(r.target.db.id) ?? [], state.settings) : r));
    renderResults();
  }
  el.tabs.addEventListener("click", (ev) => {
    const b = (ev.target as HTMLElement).closest("button");
    if (!b) return;
    state.view = b.dataset.view as View;
    for (const x of el.tabs.querySelectorAll("button")) x.setAttribute("aria-selected", String(x === b));
    renderResults();
  });
  el.weight.addEventListener("input", () => {
    const w = Number(el.weight.value);
    el.weightOut.textContent = `${w} : ${100 - w}`;
    state.settings.weightDb = w / 100;
  });
  el.weight.addEventListener("change", applySettings);
  el.topn.addEventListener("change", () => { state.settings.topN = Number(el.topn.value); renderResults(); });
  el.range.addEventListener("change", () => { state.settings.range = { lo: 20, hi: Number(el.range.value) }; applySettings(); });

  // ------------------------------------------------------------ 6. PNG

  /** Render and open the preview: every DB (scope null) or just state.results[scope]. */
  async function exportPng(scope: number | null, btn: HTMLButtonElement) {
    btn.disabled = true;
    btn.setAttribute("aria-busy", "true");
    if (scope === null) el.pngLabel.textContent = t("results.pngBusy");
    try {
      pngScope = scope;
      pngTheme = theme();
      await openPng(await buildPng(pngTheme), pngName());
    } catch (e) {
      el.note.innerHTML = `<span class="err">${esc(t("results.pngFailed", { error: errText(e) }))}</span>`;
    } finally {
      if (scope === null) el.pngLabel.textContent = t("results.png");
      btn.removeAttribute("aria-busy");
      btn.disabled = false;
    }
  }
  el.png.addEventListener("click", () => void exportPng(null, el.png));
  // Per-DB buttons live in the re-rendered tables, so listen on the container.
  el.results.addEventListener("click", (ev) => {
    const b = (ev.target as HTMLElement).closest<HTMLButtonElement>("button[data-png-db]");
    if (b && !b.disabled) void exportPng(Number(b.dataset.pngDb), b);
  });

  // PNG preview dialog: show the rendered image first, then let the user copy or save it.
  const dlg = {
    root: $<HTMLDialogElement>("png-dialog"), img: $<HTMLImageElement>("png-img"), meta: $("png-dlg-meta"), msg: $("png-msg"),
    copy: $<HTMLButtonElement>("png-copy"), save: $<HTMLButtonElement>("png-save"), close: $<HTMLButtonElement>("png-close"),
    body: document.querySelector<HTMLElement>("#png-dialog .dlgbody")!,
  };
  let png: { blob: Blob; url: string; name: string; w: number; h: number } | null = null;
  /** Theme of the image in the dialog; starts as the site's theme and can be switched there. */
  let pngTheme: Theme = "light";
  /** Which results the dialog image covers: null = all DBs, else one index into state.results. */
  let pngScope: number | null = null;
  const pngResults = () => (pngScope === null ? state.results : [state.results[pngScope]]);
  const buildPng = (theme: Theme) =>
    renderPng(pngResults(), state.view, state.settings.range, state.settings.topN, state.settings.weightDb, label(), theme);
  const pngName = () => {
    const slug = label().replace(/[^\p{L}\p{N}]+/gu, "_").replace(/^_|_$/g, "");
    const db = pngScope === null ? "" : "_" + state.results[pngScope].target.db.site.replace(/[^\p{L}\p{N}]+/gu, "_").replace(/^_|_$/g, "");
    return `${slug}_FR_similarity_${state.view}${db}${pngTheme === "dark" ? "_dark" : ""}.png`;
  };
  const themeBtns = [...document.querySelectorAll<HTMLButtonElement>("#png-theme button")];
  const canCopy = () => typeof ClipboardItem !== "undefined" && !!navigator.clipboard?.write;
  const sizeText = (b: number) => (b >= 1048576 ? `${(b / 1048576).toFixed(1)}MB` : `${Math.round(b / 1024)}KB`);

  function renderPngMeta() {
    if (!png) return;
    dlg.meta.textContent = t("png.dialog.meta", { name: png.name, width: png.w, height: png.h, size: sizeText(png.blob.size) });
    dlg.img.alt = t("results.title", { label: label() });
  }
  function setPngMsg(text: string, ok = false) { dlg.msg.textContent = text; dlg.msg.classList.toggle("ok", ok); }

  async function openPng(blob: Blob, name: string) {
    if (png) URL.revokeObjectURL(png.url);
    const url = URL.createObjectURL(blob);
    dlg.img.src = url;
    await dlg.img.decode().catch(() => undefined);
    png = { blob, url, name, w: dlg.img.naturalWidth, h: dlg.img.naturalHeight };
    renderPngMeta();
    setPngMsg("");
    dlg.copy.hidden = !canCopy();
    for (const b of themeBtns) b.setAttribute("aria-pressed", String(b.dataset.pngTheme === pngTheme));
    if (!dlg.root.open) {
      dlg.body.scrollTop = 0;
      dlg.root.showModal();
      dlg.save.focus();
    }
  }
  // Re-render the open image in the other theme; the site's theme is not touched.
  for (const b of themeBtns) b.addEventListener("click", async () => {
    const next = b.dataset.pngTheme as Theme;
    if (!png || next === pngTheme) return;
    themeBtns.forEach((x) => (x.disabled = true));
    try {
      pngTheme = next;
      await openPng(await buildPng(next), pngName());
    } catch (e) {
      setPngMsg(t("results.pngFailed", { error: errText(e) }));
    } finally {
      themeBtns.forEach((x) => (x.disabled = false));
    }
  });
  dlg.root.addEventListener("close", () => {
    if (png) URL.revokeObjectURL(png.url);
    png = null;
    dlg.img.removeAttribute("src");
    el.png.focus();
  });
  dlg.close.addEventListener("click", () => dlg.root.close());
  // A click on the backdrop lands on the <dialog> element itself.
  dlg.root.addEventListener("click", (ev) => { if (ev.target === dlg.root) dlg.root.close(); });
  dlg.copy.addEventListener("click", async () => {
    if (!png) return;
    dlg.copy.disabled = true;
    try {
      await navigator.clipboard.write([new ClipboardItem({ "image/png": png.blob })]);
      setPngMsg(t("png.dialog.copied"), true);
    } catch {
      setPngMsg(t("png.dialog.copyFailed"));
    } finally {
      dlg.copy.disabled = false;
    }
  });
  dlg.save.addEventListener("click", () => {
    if (!png) return;
    const a = document.createElement("a");
    a.href = png.url; // revoked when the dialog closes, after the download has started
    a.download = png.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
  });

  // ------------------------------------------------------------ cache

  async function showCacheInfo() {
    const [cnt, bytes] = await Promise.all([cache.count(cache.STORES.curves), cache.estimateBytes()]);
    el.cacheInfo.textContent = t("footer.cacheInfo", { count: cnt }) + (bytes ? t("footer.cacheSize", { mb: (bytes / 1048576).toFixed(1) }) : "");
  }
  el.clear.addEventListener("click", async () => {
    if (state.abort) return;
    await cache.clearAll();
    await loadAll(true);
  });
  el.refresh.addEventListener("click", () => { if (!state.abort) void loadAll(true); });

  // ------------------------------------------------------------ language

  const renderLangMenu = initLangMenu();

  // ------------------------------------------------------------ theme

  // Icon-only segmented control in the top bar: light / dark.
  const siteThemeBtns = [...el.theme.querySelectorAll<HTMLButtonElement>("button[data-theme-choice]")];
  const renderThemeSeg = () => {
    const cur = theme();
    for (const b of siteThemeBtns) b.setAttribute("aria-pressed", String(b.dataset.themeChoice === cur));
  };
  renderThemeSeg();
  for (const b of siteThemeBtns) b.addEventListener("click", () => {
    const r = b.getBoundingClientRect();
    setTheme(b.dataset.themeChoice as Theme, { x: r.left + r.width / 2, y: r.top + r.height / 2 });
  });
  onThemeChange(renderThemeSeg);
  onLocaleChange(() => {
    applyDom();
    el.status.innerHTML = statusHtml();
    if (state.catalog) { renderTypes(); if (!el.hits.hidden) runSearch(); }
    if (state.hit) renderDbList();
    if (state.results.length) renderResults();
    renderPngMeta();
    renderThemeSeg();
    renderLangMenu();
    void showCacheInfo();
  });

  // ------------------------------------------------------------ boot

  // A shared #model link opens the DB list on top of a clean search entry, so Back leads to the search.
  let pendingHash = (() => { try { return decodeURIComponent(location.hash.slice(1)); } catch { return ""; } })();
  history.replaceState({ stage: "search" }, "", location.pathname + location.search);
  show("search", "none");
  // Convert entries cached uncompressed by older versions, once the catalog is ready.
  void loadAll().then(() => cache.compactLegacy()).then((n) => { if (n) void showCacheInfo(); });
}
