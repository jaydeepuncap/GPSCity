// Products screen (P.3): the one list of RAM products and GPS City-only
// products, with one search box, filter counts and paging.
//
// Rows:
//  - one per RAM product in the LIVE RAM data ("ram" rows), and
//  - one per GPS City RAM-brand variant that has no RAM match ("gps" rows,
//    "GPS City only"); deleted Shopify variants are left out.
// Search (one box) looks at: RAM SKU, title, RAM barcode, RAM device lists
// (make + model), and the linked GPS City product's SKU, MPN, barcode and title.
// Known limit: a device staff ADDED by hand (a correction) isn't found by search.
// "Link problems" lists rows with a link problem that needs a decision (LINK_PROBLEMS).
// Filter counts follow the search. 50 rows a page; an exact SKU comes first.
//
// The values shown are the ones IN USE: staff corrections applied on top of
// RAM's data, by the same catalog code the Builder uses.

import { getLiveImportId } from "../import/write";
import { MATCHING_SUMMARY_KEY } from "../matching/relink";
import { loadNested, loadProducts } from "../routes/parts";
import { buildCatalog } from "../../engine/catalog";
import type { CorrectableField, CorrectionInput, EngineKit, EnginePart, Role } from "../../engine/types";
import type { CleanProduct } from "../import/normalise";

export const FILTERS = ["all", "kits", "parts", "sold", "not_sold", "gps_only", "problems", "corrected", "hidden"] as const;
export type Filter = (typeof FILTERS)[number];
export const PAGE_SIZE = 10;

/**
 * How many vehicles a product fits: one per vehicle model (brand + model, cars
 * and motorcycles apart). RAM's data has a second row for a "best fit" vehicle
 * and one row per year range, so counting rows would count some vehicles twice.
 * Same rule as the product page's Vehicles card.
 */
export function countVehicles(vehicles: Array<{ make: string; model: string; kind: string }>): number {
  return new Set(vehicles.map((v) => `${v.kind}|${v.make}|${v.model}`)).size;
}

/**
 * Combined filters (R.1, approved by Nil): three groups of choices. Choices in
 * the SAME group are "any of these" (OR); different groups must ALL match (AND).
 * The SQL fragments are fixed here; the request only picks keys from this list.
 * "GPS City" choices are about RAM products: a GPS City-only product has none.
 */
export const FILTER_GROUPS = {
  type: {
    kits: "kind = 'ram' AND st = 'Complete kits'",
    parts: "kind = 'ram' AND coalesce(st, '') <> 'Complete kits'",
    gps_only: "kind = 'gps'",
  },
  gps: {
    sold: "avail = 'sold'",
    special_order: "avail = 'special_order'",
    discontinued: "avail = 'discontinued'",
    // P1: linked only to products that aren't Active in Shopify = not sold.
    not_sold: "avail IN ('not_sold', 'not_active')",
  },
  attention: {
    problems: "problem = 1",
    corrected: "corrected = 1",
    hidden: "hidden = 1",
  },
} as const;
export type FilterGroup = keyof typeof FILTER_GROUPS;
export const GROUP_NAMES = Object.keys(FILTER_GROUPS) as FilterGroup[];
export type GroupChoices = { [G in FilterGroup]: Array<keyof (typeof FILTER_GROUPS)[G]> };
export const NO_GROUPS: GroupChoices = { type: [], gps: [], attention: [] };

/**
 * Read the groups from a query (?type=kits,parts&gps=sold&attention=hidden).
 * An unknown choice is an error, so a typo never silently shows everything.
 */
export function parseGroups(get: (name: string) => string | undefined): { groups: GroupChoices } | { error: string } {
  const groups = { type: [], gps: [], attention: [] } as Record<FilterGroup, string[]>;
  for (const g of GROUP_NAMES) {
    const raw = (get(g) ?? "").trim();
    if (!raw) continue;
    for (const choice of raw.split(",").map((x) => x.trim()).filter(Boolean)) {
      if (!Object.hasOwn(FILTER_GROUPS[g], choice)) return { error: `${g} must be any of: ${Object.keys(FILTER_GROUPS[g]).join(", ")}` };
      if (!groups[g].includes(choice)) groups[g].push(choice);
    }
  }
  return { groups: groups as GroupChoices };
}

