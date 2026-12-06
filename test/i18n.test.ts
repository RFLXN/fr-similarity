import { afterEach, describe, expect, it } from "vitest";
import { LOCALES, Locale, MessageKey, Plural, setLocale, t } from "../src/i18n";

type Node = string | Plural | { [k: string]: Node };
const isLeaf = (v: Node): v is string | Plural => typeof v === "string" || "other" in v;

function leaves(node: Node, prefix = ""): Map<string, string | Plural> {
  const out = new Map<string, string | Plural>();
  for (const [k, v] of Object.entries(node as Record<string, Node>)) {
    const key = prefix + k;
    if (isLeaf(v)) out.set(key, v);
    else for (const [kk, vv] of leaves(v, key + ".")) out.set(kk, vv);
  }
  return out;
}
const placeholders = (v: string | Plural) =>
  [...new Set((typeof v === "string" ? [v] : Object.values(v)).flatMap((s) => [...(s ?? "").matchAll(/\{(\w+)\}/g)].map((m) => m[1])))].sort();

const ko = leaves(LOCALES.ko.messages as Node);

describe("catalogs", () => {
  for (const l of Object.keys(LOCALES) as Locale[]) {
    it(`${l} has exactly the Korean keys and the same placeholders`, () => {
      const other = leaves(LOCALES[l].messages as Node);
      expect([...other.keys()].sort()).toEqual([...ko.keys()].sort());
      for (const [k, v] of ko) expect(placeholders(other.get(k)!), k).toEqual(placeholders(v));
    });
  }
});

describe("t()", () => {
  afterEach(() => setLocale("ko"));

  it("interpolates and formats numbers for the locale", () => {
    setLocale("ko");
    expect(t("download.sub", { done: 1234, total: 4958, cached: 0 })).toBe("파일 1,234 / 4,958 · 캐시 0");
    expect(t("table.nth", { n: 2 })).toBe("2위");
    setLocale("en");
    expect(t("table.nth", { n: 2 })).toBe("#2");
  });

  it("picks plural forms from count", () => {
    setLocale("en");
    expect(t("dbs.models", { count: 1 })).toBe("1 model");
    expect(t("dbs.models", { count: 140 })).toBe("140 models");
    setLocale("ko");
    expect(t("dbs.models", { count: 1 })).toBe("모델 1개");
  });

  it("leaves unknown placeholders visible and falls back to the key", () => {
    expect(t("results.title")).toBe("{label} FR 유사도");
    expect(t("no.such.key" as MessageKey)).toBe("no.such.key");
  });
});
