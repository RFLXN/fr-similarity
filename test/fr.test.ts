import { describe, expect, it } from "vitest";
import { comparableFiles, displayName, parsePhoneBook, parseSites, sameBrand, search, shareUrl } from "../src/core/catalog";
import { GRID, buildCurve, compare, errorScore, grade, octaveEdges, pearson, rank, shapeScore } from "../src/core/fr";
import { loadAdenFixture } from "./fixtures";

const flat = (db = 0) => Float32Array.from(GRID.map(() => db));
const toText = (c: ArrayLike<number>) => GRID.map((f, i) => `${f}\t${c[i]}`).join("\n");

describe("fr math", () => {
  it("ignores level offsets", () => {
    const a = Float32Array.from(GRID.map((f) => Math.sin(Math.log(f))));
    const b = Float32Array.from(a, (v) => v + 7);
    const c = compare(a, b, { lo: 20, hi: 10000 });
    expect(c.total).toBeCloseTo(0, 5);
    expect(c.r).toBeCloseTo(1, 5);
    expect(c.octaves.every((v) => Math.abs(v) < 1e-5)).toBe(true);
  });

  it("reports signed per-octave differences", () => {
    const b = Float32Array.from(GRID.map((f) => (f < 40 ? 3 : 0)));
    const c = compare(flat(), b, { lo: 20, hi: 10000 });
    expect(c.octaves[0]).toBeGreaterThan(2.5);
    expect(c.octaves.slice(1).every((v) => v < 0)).toBe(true);
  });

  it("builds octave edges", () => {
    expect(octaveEdges({ lo: 20, hi: 10000 })).toEqual([20, 40, 80, 160, 320, 640, 1280, 2560, 5120, 10000]);
    expect(octaveEdges({ lo: 20, hi: 20000 }).at(-1)).toBe(20000);
  });

  it("parses and averages channels", () => {
    const c = buildCurve(["* header\n" + toText(flat(80)), toText(flat(90))]);
    expect(c && c[100]).toBeCloseTo(85, 3);
    expect(buildCurve(["<html>not found</html>"])).toBeNull();
  });

  it("pearson handles flat input", () => {
    expect(pearson([1, 1, 1], [1, 2, 3])).toBe(0);
  });

  it("maps errors and correlations onto absolute scores", () => {
    expect(errorScore(0)).toBe(100);
    expect(errorScore(1)).toBeCloseTo(90, 5);
    expect(errorScore(3)).toBeCloseTo(50, 5);
    expect(shapeScore(1)).toBe(100);
    expect(shapeScore(0.5)).toBeCloseTo(50, 5);
    expect(shapeScore(0.8)).toBeCloseTo(71.43, 2);
    expect([grade(85), grade(84.4), grade(69.6), grade(50), grade(49.4)]).toEqual(["same", "close", "close", "similar", "different"]);
  });

  it("weights the extremes at half", () => {
    // the same 3 dB step costs less error below 30 Hz than in the midrange
    const low = compare(flat(), Float32Array.from(GRID.map((f) => (f < 25 ? 3 : 0))), { lo: 20, hi: 10000 });
    const mid = compare(flat(), Float32Array.from(GRID.map((f) => (f > 1000 && f < 1250 ? 3 : 0))), { lo: 20, hi: 10000 });
    expect(low.total).toBeLessThan(mid.total);
  });

  it("ranks error and shape separately, with consistent rank numbers", () => {
    const ref = Float32Array.from(GRID.map((f) => 3 * Math.sin(Math.log(f))));
    const near = Float32Array.from(ref, (v, i) => v + 0.2 * Math.cos(i));
    const scaled = Float32Array.from(ref, (v) => 2.5 * v);
    const far = Float32Array.from(GRID.map((f) => Math.cos(Math.log(f) * 3)));
    const r = rank(ref, [
      { name: "near", variants: [{ file: "near", curve: near }] },
      { name: "scaled", variants: [{ file: "scaled", curve: scaled }] },
      { name: "far", variants: [{ file: "far", curve: far }] },
    ], { lo: 20, hi: 10000 });
    expect(r.error.map((x) => x.name)).toEqual(["near", "far", "scaled"]);
    expect(r.shape.map((x) => x.name)).toEqual(["scaled", "near", "far"]);
    // "scaled" has exactly the reference shape but 2.5x the swings: perfect shape, poor error
    const top = r.shape[0];
    expect(top.shapeScore).toBeCloseTo(100, 6);
    expect(grade(top.errorScore)).toBe("different");
    expect(grade(r.error[0].errorScore)).toBe("same");
    for (const row of r.error) expect(row.errorRank).toBe(r.error.indexOf(row) + 1);
    for (const row of r.shape) expect(row.shapeRank).toBe(r.shape.indexOf(row) + 1);
  });
});