/** SQL for the chosen groups (AND of ORs), leaving one group out when asked. */
function groupsWhere(groups: GroupChoices, skip?: FilterGroup): string {
  const parts: string[] = [];
  for (const g of GROUP_NAMES) {
    if (g === skip || !groups[g].length) continue;
    const sql = FILTER_GROUPS[g] as Record<string, string>;
    parts.push(`(${(groups[g] as string[]).map((c) => `(${sql[c]})`).join(" OR ")})`);
  }
  return parts.length ? parts.join(" AND ") : "1 = 1";
}

/**
 * "Link problems" (P.6, approved by Nil): link problems that need a staff
 * decision. Same codes as Product matching's problem list (worker/matching/match.ts),
 * except "no_match" (its own filter: GPS City, no RAM match) and "no_barcode"
 * (information only: the product is matched by MPN or not at all).
 */
export const LINK_PROBLEMS = ["duplicate_mpn", "duplicate_barcode", "mpn_barcode_conflict", "ram_sku_linked_twice", "manual_sku_not_in_feed"] as const;
const hasLinkProblem = (col: string) => `(${LINK_PROBLEMS.map((c) => `instr('|' || ${col} || '|', '|${c}|') > 0`).join(" OR ")})`;

/** not_active (P1): linked only to Shopify products that aren't Active (draft, archived, unlisted): not sold. */
export type Availability = "sold" | "special_order" | "discontinued" | "not_sold" | "not_active" | "no_ram_match";

export interface LinkedProduct {
  variantId: string;
  productId: string;
  numericId: string | null; // for "Open in Shopify": shopify:admin/products/<numericId>
  /** Small picture: the variant's own first picture, else the product's main picture; null when there's none. */
  imageUrl: string | null;
  title: string | null;
  gpsSku: string | null;
  mpn: string | null;
  barcode: string | null;
  status: string | null;
  availability: string | null;
  method: string | null; // mpn | barcode | manual
  problems: string[];
}

export interface ProductRow {
  kind: "ram" | "gps";
  /** RAM SKU (ram rows) */
  sku: string | null;
  /** GPS City variant (gps rows) */
  variantId: string | null;
  title: string | null;
  typeLabel: string; // "Complete kit", "Pole kit", "Plate / Base", "GPS City only", …
  isKit: boolean;
  isLegacy: boolean;
  ballSize: string | null; // in use
  holePatterns: string[]; // in use
  mountMethods: string[];
  drilling: string | null; // in use: required | not_needed | unknown
  locations: Array<{ area: string; spot: string | null }>; // in use
  deviceCount: number; // in use
  vehicleCount: number;
  linked: LinkedProduct[];
  availability: Availability;
  corrected: boolean;
  hidden: { everywhere: boolean; devices: number } | null;
  /** RAM's own picture (ram rows with no GPS City product only; the screen shows it beside the RAM SKU), or null. */
  ramImageUrl: string | null;
}

export interface ProductList {
  search: string;
  filter: Filter;
  page: number;
  pageSize: number;
  /** The combined filter choices (R.1) */
  groups: GroupChoices;
  /** Rows matching search AND filter AND groups (for paging) */
  total: number;
  /** Per filter, rows matching the search */
  counts: Record<Filter, number>;
  /**
   * Per group choice: rows matching the search, the filter and the OTHER
   * groups' choices, with this choice. So each number is what you get by
   * ticking (or keeping) only this choice in its group.
   */
  choiceCounts: { [G in FilterGroup]: Record<keyof (typeof FILTER_GROUPS)[G], number> };
  /** Without search: what's in the data at all */
  totals: { ramProducts: number; gpsOnly: number };
  ramDataFrom: { importId: string; fileGeneratedAt: string | null; liveSince: number | null } | null;
  gpsProductsReadAt: number | null;
  /** The last matching check (nightly, or after a link change), for the summary line. */
  matching: MatchingSummary | null;
  rows: ProductRow[];
}

export interface MatchingSummary {
  gpsRamProducts: number;
  matched: number;
  byMethod: { manual: number; mpn: number; barcode: number };
  unmatched: number;
  ramSkusLinkedTwice: number;
  computedAt: number;
}

