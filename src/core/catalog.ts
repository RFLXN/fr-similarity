// squiglink site list, phone books and receiver matching.

export const SITES_URL = "https://squig.link/squigsites.json";

export interface DbInfo {
  id: string;        // stable key, e.g. "aden|/headphones/"
  site: string;      // display name of the reviewer/site
  type: string;      // IEMs, Headphones, 5128, Earbuds
  base: string;      // DB root URL ending with "/"
}

export interface PhoneEntry {
  db: string;        // DbInfo.id
  brand: string;
  name: string;
  files: string[];
}

interface RawSite { username: string; name: string; urlType: string; altDomain?: string; dbs: { type: string; folder: string }[] }

export function parseSites(raw: RawSite[]): DbInfo[] {
  const out: DbInfo[] = [];
  for (const s of raw) {
    const root =
      s.urlType === "root" ? "https://squig.link"
      : s.urlType === "altDomain" ? (s.altDomain ?? "").replace(/\/+$/, "")
      : s.urlType === "subdomain" ? `https://${s.username}.squig.link`
      : `https://squig.link/lab/${s.username}`;
    if (!root) continue;
    for (const d of s.dbs ?? []) {
      const folder = d.folder.startsWith("/") ? d.folder : "/" + d.folder;
      out.push({ id: `${s.username}|${folder}`, site: s.name, type: d.type, base: root + (folder.endsWith("/") ? folder : folder + "/") });
    }
  }
  return out;
}

export const phoneBookUrl = (db: DbInfo) => db.base + "data/phone_book.json";
export const dataUrl = (db: DbInfo, file: string, channel: string) =>
  db.base + "data/" + encodeURIComponent(`${file} ${channel}.txt`);
/** squiglink graph link that overlays the given files. */
export const shareUrl = (db: DbInfo, files: string[]) =>
  db.base + "?share=" + files.map((f) => encodeURIComponent(f.replace(/ /g, "_"))).join(",");

interface RawPhone { name?: string; file?: string | string[] }
interface RawBrand { name?: string; phones?: RawPhone[] }

export function parsePhoneBook(db: string, raw: unknown): PhoneEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: PhoneEntry[] = [];
  for (const b of raw as RawBrand[]) {
    for (const p of b?.phones ?? []) {
      const files = (Array.isArray(p.file) ? p.file : [p.file]).filter((f): f is string => typeof f === "string" && !!f);
      if (!p.name || !files.length) continue;
      out.push({ db, brand: String(b.name ?? "").trim(), name: String(p.name).trim(), files });
    }
  }
  return out;
}

// ---------------------------------------------------------------- matching

export const norm = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]/g, "");
const initials = (s: string) => s.split(/[\s\-_.]+/).filter(Boolean).map((w) => w[0]).join("").toLowerCase();

/** Same brand, allowing initialisms ("DCA" = "Dan Clark Audio") and prefixes ("Sennheiser" vs "Sennheiser Pro"). */
export function sameBrand(a: string, b: string): boolean {
  const na = norm(a), nb = norm(b);
  if (!na || !nb) return na === nb;
  if (na === nb || na.startsWith(nb) || nb.startsWith(na)) return true;
  return initials(a) === nb || initials(b) === na;
}

/** Model name without a repeated brand prefix. */
export function modelKey(e: Pick<PhoneEntry, "brand" | "name">): string {
  let n = norm(e.name);
  const b = norm(e.brand);
  if (b && n.startsWith(b) && n.length > b.length) n = n.slice(b.length);
  return n;
}

export function sameModel(a: PhoneEntry, b: PhoneEntry): boolean {
  return modelKey(a) === modelKey(b) && sameBrand(a.brand, b.brand);
}

export const displayName = (e: Pick<PhoneEntry, "brand" | "name">) => {
  const b = e.brand.trim();
  return b && !norm(e.name).startsWith(norm(b)) ? `${b} ${e.name}` : e.name;
};

export interface SearchHit { key: string; label: string; entries: PhoneEntry[] }

/** Group matching entries across DBs, ranked by how well they match the query. */
export function search(entries: PhoneEntry[], query: string, limit = 30): SearchHit[] {
  const q = norm(query);
  if (q.length < 2) return [];
  const groups: SearchHit[] = [];
  for (const e of entries) {
    const full = norm(displayName(e));
    if (!full.includes(q) && !modelKey(e).includes(q)) continue;
    const g = groups.find((h) => sameModel(h.entries[0], e));
    if (g) g.entries.push(e);
    else groups.push({ key: `${norm(e.brand)}|${modelKey(e)}`, label: displayName(e), entries: [e] });
  }
  const score = (h: SearchHit) => {
    const m = modelKey(h.entries[0]), f = norm(h.label);
    return (m === q || f === q ? 0 : m.startsWith(q) || f.startsWith(q) ? 1 : 2) * 1000 - h.entries.length;
  };
  return groups.sort((a, b) => score(a) - score(b) || a.label.localeCompare(b.label)).slice(0, limit);
}

// ---------------------------------------------------------------- variant rules

/** Files to compare for a candidate model: positional sets use "Average" only; EQ'd files are not measurements. */
export function comparableFiles(files: string[]): string[] {
  const avg = files.filter((f) => / Average$/i.test(f));
  const base = avg.length ? avg : files;
  return base.filter((f) => !/\bEQ\b/i.test(f));
}

/** Default reference file for the target in one DB. */
export function defaultReferenceFile(files: string[]): string {
  return comparableFiles(files)[0] ?? files[0];
}
