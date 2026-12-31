// P10: part-number search on the stored data, for the storefront.
// Each store's search list (RAM's live import, the store's own SKUs from the saved
// links, what it sells, its staff's hides) is kept in memory for up to a minute, so
// each search is a quick scan, not a database read.

import { buildSearchIndex, searchKits, searchPartNumbers, type SearchEntry } from "../../engine/part-search";
import { buildCatalog } from "../../engine/catalog";
import type { Candidate, CartLine, EngineSettings, Role, SaleInfo } from "../../engine/types";
import { getLiveImportId } from "../import/write";
import { storeSetting } from "../lib/store";
import { ENGINE_SETTINGS_KEY, loadCore, loadCorrections, loadPins, loadSales, mergeSettings } from "./engine-data";
import { storeProducts } from "./store-products";

const MAX_AGE_MS = 60_000;
/** Kits listed for a part; the rest are counted. */
export const SEARCH_MAX_KITS_PER_PART = 5;

type KitPart = { sku: string; title: string | null; roles: Role[] };

interface SearchData {
  importId: string;
  index: ReturnType<typeof buildSearchIndex>;
  /** Everything that can be found. "(Legacy)" products are left out while Settings hides them. */
  info: Map<string, { title: string; kind: "kit" | "part"; parts: KitPart[] }>;
  /** Kits that can be bought: the Builder's own answer */
  offered: Map<string, KitOffer>;
  /** Loose part → the kits (SKUs) in `offered` that contain it, best first */
  usedIn: Map<string, string[]>;
  sales: Map<string, SaleInfo>;
  /** Hidden by staff everywhere (a hide for one device doesn't apply to a search) */
  hidden: Set<string>;
  settings: EngineSettings;
  builtAt: number;
}

interface KitOffer {
  title: string;
  soldAs: "kit" | "parts";
  lines: CartLine[];
  labels: string[];
}
const toOffer = (k: Candidate): KitOffer => ({ title: k.title, soldAs: k.source === "sold_as_kit" ? "kit" : "parts", lines: k.lines, labels: k.labels });

/** Stores whose search list stays in memory (the least recently used one goes). */
const MAX_STORES = 4;
const cache = new Map<string, SearchData>();
function keep(key: string, data: SearchData): SearchData {
  cache.delete(key);
  cache.set(key, data);
  while (cache.size > MAX_STORES) cache.delete(cache.keys().next().value!);
  return data;
}
/** For tests: forget the cached lists. */
export function clearPartSearchCache() {
  cache.clear();
}

async function getSearchData(db: D1Database, shopId: string | null, now: number): Promise<SearchData | null> {
  const importId = await getLiveImportId(db, "shopify");
  if (!importId) return null;
  const key = shopId ?? "";
  const known = cache.get(key);
  if (known && known.importId === importId && now - known.builtAt < MAX_AGE_MS) return keep(key, known);
  const [core, corrections, sales, pins, settings, gps] = await Promise.all([
    loadCore(db, importId),
    loadCorrections(db, shopId),
    loadSales(db, shopId),
    loadPins(db, shopId),
    storeSetting<Partial<EngineSettings>>(db, shopId, ENGINE_SETTINGS_KEY).then(mergeSettings),
    db
      .prepare(
        `SELECT l.ram_sku AS ram_sku, v.sku AS sku FROM product_links l JOIN shopify_variants v ON v.variant_id = l.variant_id
         WHERE l.shop_id = ? AND l.ram_sku IS NOT NULL AND v.deleted = 0 AND v.sku IS NOT NULL AND trim(v.sku) <> ''`,
      )
      .bind(shopId)
      .all<{ ram_sku: string; sku: string }>(),
  ]);
  const gpsSkus = new Map<string, string[]>();
  for (const r of gps.results) gpsSkus.set(r.ram_sku, [...(gpsSkus.get(r.ram_sku) ?? []), r.sku]);
  const catalog = buildCatalog(core, corrections);
  const kits = searchKits(catalog, sales, settings, pins);
  // Left out of the list itself, so a Legacy part can't hide the match that replaced it.
  const shown = [...catalog.parts.values()].filter((p) => !(p.isLegacy && settings.hideLegacy));
  const partsOf = (sku: string): KitPart[] =>
    (catalog.kits.get(sku)?.leaves ?? []).map((s) => ({ sku: s, title: catalog.parts.get(s)?.title ?? null, roles: catalog.parts.get(s)?.roles ?? [] }));
  const entries: SearchEntry[] = shown.map((p) => ({ sku: p.sku, gpsSkus: gpsSkus.get(p.sku) ?? [] }));
  return keep(key, {
    importId,
    index: buildSearchIndex(entries),
    info: new Map(shown.map((p) => [p.sku, { title: p.title, kind: p.isKit ? "kit" : "part", parts: p.isKit ? partsOf(p.sku) : [] }])),
    offered: new Map([...kits.offered].map(([sku, k]) => [sku, toOffer(k)])),
    usedIn: new Map([...kits.byPart].map(([sku, list]) => [sku, list.map((k) => k.sku)])),
    sales,
    hidden: new Set(pins.filter((p) => p.action === "hide" && !p.device).map((p) => p.kitSku)),
    settings,
    builtAt: now,
  });
}

/**
 * Why a part or kit can't be bought online right now ("Call us"), or null when
 * it can. Shared with the cart check. A kit can be bought exactly when the
 * Builder could offer it, as one product or as all its parts.
 */
function whyCallUs(data: SearchData, sku: string): string | null {
  if (data.info.get(sku)?.kind !== "kit") return whyNotSold(data, sku);
  if (data.offered.has(sku)) return null;
  return whyNotSold(data, sku) ?? `${sku} isn't sold online. Please contact us.`;
}

