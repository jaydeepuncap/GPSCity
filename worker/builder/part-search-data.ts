// P10: part-number search on the stored data, for the storefront.
// The search list (RAM's live import, GPS City's own SKUs from the saved links,
// what GPS City sells, staff hides) is kept in memory for up to a minute, so
// each search is a quick scan, not a database read.

import { buildSearchIndex, searchPartNumbers, type SearchEntry } from "../../engine/part-search";
import { KIT_SOLUTION_TYPE } from "../../engine/catalog";
import type { EngineSettings, SaleInfo } from "../../engine/types";
import { getLiveImportId } from "../import/write";
import { ENGINE_SETTINGS_KEY, loadCore, loadPins, loadSales, mergeSettings, setting } from "./engine-data";

const MAX_AGE_MS = 60_000;

interface SearchData {
  importId: string;
  index: ReturnType<typeof buildSearchIndex>;
  info: Map<string, { title: string; kind: "kit" | "part" }>;
  sales: Map<string, SaleInfo>;
  /** Hidden by staff everywhere (a hide for one device doesn't apply to a search) */
  hidden: Set<string>;
  settings: EngineSettings;
  builtAt: number;
}

let cache: SearchData | null = null;
/** For tests: forget the cached list. */
export function clearPartSearchCache() {
  cache = null;
}

async function getSearchData(db: D1Database, now: number): Promise<SearchData | null> {
  const importId = await getLiveImportId(db, "shopify");
  if (!importId) return null;
  if (cache && cache.importId === importId && now - cache.builtAt < MAX_AGE_MS) return cache;
  const [core, sales, pins, settings, gps] = await Promise.all([
    loadCore(db, importId),
    loadSales(db),
    loadPins(db),
    setting<Partial<EngineSettings>>(db, ENGINE_SETTINGS_KEY).then(mergeSettings),
    db
      .prepare(
        `SELECT l.ram_sku AS ram_sku, v.sku AS sku FROM product_links l JOIN shopify_variants v ON v.variant_id = l.variant_id
         WHERE l.ram_sku IS NOT NULL AND v.deleted = 0 AND v.sku IS NOT NULL AND trim(v.sku) <> ''`,
      )
      .all<{ ram_sku: string; sku: string }>(),
  ]);
  const gpsSkus = new Map<string, string[]>();
  for (const r of gps.results) gpsSkus.set(r.ram_sku, [...(gpsSkus.get(r.ram_sku) ?? []), r.sku]);
  const entries: SearchEntry[] = core.map((p) => ({ sku: p.sku, gpsSkus: gpsSkus.get(p.sku) ?? [] }));
  cache = {
    importId,
    index: buildSearchIndex(entries),
    info: new Map(core.map((p) => [p.sku, { title: p.title, kind: p.solutionType === KIT_SOLUTION_TYPE ? "kit" : "part" }])),
    sales,
    hidden: new Set(pins.filter((p) => p.action === "hide" && !p.device).map((p) => p.kitSku)),
    settings,
    builtAt: now,
  };
  return cache;
}

/** Why a part can't be bought online right now ("Call us"), or null when it can. Shared with the cart check. */
function whyCallUs(data: SearchData, sku: string): string | null {
  const s = data.sales.get(sku);
  if (!s || !s.variantIds.length) return `${sku} isn't sold online. Please call us.`;
  if (s.variantIds.length > 1) return `${sku} can't be added online right now. Please call us.`; // linked twice: staff must choose
  if (s.availability === "discontinued") return `${sku} is discontinued. Please call us.`;
  if (s.availability === "special_order" && data.settings.specialOrder === "hide") return `${sku} is special order. Please call us.`;
  if (data.hidden.has(sku)) return `${sku} isn't sold online. Please call us.`;
  return null;
}

/** P11: one part (its exact RAM part number) for the cart, with the same "Call us" rules as search. */
export async function searchPartForCart(
  db: D1Database,
  sku: string,
  now: number = Date.now(),
): Promise<{ ok: true; sku: string; variantId: string } | { ok: false; reason: string }> {
  const data = await getSearchData(db, now);
  if (!data || !data.info.has(sku)) return { ok: false, reason: `${sku} isn't a part number we know. Please call us.` };
  const why = whyCallUs(data, sku);
  return why ? { ok: false, reason: why } : { ok: true, sku, variantId: data.sales.get(sku)!.variantIds[0] };
}

export interface ShopperSearchResult {
  sku: string;
  title: string;
  kind: "kit" | "part";
  match: "exact" | "starts_with";
  /** GPS City sells it (an Active product) and it can go in the cart */
  sold: boolean;
  /** The cart variant when it can be bought; null otherwise */
  variantId: string | null;
  /** e.g. "Special order" */
  labels: string[];
  /** Not sold, discontinued, hidden by staff or linked twice: "Call us" */
  callUs: boolean;
}

export interface ShopperSearch {
  status: "results" | "not_found" | "too_short";
  results: ShopperSearchResult[];
  /** More matches than shown */
  more: boolean;
  /** Nothing found: show "Call us" */
  callUs: boolean;
  message: string | null;
}

export const SEARCH_TOO_SHORT = "Type at least 3 characters of the part number.";
export const SEARCH_NOT_FOUND = "We couldn't find that part number. Call us and we'll help.";

/** Search by part number. Only safe fields: no prices, no GPS City SKUs, no staff reasons. */
export async function searchParts(db: D1Database, query: string, now: number = Date.now()): Promise<ShopperSearch> {
  const data = await getSearchData(db, now);
  const found = data ? searchPartNumbers(data.index, query) : { hits: [], total: 0, tooShort: false };
  if (found.tooShort) return { status: "too_short", results: [], more: false, callUs: false, message: SEARCH_TOO_SHORT };
  if (!data || !found.hits.length) return { status: "not_found", results: [], more: false, callUs: true, message: SEARCH_NOT_FOUND };
  const results = found.hits.map((h): ShopperSearchResult => {
    const info = data.info.get(h.sku)!;
    const s = data.sales.get(h.sku);
    const sold = (s?.variantIds.length ?? 0) > 0;
    const blocked = whyCallUs(data, h.sku) !== null;
    return {
      sku: h.sku,
      title: info.title,
      kind: info.kind,
      match: h.match,
      sold,
      variantId: blocked ? null : s!.variantIds[0],
      labels: !blocked && s!.availability === "special_order" ? ["Special order"] : [],
      callUs: blocked,
    };
  });
  return { status: "results", results, more: found.total > results.length, callUs: false, message: null };
}