describe("catalog", () => {
  it("builds DB URLs for every site type", () => {
    const dbs = parseSites([
      { username: "aden", name: "aden", urlType: "subdomain", dbs: [{ type: "Headphones", folder: "/headphones/" }] },
      { username: "elrics", name: "elrics", urlType: "labFolder", dbs: [{ type: "Headphones", folder: "/headphones/" }] },
      { username: "crinacle", name: "Hangout", urlType: "altDomain", altDomain: "https://graph.hangout.audio", dbs: [{ type: "IEMs", folder: "/iem/711/" }] },
      { username: "super", name: "Super", urlType: "root", dbs: [{ type: "IEMs", folder: "/" }] },
    ]);
    expect(dbs.map((d) => d.base)).toEqual([
      "https://aden.squig.link/headphones/",
      "https://squig.link/lab/elrics/headphones/",
      "https://graph.hangout.audio/iem/711/",
      "https://squig.link/",
    ]);
    expect(shareUrl(dbs[0], ["Aune AR9000", "ZMF CaldC PerfCal QA"])).toBe("https://aden.squig.link/headphones/?share=Aune_AR9000,ZMF_CaldC_PerfCal_QA");
  });

  it("matches brands loosely", () => {
    expect(sameBrand("DCA", "Dan Clark Audio")).toBe(true);
    expect(sameBrand("Sony", "Sennheiser")).toBe(false);
  });

  it("groups search hits across DBs", () => {
    const a = parsePhoneBook("a", [{ name: "Aune", phones: [{ name: "AR9000", file: "Aune AR9000" }, { name: "AR5000", file: "x" }] }]);
    const b = parsePhoneBook("b", [{ name: "Aune", phones: [{ name: "AR9000", file: ["Aune AR9000 Average", "Aune AR9000 Front"] }] }]);
    const hits = search([...a, ...b], "ar9000");
    expect(hits).toHaveLength(1);
    expect(hits[0].entries.map((e) => e.db)).toEqual(["a", "b"]);
    expect(displayName(hits[0].entries[0])).toBe("Aune AR9000");
  });

  it("applies variant rules", () => {
    expect(comparableFiles(["X Average", "X Front"])).toEqual(["X Average"]);
    expect(comparableFiles(["X", "X EQ"])).toEqual(["X"]);
  });
});

// Cross-check against the numbers produced earlier from the downloaded aden DB, when it is available locally.
describe("aden headphones (fixture of real measurements)", () => {
  it("ranks real measurements", () => {
    const { ref, cands } = loadAdenFixture();
    const r = rank(ref, cands, { lo: 20, hi: 10000 });
    expect(r.compared).toBe(109);
    expect(r.error[0].name).toBe("ZMF Caldera Closed");
    expect(r.error[0].pick.total).toBeCloseTo(1.52, 2);
    expect(r.error[0].errorScore).toBeCloseTo(75.2, 1);
    expect(r.error[1].name).toBe("DCA Aeon Core");
    expect(r.shape[0].name).toBe("Bose Soundtrue Around Ear");
    expect(r.shape[0].pick.r).toBeCloseTo(0.826, 3);
  });
});