function whyNotSold(data: SearchData, sku: string): string | null {
  const s = data.sales.get(sku);
  if (!s || !s.variantIds.length) return `${sku} isn't sold online. Please contact us.`;
  if (s.variantIds.length > 1) return `${sku} can't be added online right now. Please contact us.`; // linked twice: staff must choose
  if (s.availability === "discontinued") return `${sku} is discontinued. Please contact us.`;
  if (s.availability === "special_order" && data.settings.specialOrder === "hide") return `${sku} is special order. Please contact us.`;
  if (data.hidden.has(sku)) return `${sku} isn't sold online. Please contact us.`;
  return null;
}

/**
 * P11: one search result (its exact RAM part number) for the cart, with the same
 * "Call us" rules as search. A kit sold as its parts gives one line per part.
 */
export async function searchPartForCart(
  db: D1Database,
  shopId: string | null,
  sku: string,
  now: number = Date.now(),
): Promise<{ ok: true; lines: CartLine[]; soldAs: "kit" | "parts" | null } | { ok: false; reason: string }> {
  const data = await getSearchData(db, shopId, now);
  if (!data || !data.info.has(sku)) return { ok: false, reason: `${sku} isn't a part number we know. Please contact us.` };
  const why = whyCallUs(data, sku);
  if (why) return { ok: false, reason: why };
  const kit = data.offered.get(sku);
  return kit ? { ok: true, lines: kit.lines, soldAs: kit.soldAs } : { ok: true, lines: [{ sku, variantId: data.sales.get(sku)!.variantIds[0] }], soldAs: null };
}

export interface ShopperSearchResult {
  sku: string;
  title: string;
  kind: "kit" | "part";
  match: "exact" | "starts_with";
  /** GPS City sells it: an Active product, or a kit whose parts are all sold */
  sold: boolean;
  /** The cart variant when it can be bought as ONE product; null otherwise (see lines) */
  variantId: string | null;
  /** For a kit that can be bought: "kit" (one product) or "parts" (one cart line per part); null otherwise */
  soldAs: "kit" | "parts" | null;
  /** What goes in the cart, with each one's product address (prices and stock come from there); empty when it can't be bought */
  lines: Array<{ sku: string; variantId: string; handle: string | null }>;
  /** The picture of its own product on the store, if it has one */
  image: string | null;
  /** A kit's parts (loose parts, kits inside kits opened); empty for a part, or when RAM lists none */
  /** `found`: a search finds it. Not so for a "(Legacy)" part that is hidden, or one RAM's data doesn't have */
  parts: Array<KitPart & { found: boolean }>;
  /** For a part: kits GPS City sells that contain it (a short list, and how many more); null for a kit */
  usedIn: { kits: Array<{ sku: string; title: string; soldAs: "kit" | "parts" }>; more: number } | null;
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
export const SEARCH_NOT_FOUND = "We couldn't find that part number. Contact us and we'll help.";

function usedIn(data: SearchData, sku: string): NonNullable<ShopperSearchResult["usedIn"]> {
  const all = data.usedIn.get(sku) ?? [];
  const kits = all.slice(0, SEARCH_MAX_KITS_PER_PART).map((k) => {
    const o = data.offered.get(k)!;
    return { sku: k, title: o.title, soldAs: o.soldAs };
  });
  return { kits, more: all.length - kits.length };
}

/** Search by part number. Only safe fields: product names, addresses and pictures; no prices, no GPS City SKUs, no staff reasons. */
export async function searchParts(db: D1Database, shopId: string | null, query: string, now: number = Date.now()): Promise<ShopperSearch> {
  const data = await getSearchData(db, shopId, now);
  const found = data ? searchPartNumbers(data.index, query) : { hits: [], total: 0, tooShort: false };
  if (found.tooShort) return { status: "too_short", results: [], more: false, callUs: false, message: SEARCH_TOO_SHORT };
  if (!data || !found.hits.length) return { status: "not_found", results: [], more: false, callUs: true, message: SEARCH_NOT_FOUND };
  const store = await storeProducts(db, shopId, found.hits.flatMap((h) => [h.sku, ...(data.offered.get(h.sku)?.lines ?? []).map((l) => l.sku)]));
  const results = found.hits.map((h): ShopperSearchResult => {
    const info = data.info.get(h.sku)!;
    const s = data.sales.get(h.sku);
    const kit = data.offered.get(h.sku);
    const sold = !!kit || (s?.variantIds.length ?? 0) > 0;
    const blocked = whyCallUs(data, h.sku) !== null;
    return {
      sku: h.sku,
      title: info.title,
      kind: info.kind,
      match: h.match,
      sold,
      variantId: blocked || kit?.soldAs === "parts" ? null : s!.variantIds[0],
      soldAs: kit?.soldAs ?? null,
      lines: blocked ? [] : (kit?.lines ?? [{ sku: h.sku, variantId: s!.variantIds[0] }]).map((l) => ({ sku: l.sku, variantId: l.variantId, handle: store.get(l.sku)?.handle ?? null })),
      image: store.get(h.sku)?.image ?? null,
      parts: info.parts.map((p) => ({ sku: p.sku, title: p.title, roles: [...p.roles], found: data.info.has(p.sku) })),
      usedIn: info.kind === "kit" ? null : usedIn(data, h.sku),
      labels: blocked ? [] : kit ? [...kit.labels] : s!.availability === "special_order" ? ["Special order"] : [],
      callUs: blocked,
    };
  });
  return { status: "results", results, more: found.total > results.length, callUs: false, message: null };
}
