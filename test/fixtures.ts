// Test fixture: real aden.squig.link measurements around the Aune AR9000, stored as packed curves
// (see fixtures/aden_ar9000.json "source"). Lets the ranking tests run without network or raw files.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { unpackCurve } from "../src/core/codec";
import { Candidate } from "../src/core/fr";

interface Fixture {
  reference: { label: string; file: string; curve: string };
  candidates: { name: string; variants: { file: string; curve: string }[] }[];
}

const decode = (b64: string) => unpackCurve(Uint8Array.from(Buffer.from(b64, "base64")));

export function loadAdenFixture() {
  const f = JSON.parse(readFileSync(join(__dirname, "fixtures/aden_ar9000.json"), "utf8")) as Fixture;
  const cands: Candidate[] = f.candidates.map((c) => ({ name: c.name, variants: c.variants.map((v) => ({ file: v.file, curve: decode(v.curve) })) }));
  const raw = [f.reference.curve, ...f.candidates.flatMap((c) => c.variants.map((v) => v.curve))];
  return { label: f.reference.label, ref: decode(f.reference.curve), cands, raw };
}
