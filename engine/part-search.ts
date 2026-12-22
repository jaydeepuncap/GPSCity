// Rules engine, P10: part-number search. Pure: no Shopify, no database.
//
// Approved rules (Nil, P10):
//  - Capitals, spaces and dashes are ignored ("acme b 166" = "ACME-B-166").
//  - Exact matches first, then "starts with". At most 10 results.
//  - If nothing matches, a final "U" is ignored on both sides and it tries again
//    (RAM adds a "U" to many part numbers).
//  - At least 3 characters (after tidying).
//  - GPS City's own SKU finds the RAM part through the saved link (search only:
//    results always show RAM's part number).

export const SEARCH_MIN_CHARS = 3;
export const SEARCH_MAX_RESULTS = 10;

/** Upper case, without spaces or dashes (any kind). */
export function normalisePartNumber(s: string): string {
  return s.toUpperCase().replace(/[\s\-‐‑‒–—―]+/g, "");
}
const dropFinalU = (s: string) => (s.endsWith("U") ? s.slice(0, -1) : s);

export interface SearchEntry {
  /** RAM's part number */
  sku: string;
  /** GPS City's own SKUs linked to it (search only) */
  gpsSkus: string[];
}

export interface SearchHit {
  sku: string;
  match: "exact" | "starts_with";
  /** Found by GPS City's own SKU rather than RAM's */
  byGpsSku: boolean;
  /** Found only after ignoring a final "U" */
  ignoredFinalU: boolean;
}

export interface SearchOutcome {
  hits: SearchHit[];
  /** Every match, before the limit */
  total: number;
  tooShort: boolean;
}

interface Indexed {
  sku: string;
  keys: Array<{ key: string; gps: boolean }>;
}

/** Prepare the entries once (tidied keys), so each search is a plain scan. */
export function buildSearchIndex(entries: SearchEntry[]): Indexed[] {
  return entries.map((e) => ({
    sku: e.sku,
    keys: [{ key: normalisePartNumber(e.sku), gps: false }, ...e.gpsSkus.map((g) => ({ key: normalisePartNumber(g), gps: true }))].filter((k) => k.key),
  }));
}

function scan(index: Indexed[], q: string, tidy: (s: string) => string, ignoredFinalU: boolean): SearchHit[] {
  const hits: SearchHit[] = [];
  for (const e of index) {
    let best: SearchHit | null = null;
    for (const k of e.keys) {
      const key = tidy(k.key);
      const match = key === q ? "exact" : key.startsWith(q) ? "starts_with" : null;
      if (!match) continue;
      const hit: SearchHit = { sku: e.sku, match, byGpsSku: k.gps, ignoredFinalU };
      // RAM's own number beats GPS City's; an exact match beats "starts with".
      if (!best || (best.match !== "exact" && match === "exact") || (best.match === match && best.byGpsSku && !k.gps)) best = hit;
    }
    if (best) hits.push(best);
  }
  // Exact first; RAM's number before GPS City's; shorter part numbers first; then A–Z, so the order never changes.
  const rank = (h: SearchHit) => (h.match === "exact" ? 0 : 2) + (h.byGpsSku ? 1 : 0);
  return hits.sort((a, b) => rank(a) - rank(b) || a.sku.length - b.sku.length || (a.sku < b.sku ? -1 : a.sku > b.sku ? 1 : 0));
}

export function searchPartNumbers(index: Indexed[], query: string, limit = SEARCH_MAX_RESULTS): SearchOutcome {
  const q = normalisePartNumber(query);
  if (q.length < SEARCH_MIN_CHARS) return { hits: [], total: 0, tooShort: true };
  let hits = scan(index, q, (s) => s, false);
  if (!hits.length && dropFinalU(q).length >= SEARCH_MIN_CHARS) hits = scan(index, dropFinalU(q), dropFinalU, true);
  return { hits: hits.slice(0, limit), total: hits.length, tooShort: false };
}