const like = (s: string) => `%${s.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
const ESC = "ESCAPE '\\'";

const ROLE_LABELS: Record<Role, string> = {
  holder: "Holder",
  case: "Case",
  plate: "Plate",
  arm: "Arm",
  base: "Base",
  lower_pole: "Pole",
  upper_pole: "Pole",
  pole: "Pole",
};

function typeLabel(part: EnginePart | undefined, solutionType: string | null): string {
  if (!part) return solutionType ?? "Part";
  if (part.isKit) return (part as EngineKit).isPoleKit ? "Pole kit" : "Complete kit";
  const labels = [...new Set(part.roles.map((r) => ROLE_LABELS[r]))];
  return labels.length ? labels.join(" / ") : solutionType ?? "Part";
}

/**
 * Same rule as the Builder (worker/builder/engine-data.ts): only ACTIVE Shopify
 * products count (P1); then discontinued beats special order beats sold.
 */
function availabilityOf(linked: LinkedProduct[]): Availability {
  if (!linked.length) return "not_sold";
  const active = linked.filter((l) => (l.status ?? "").trim().toLowerCase() === "active");
  if (!active.length) return "not_active";
  const av = active.map((l) => (l.availability ?? "").trim().toLowerCase());
  if (av.includes("discontinued")) return "discontinued";
  if (av.includes("special_order")) return "special_order";
  return "sold";
}

/**
 * A GPS City product with no RAM match in the LIVE data: no match at all, or a
 * staff link to a SKU that is no longer in RAM's data (problem
 * "manual_sku_not_in_feed"), which would otherwise be in neither list.
 * Uses the live import id as ?1.
 */
export const GPS_ONLY_LINK = "(l.ram_sku IS NULL OR l.ram_sku NOT IN (SELECT sku FROM import_products WHERE import_id = ?1))";

/**
 * The rows CTE: ram rows of the live import + gps-only rows, each with the
 * flags the filters need, already narrowed by the search (?2 = LIKE pattern,
 * or NULL for no search). ?3 = the store: links, corrections and hides are its own.
 */
/** P1: an ACTIVE Shopify product (Shopify sends ACTIVE, the CSV loader "Active"). */
const ACTIVE = "lower(trim(coalesce(p.status, ''))) = 'active'";

const ROWS_CTE = `
WITH rows AS (
  SELECT 'ram' AS kind, i.sku AS sku, NULL AS variant_id, v.title AS title, v.solution_type AS st,
         (SELECT CASE WHEN count(*) = 0 THEN 'not_sold'
                      WHEN sum(${ACTIVE}) = 0 THEN 'not_active'
                      WHEN sum(${ACTIVE} AND lower(trim(coalesce(p.availability, ''))) = 'discontinued') > 0 THEN 'discontinued'
                      WHEN sum(${ACTIVE} AND lower(trim(coalesce(p.availability, ''))) = 'special_order') > 0 THEN 'special_order'
                      ELSE 'sold' END
          FROM product_links l JOIN shopify_variants sv ON sv.variant_id = l.variant_id AND sv.deleted = 0
          JOIN shopify_products p ON p.id = sv.product_id WHERE l.shop_id = ?3 AND l.ram_sku = i.sku) AS avail,
         EXISTS (SELECT 1 FROM corrections c WHERE c.shop_id = ?3 AND c.sku = i.sku AND c.undone_at IS NULL) AS corrected,
         EXISTS (SELECT 1 FROM pins_hides h WHERE h.shop_id = ?3 AND h.kit_sku = i.sku AND h.action = 'hide') AS hidden,
         EXISTS (SELECT 1 FROM product_links l JOIN shopify_variants sv ON sv.variant_id = l.variant_id AND sv.deleted = 0
                 WHERE l.shop_id = ?3 AND l.ram_sku = i.sku AND ${hasLinkProblem("l.problems")}) AS problem,
         i.image_url AS ram_image_url
  FROM import_products i JOIN ram_product_versions v ON v.hash = i.hash
  WHERE i.import_id = ?1 AND (?2 IS NULL
     OR i.sku LIKE ?2 ${ESC} OR v.title LIKE ?2 ${ESC} OR v.barcode LIKE ?2 ${ESC}
     OR EXISTS (SELECT 1 FROM product_links l JOIN shopify_variants sv ON sv.variant_id = l.variant_id AND sv.deleted = 0
                JOIN shopify_products p ON p.id = sv.product_id
                WHERE l.shop_id = ?3 AND l.ram_sku = i.sku AND (sv.sku LIKE ?2 ${ESC} OR p.mpn LIKE ?2 ${ESC} OR sv.barcode LIKE ?2 ${ESC} OR p.title LIKE ?2 ${ESC}))
     OR EXISTS (SELECT 1 FROM ram_version_devices d WHERE d.hash = i.hash AND (d.make || ' ' || d.model) LIKE ?2 ${ESC}))
  UNION ALL
  SELECT 'gps', NULL, sv.variant_id, p.title, NULL, 'no_ram_match', 0, 0, ${hasLinkProblem("l.problems")}, NULL
  FROM product_links l JOIN shopify_variants sv ON sv.variant_id = l.variant_id AND sv.deleted = 0
  JOIN shopify_products p ON p.id = sv.product_id
  WHERE l.shop_id = ?3 AND ${GPS_ONLY_LINK} AND (?2 IS NULL
     OR p.title LIKE ?2 ${ESC} OR p.handle LIKE ?2 ${ESC} OR sv.sku LIKE ?2 ${ESC} OR p.mpn LIKE ?2 ${ESC} OR sv.barcode LIKE ?2 ${ESC})
)`;

const FILTER_SQL: Record<Filter, string> = {
  all: "1 = 1",
  kits: "kind = 'ram' AND st = 'Complete kits'",
  parts: "kind = 'ram' AND coalesce(st, '') <> 'Complete kits'",
  sold: "kind = 'ram' AND avail NOT IN ('not_sold', 'not_active')",
  not_sold: "kind = 'ram' AND avail IN ('not_sold', 'not_active')",
  gps_only: "kind = 'gps'",
  problems: "problem = 1",
  corrected: "corrected = 1",
  hidden: "hidden = 1",
};

/** Linked (live, not deleted) GPS City products for some RAM SKUs or gps-only variants (keys null: all of them). */
async function linkedProducts(db: D1Database, shopId: string, by: "ram_sku" | "variant_id", keys: string[] | null): Promise<Map<string, LinkedProduct[]>> {
  const out = new Map<string, LinkedProduct[]>();
  if (keys && !keys.length) return out;
  const col = by === "ram_sku" ? "l.ram_sku" : "l.variant_id";
  const where = keys ? `${col} IN (${keys.map(() => "?").join(",")})` : `${col} IS NOT NULL`;
  const rows = await db
    .prepare(
      `SELECT ${col} AS k, sv.variant_id, sv.product_id, p.numeric_id, coalesce(sv.image_url, p.image_url) AS image_url, p.title, sv.sku, p.mpn, sv.barcode, p.status, p.availability, l.method, l.problems
       FROM product_links l JOIN shopify_variants sv ON sv.variant_id = l.variant_id AND sv.deleted = 0
       JOIN shopify_products p ON p.id = sv.product_id
       WHERE l.shop_id = ? AND ${where} ORDER BY sv.variant_id`,
    )
    .bind(shopId, ...(keys ?? []))
    .all<Record<string, string | null>>();
  for (const r of rows.results) {
    const list = out.get(r.k!) ?? [];
    list.push({
      variantId: r.variant_id!,
      productId: r.product_id!,
      numericId: r.numeric_id,
      imageUrl: r.image_url,
      title: r.title,
      gpsSku: r.sku,
      mpn: r.mpn,
      barcode: r.barcode,
      status: r.status,
      availability: r.availability,
      method: r.method,
      problems: r.problems ? r.problems.split("|") : [],
    });
    out.set(r.k!, list);
  }
  return out;
}

function matchingSummary(json: string | undefined): MatchingSummary | null {
  if (!json) return null;
  try {
    const v = JSON.parse(json) as Partial<MatchingSummary>;
    if (typeof v.gpsRamProducts !== "number") return null;
    return {
      gpsRamProducts: v.gpsRamProducts,
      matched: v.matched ?? 0,
      byMethod: { manual: v.byMethod?.manual ?? 0, mpn: v.byMethod?.mpn ?? 0, barcode: v.byMethod?.barcode ?? 0 },
      unmatched: v.unmatched ?? 0,
      ramSkusLinkedTwice: v.ramSkusLinkedTwice ?? 0,
      computedAt: v.computedAt ?? 0,
    };
  } catch {
    return null;
  }
}

/** One row of the rows CTE: enough to page, sort and look up the rest. */
export interface KeyRow {
  kind: "ram" | "gps";
  sku: string | null;
  variant_id: string | null;
  title: string | null;
  st: string | null;
  corrected: number;
  /** RAM's first picture (ram rows), or null */
  ram_image_url: string | null;
}

/** What turns key rows into ProductRows: in-use values, hides and links. */
export interface RowContext {
  catalog: ReturnType<typeof buildCatalog>;
  hides: Map<string, { everywhere: boolean; devices: number }>;
  ramLinks: Map<string, LinkedProduct[]>;
  gpsLinks: Map<string, LinkedProduct[]>;
}

export interface ListQuery {
  search?: string;
  filter?: Filter;
  groups?: GroupChoices;
}

const cleanSearch = (s: string | undefined) => (s ?? "").trim().slice(0, 100);

/** The WHERE for search-narrowed rows: the old single filter AND the groups. */
const whereFor = (q: ListQuery, skip?: FilterGroup) => `(${FILTER_SQL[q.filter ?? "all"]}) AND ${groupsWhere(q.groups ?? NO_GROUPS, skip)}`;

/** Key rows matching the query, in list order (exact SKU first). No limit: every match. */
export async function selectKeys(db: D1Database, shopId: string, importId: string | null, q: ListQuery, limit = -1, offset = 0): Promise<KeyRow[]> {
  const search = cleanSearch(q.search);
  return (
    await db
      .prepare(
        `${ROWS_CTE} SELECT kind, sku, variant_id, title, st, corrected, ram_image_url FROM rows WHERE ${whereFor(q)}
         ORDER BY (?4 <> '' AND upper(coalesce(sku, '')) = upper(?4)) DESC, kind = 'gps', coalesce(sku, title), variant_id
         LIMIT ?5 OFFSET ?6`,
      )
      .bind(importId, search ? like(search) : null, shopId, search, limit, offset)
      .all<KeyRow>()
  ).results;
}

/** Context for a page of rows (at most PAGE_SIZE: the queries bind every SKU). */
async function contextFor(db: D1Database, shopId: string, importId: string | null, keys: KeyRow[]): Promise<RowContext> {
  // In-use values for the RAM rows: the same catalog code the Builder uses.
  const ramSkus = keys.filter((r) => r.kind === "ram").map((r) => r.sku!);
  const own = importId && ramSkus.length ? await loadProducts(db, importId, ramSkus) : new Map();
  // Every part at every level (kits inside kits), as the Builder sees them, so a
  // kit's places and devices taken from its parts match the Builder and the Export.
  const tree = importId && own.size ? await loadNested(db, importId, own) : new Map(own);
  const parts = new Map([...tree].filter(([sku]) => !own.has(sku)));
  const allSkus = [...own.keys(), ...parts.keys()];
  const corrections: CorrectionInput[] = [];
  for (let i = 0; i < allSkus.length; i += 90) {
    const chunk = allSkus.slice(i, i + 90);
    const rs = await db
      .prepare(`SELECT id, sku, field, value_json FROM corrections WHERE shop_id = ? AND undone_at IS NULL AND sku IN (${chunk.map(() => "?").join(",")}) ORDER BY created_at, rowid`)
      .bind(shopId, ...chunk)
      .all<{ id: string; sku: string; field: string; value_json: string }>();
    for (const c of rs.results) corrections.push({ id: c.id, sku: c.sku, field: c.field as CorrectableField, value: JSON.parse(c.value_json) });
  }
  const hs = ramSkus.length
    ? (
        await db
          .prepare(`SELECT kit_sku, device_make FROM pins_hides WHERE shop_id = ? AND action = 'hide' AND kit_sku IN (${ramSkus.map(() => "?").join(",")})`)
          .bind(shopId, ...ramSkus)
          .all<{ kit_sku: string; device_make: string | null }>()
      ).results
    : [];
  const [ramLinks, gpsLinks] = await Promise.all([
    linkedProducts(db, shopId, "ram_sku", ramSkus),
    linkedProducts(db, shopId, "variant_id", keys.filter((r) => r.kind === "gps").map((r) => r.variant_id!)),
  ]);
  return { catalog: buildCatalog([...own.values(), ...parts.values()], corrections), hides: hideMap(hs), ramLinks, gpsLinks };
}

/** Context for EVERY row (the CSV export): a few whole-table reads instead of per-SKU lists. */
export async function contextForAll(db: D1Database, shopId: string, importId: string | null): Promise<RowContext> {
  const products: CleanProduct[] = [];
  if (importId) {
    for (let offset = 0; ; offset += 1000) {
      const rs = await db
        .prepare("SELECT v.data_json AS d FROM import_products i JOIN ram_product_versions v ON v.hash = i.hash WHERE i.import_id = ? ORDER BY i.sku LIMIT 1000 OFFSET ?")
        .bind(importId, offset)
        .all<{ d: string }>();
      for (const r of rs.results) products.push(JSON.parse(r.d) as CleanProduct);
      if (rs.results.length < 1000) break;
    }
  }
  const cs = await db
    .prepare("SELECT id, sku, field, value_json FROM corrections WHERE shop_id = ? AND undone_at IS NULL ORDER BY created_at, rowid")
    .bind(shopId)
    .all<{ id: string; sku: string; field: string; value_json: string }>();
  const corrections: CorrectionInput[] = cs.results.map((c) => ({ id: c.id, sku: c.sku, field: c.field as CorrectableField, value: JSON.parse(c.value_json) }));
  const hs = await db.prepare("SELECT kit_sku, device_make FROM pins_hides WHERE shop_id = ? AND action = 'hide'").bind(shopId).all<{ kit_sku: string; device_make: string | null }>();
  const [ramLinks, gpsLinks] = await Promise.all([linkedProducts(db, shopId, "ram_sku", null), linkedProducts(db, shopId, "variant_id", null)]);
  return { catalog: buildCatalog(products, corrections), hides: hideMap(hs.results), ramLinks, gpsLinks };
}

function hideMap(rows: Array<{ kit_sku: string; device_make: string | null }>) {
  const hides = new Map<string, { everywhere: boolean; devices: number }>();
  for (const h of rows) {
    const x = hides.get(h.kit_sku) ?? { everywhere: false, devices: 0 };
    if (h.device_make === null) x.everywhere = true;
    else x.devices++;
    hides.set(h.kit_sku, x);
  }
  return hides;
}

/** One key row → what the list (and the export) shows. */
export function toRow(r: KeyRow, ctx: RowContext): ProductRow {
  if (r.kind === "gps") {
    return {
      kind: "gps",
      sku: null,
      variantId: r.variant_id,
      title: r.title,
      typeLabel: "Your store only",
      isKit: false,
      isLegacy: false,
      ballSize: null,
      holePatterns: [],
      mountMethods: [],
      drilling: null,
      locations: [],
      deviceCount: 0,
      vehicleCount: 0,
      linked: ctx.gpsLinks.get(r.variant_id!) ?? [],
      availability: "no_ram_match",
      corrected: false,
      hidden: null,
      ramImageUrl: null,
    };
  }
  const part = ctx.catalog.kits.get(r.sku!) ?? ctx.catalog.parts.get(r.sku!);
  const linked = ctx.ramLinks.get(r.sku!) ?? [];
  return {
    kind: "ram",
    sku: r.sku,
    variantId: null,
    title: r.title,
    typeLabel: typeLabel(part, r.st),
    isKit: part?.isKit ?? r.st === "Complete kits",
    isLegacy: part?.isLegacy ?? false,
    ballSize: part?.ballSize.value ?? null,
    holePatterns: part?.holePatterns.value ?? [],
    mountMethods: part?.mountMethods ?? [],
    drilling: part?.drilling.value ?? null,
    locations: (part?.locations.value ?? []).map((l) => ({ area: l.area, spot: l.spot })),
    deviceCount: part?.devices.value.length ?? 0,
    vehicleCount: countVehicles(part?.vehicles ?? []),
    linked,
    availability: availabilityOf(linked),
    corrected: r.corrected === 1,
    hidden: ctx.hides.get(r.sku!) ?? null,
    // Only for products GPS City doesn't have: otherwise the GPS City product's own picture is the one shown.
    ramImageUrl: linked.length ? null : r.ram_image_url ?? null,
  };
}

export async function listProducts(db: D1Database, shopId: string, opts: ListQuery & { page?: number }): Promise<ProductList> {
  const search = cleanSearch(opts.search);
  const filter = opts.filter ?? "all";
  const groups = opts.groups ?? NO_GROUPS;
  const q: ListQuery = { search, filter, groups };
  const page = Math.max(1, Math.min(10_000, Math.floor(opts.page ?? 1)));
  const importId = await getLiveImportId(db, "shopify");
  const pattern = search ? like(search) : null;

  const live = importId
    ? await db.prepare("SELECT file_generated_at, finished_at FROM feed_imports WHERE id = ?").bind(importId).first<{ file_generated_at: string | null; finished_at: number | null }>()
    : null;
  const read = await db.prepare("SELECT max(finished_at) AS t FROM product_syncs WHERE shop_id = ? AND status = 'completed'").bind(shopId).first<{ t: number | null }>();
  const synced = await db.prepare("SELECT max(synced_at) AS t FROM shopify_variants WHERE shop_id = ?").bind(shopId).first<{ t: number | null }>();
  const summaryRow = await db.prepare("SELECT value_json FROM settings WHERE shop_id = ? AND key = ?").bind(shopId, MATCHING_SUMMARY_KEY).first<{ value_json: string }>();

  // Counts per filter (with the search), per group choice (search + filter +
  // the other groups), the total for paging, and totals without the search.
  const countCols = [
    ...FILTERS.map((f) => `coalesce(sum(CASE WHEN ${FILTER_SQL[f]} THEN 1 ELSE 0 END), 0) AS "${f}"`),
    ...GROUP_NAMES.flatMap((g) =>
      Object.entries(FILTER_GROUPS[g] as Record<string, string>).map(([c, sql]) => `coalesce(sum(CASE WHEN ${whereFor(q, g)} AND (${sql}) THEN 1 ELSE 0 END), 0) AS "${g}.${c}"`),
    ),
    `coalesce(sum(CASE WHEN ${whereFor(q)} THEN 1 ELSE 0 END), 0) AS "__total"`,
  ].join(", ");
  const [countsRow, totalsRow] = await Promise.all([
    db.prepare(`${ROWS_CTE} SELECT ${countCols} FROM rows`).bind(importId, pattern, shopId).first<Record<string, number>>(),
    db.prepare(`${ROWS_CTE} SELECT coalesce(sum(kind = 'ram'), 0) AS ram, coalesce(sum(kind = 'gps'), 0) AS gps FROM rows`).bind(importId, null, shopId).first<{ ram: number; gps: number }>(),
  ]);
  const counts = Object.fromEntries(FILTERS.map((f) => [f, countsRow?.[f] ?? 0])) as Record<Filter, number>;
  const choiceCounts = Object.fromEntries(
    GROUP_NAMES.map((g) => [g, Object.fromEntries(Object.keys(FILTER_GROUPS[g]).map((c) => [c, countsRow?.[`${g}.${c}`] ?? 0]))]),
  ) as ProductList["choiceCounts"];

  const keys = await selectKeys(db, shopId, importId, q, PAGE_SIZE, (page - 1) * PAGE_SIZE);
  const ctx = await contextFor(db, shopId, importId, keys);

  return {
    search,
    filter,
    groups,
    page,
    pageSize: PAGE_SIZE,
    total: countsRow?.__total ?? 0,
    counts,
    choiceCounts,
    totals: { ramProducts: totalsRow?.ram ?? 0, gpsOnly: totalsRow?.gps ?? 0 },
    ramDataFrom: importId ? { importId, fileGeneratedAt: live?.file_generated_at ?? null, liveSince: live?.finished_at ?? null } : null,
    gpsProductsReadAt: read?.t ?? synced?.t ?? null,
    matching: matchingSummary(summaryRow?.value_json),
    rows: keys.map((r) => toRow(r, ctx)),
  };
}
