import { describe, expect, it } from "vitest";
import { isPacked, packCurve, packCurveRec, packJson, unpack, unpackCurve } from "../src/core/codec";
import { GRID, buildCurve } from "../src/core/fr";
import { loadAdenFixture } from "./fixtures";

const wavy = Float32Array.from(GRID, (f, i) => 80 + 6 * Math.sin(Math.log(f) * 3) - (f > 8000 ? 10 : 0) + (i % 7) * 0.013);

describe("curve packing", () => {
  it("round-trips within 0.0005 dB and is much smaller than Float32", () => {
    const b = packCurve(wavy);
    const back = unpackCurve(b);
    expect(back.length).toBe(wavy.length);
    let max = 0;
    for (let i = 0; i < wavy.length; i++) max = Math.max(max, Math.abs(back[i] - wavy[i]));
    expect(max).toBeLessThanOrEqual(0.0005 + 1e-5);
    expect(b.length).toBeLessThan(wavy.byteLength / 2);
  });

  it("handles negative levels, steps and large values", () => {
    const c = Float32Array.from([-40.123, -40.1, 0, 130.5, -0.0004, 12, 12, 12, -99.999]);
    const back = unpackCurve(packCurve(c));
    c.forEach((v, i) => expect(back[i]).toBeCloseTo(v, 3));
  });

  it("is lossless for curves from buildCurve (already on the 0.001 dB grid)", () => {
    const text = GRID.map((f) => `${f} ${(75 + 8 * Math.sin(f / 300) + Math.random()).toFixed(4)}`).join("\n");
    const c = buildCurve([text])!;
    expect(Array.from(unpackCurve(packCurve(c)))).toEqual(Array.from(c));
  });

  it("rejects an unknown format byte", () => {
    expect(() => unpackCurve(Uint8Array.from([9, 0]))).toThrow();
  });
});

describe("stored records", () => {
  it("packs and unpacks curve records, including missing files", async () => {
    const p = await packCurveRec({ c: wavy });
    expect(isPacked(p)).toBe(true);
    expect(p.d).toBe(true); // Node has CompressionStream
    const back = await unpack<{ c: Float32Array | null }>(p);
    expect(back.c![100]).toBeCloseTo(wavy[100], 3);
    expect(await unpack(await packCurveRec({ c: null }))).toEqual({ c: null });
  });

  it("packs JSON and shrinks repetitive phone books", async () => {
    const book = Array.from({ length: 300 }, (_, i) => ({ db: "aden", brand: "Brand " + (i % 20), name: "Model " + i, files: ["Model " + i] }));
    const p = await packJson(book);
    expect(p.b!.length).toBeLessThan(JSON.stringify(book).length / 4);
    expect(await unpack(p)).toEqual(book);
  });

  it("passes legacy (uncompressed) values through unchanged", async () => {
    const legacy = { c: wavy };
    expect(isPacked(legacy)).toBe(false);
    expect(await unpack(legacy)).toBe(legacy);
    expect(await unpack([{ kind: "plain", n: 1 }])).toEqual([{ kind: "plain", n: 1 }]);
  });
});

describe("aden headphones (fixture of real measurements)", () => {
  it("re-encodes every real curve to the same bytes", () => {
    const { raw } = loadAdenFixture();
    for (const b64 of raw) {
      const bytes = Uint8Array.from(Buffer.from(b64, "base64"));
      expect(Array.from(packCurve(unpackCurve(bytes)))).toEqual(Array.from(bytes));
    }
  });

  it("stores a real curve in about a quarter of the Float32 size", () => {
    const { raw } = loadAdenFixture();
    const avg = raw.reduce((s, b64) => s + Buffer.from(b64, "base64").length, 0) / raw.length;
    expect(avg).toBeLessThan(GRID.length * 4 / 3); // packed before deflate; deflate shrinks it further
  });
});
