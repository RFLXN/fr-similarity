// Minimal i18n: typed message keys, {param} interpolation, plural forms, DOM binding.
//
// Adding a language: copy en.ts, translate the values, and register it in LOCALES below.
// The `Messages` type makes the compiler reject a catalog with missing or extra keys.

import en from "./en";
import ko from "./ko";

/** Plural forms, chosen by Intl.PluralRules from the `count` parameter. */
export interface Plural { zero?: string; one?: string; two?: string; few?: string; many?: string; other: string }
type Leaf = string | Plural;

/** The shape of ko.ts with every leaf widened to string-or-plural, so translations may add plural forms. */
type Widen<T> = { [K in keyof T]: T[K] extends string ? Leaf : Widen<T[K]> };
export type Messages = Widen<typeof ko>;

/** Dot paths to every leaf, e.g. "results.tabs.combined". */
type Paths<T, P extends string = ""> = {
  [K in keyof T & string]: T[K] extends string ? `${P}${K}` : Paths<T[K], `${P}${K}.`>;
}[keyof T & string];
export type MessageKey = Paths<typeof ko>;
export type Params = Record<string, string | number>;

export const LOCALES = {
  ko: { name: "한국어", messages: ko as Messages },
  en: { name: "English", messages: en },
} satisfies Record<string, { name: string; messages: Messages }>;
export type Locale = keyof typeof LOCALES;
export const DEFAULT_LOCALE: Locale = "ko";
/** Used when the browser asks for a language we do not have. */
const FALLBACK_LOCALE: Locale = "en";
const STORAGE_KEY = "squig-similar.lang";

const isLocale = (v: unknown): v is Locale => typeof v === "string" && v in LOCALES;

let current: Locale = DEFAULT_LOCALE;
let numberFmt = new Intl.NumberFormat(current);
let pluralRules = new Intl.PluralRules(current);
const listeners = new Set<() => void>();

export const locale = () => current;

/** ?lang= in the URL, then the saved choice, then the browser's languages. */
export function detectLocale(): Locale {
  try {
    const q = new URLSearchParams(location.search).get("lang");
    if (isLocale(q)) return q;
    const saved = localStorage.getItem(STORAGE_KEY);
    if (isLocale(saved)) return saved;
  } catch { /* storage may be blocked */ }
  for (const l of navigator.languages ?? [navigator.language]) {
    const base = l.toLowerCase().split("-")[0];
    if (isLocale(base)) return base;
  }
  return FALLBACK_LOCALE;
}

export function setLocale(l: Locale, persist = false) {
  current = l;
  numberFmt = new Intl.NumberFormat(l);
  pluralRules = new Intl.PluralRules(l);
  if (persist) try { localStorage.setItem(STORAGE_KEY, l); } catch { /* ignore */ }
  if (typeof document !== "undefined") document.documentElement.lang = l;
  listeners.forEach((f) => f());
}

/** Run `f` after every locale change (to re-render dynamic text). */
export function onLocaleChange(f: () => void) { listeners.add(f); return () => listeners.delete(f); }

function lookup(messages: Messages, key: string): Leaf | undefined {
  let node: unknown = messages;
  for (const part of key.split(".")) node = (node as Record<string, unknown> | undefined)?.[part];
  return typeof node === "string" || (node && typeof node === "object" && "other" in node) ? (node as Leaf) : undefined;
}

/** Translate `key` in the active locale (falling back to Korean, then to the key itself). */
export function t(key: MessageKey, params: Params = {}): string {
  const leaf = lookup(LOCALES[current].messages, key) ?? lookup(LOCALES[DEFAULT_LOCALE].messages, key);
  if (leaf === undefined) return key;
  let s: string;
  if (typeof leaf === "string") s = leaf;
  else {
    const count = Number(params.count ?? 0);
    s = (count === 0 && leaf.zero) || leaf[pluralRules.select(count)] || leaf.other;
  }
  return s.replace(/\{(\w+)\}/g, (m, name: string) => {
    const v = params[name];
    return v === undefined ? m : typeof v === "number" ? numberFmt.format(v) : v;
  });
}

/**
 * Fill static markup:
 *   data-i18n="key"                 -> textContent
 *   data-i18n-html="key"            -> innerHTML (only for our own catalog strings)
 *   data-i18n-attr="attr:key;attr:key" -> attributes (placeholder, aria-label, title, content...)
 */
export function applyDom(root: ParentNode = document) {
  for (const el of root.querySelectorAll<HTMLElement>("[data-i18n]")) el.textContent = t(el.dataset.i18n as MessageKey);
  for (const el of root.querySelectorAll<HTMLElement>("[data-i18n-html]")) el.innerHTML = t(el.dataset.i18nHtml as MessageKey);
  for (const el of root.querySelectorAll<HTMLElement>("[data-i18n-attr]")) {
    for (const pair of el.dataset.i18nAttr!.split(";")) {
      const [attr, key] = pair.split(":").map((s) => s.trim());
      if (attr && key) el.setAttribute(attr, t(key as MessageKey));
    }
  }
}
