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
import { loadProducts } from "../routes/parts";
import { buildCatalog } from "../../engine/catalog";
import type { CorrectableField, CorrectionInput, EngineKit, EnginePart, Role } from "../../engine/types";

export const FILTERS = ["all", "kits", "parts", "sold", "not_sold", "gps_only", "problems", "corrected", "hidden"] as const;
export type Filter = (typeof FILTERS)[number];
export const PAGE_SIZE = 50;

/**
 * "Link problems" (P.6, approved by Nil): link problems that need a staff
 * decision. Same codes as Product matching's problem list (worker/matching/match.ts),
 * except "no_match" (its own filter: GPS City, no RAM match) and "no_barcode"
 * (information only: the product is matched by MPN or not at all).
 */
export const LINK_PROBLEMS = ["duplicate_mpn", "duplicate_barcode", "mpn_barcode_conflict", "ram_sku_linked_twice", "manual_sku_not_in_feed"] as const;
const hasLinkProblem = (col: string) => `(${LINK_PROBLEMS.map((c) => `instr('|' || ${col} || '|', '|${c}|') > 0`).join(" OR ")})`;

export type Availability = "sold" | "special_order" | "discontinued" | "not_sold" | "no_ram_match";

export interface LinkedProduct {
  variantId: string;
  productId: string;
  numericId: string | null; // for "Open in Shopify": shopify:admin/products/<numericId>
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
}

export interface ProductList {
  search: string;
  filter: Filter;
  page: number;
  pageSize: number;
  /** Rows matching search AND filter (for paging) */
  total: number;
  /** Per filter, rows matching the search */
  counts: Record<Filter, number>;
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

/** Same rule as the Builder (worker/builder/engine-data.ts): discontinued beats special order beats sold. */
function availabilityOf(linked: LinkedProduct[]): Availability {
  if (!linked.length) return "not_sold";
  const av = linked.map((l) => (l.availability ?? "").trim().toLowerCase());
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
 * or NULL for no search).
 */
const ROWS_CTE = `
WITH rows AS (
  SELECT 'ram' AS kind, i.sku AS sku, NULL AS variant_id, v.title AS title, v.solution_type AS st,
         EXISTS (SELECT 1 FROM product_links l JOIN shopify_variants sv ON sv.variant_id = l.variant_id AND sv.deleted = 0 WHERE l.ram_sku = i.sku) AS sold,
         EXISTS (SELECT 1 FROM corrections c WHERE c.sku = i.sku AND c.undone_at IS NULL) AS corrected,
         EXISTS (SELECT 1 FROM pins_hides h WHERE h.kit_sku = i.sku AND h.action = 'hide') AS hidden,
         EXISTS (SELECT 1 FROM product_links l JOIN shopify_variants sv ON sv.variant_id = l.variant_id AND sv.deleted = 0
                 WHERE l.ram_sku = i.sku AND ${hasLinkProblem("l.problems")}) AS problem
  FROM import_products i JOIN ram_product_versions v ON v.hash = i.hash
  WHERE i.import_id = ?1 AND (?2 IS NULL
     OR i.sku LIKE ?2 ${ESC} OR v.title LIKE ?2 ${ESC} OR v.barcode LIKE ?2 ${ESC}
     OR EXISTS (SELECT 1 FROM product_links l JOIN shopify_variants sv ON sv.variant_id = l.variant_id AND sv.deleted = 0
                JOIN shopify_products p ON p.id = sv.product_id
                WHERE l.ram_sku = i.sku AND (sv.sku LIKE ?2 ${ESC} OR p.mpn LIKE ?2 ${ESC} OR sv.barcode LIKE ?2 ${ESC} OR p.title LIKE ?2 ${ESC}))
     OR EXISTS (SELECT 1 FROM ram_version_devices d WHERE d.hash = i.hash AND (d.make || ' ' || d.model) LIKE ?2 ${ESC}))
  UNION ALL
  SELECT 'gps', NULL, sv.variant_id, p.title, NULL, 0, 0, 0, ${hasLinkProblem("l.problems")}
  FROM product_links l JOIN shopify_variants sv ON sv.variant_id = l.variant_id AND sv.deleted = 0
  JOIN shopify_products p ON p.id = sv.product_id
  WHERE ${GPS_ONLY_LINK} AND (?2 IS NULL
     OR p.title LIKE ?2 ${ESC} OR p.handle LIKE ?2 ${ESC} OR sv.sku LIKE ?2 ${ESC} OR p.mpn LIKE ?2 ${ESC} OR sv.barcode LIKE ?2 ${ESC})
)`;

const FILTER_SQL: Record<Filter, string> = {
  all: "1 = 1",
  kits: "kind = 'ram' AND st = 'Complete kits'",
  parts: "kind = 'ram' AND coalesce(st, '') <> 'Complete kits'",
  sold: "kind = 'ram' AND sold = 1",
  not_sold: "kind = 'ram' AND sold = 0",
  gps_only: "kind = 'gps'",
  problems: "problem = 1",
  corrected: "corrected = 1",
  hidden: "hidden = 1",
};

/** Linked (live, not deleted) GPS City products for some RAM SKUs, or for some gps-only variants. */
async function linkedProducts(db: D1Database, by: "ram_sku" | "variant_id", keys: string[]): Promise<Map<string, LinkedProduct[]>> {
  const out = new Map<string, LinkedProduct[]>();
  if (!keys.length) return out;
  const col = by === "ram_sku" ? "l.ram_sku" : "l.variant_id";
  const rows = await db
    .prepare(
      `SELECT ${col} AS k, sv.variant_id, sv.product_id, p.numeric_id, p.title, sv.sku, p.mpn, sv.barcode, p.status, p.availability, l.method, l.problems
       FROM product_links l JOIN shopify_variants sv ON sv.variant_id = l.variant_id AND sv.deleted = 0
       JOIN shopify_products p ON p.id = sv.product_id
       WHERE ${col} IN (${keys.map(() => "?").join(",")}) ORDER BY sv.variant_id`,
    )
    .bind(...keys)
    .all<Record<string, string | null>>();
  for (const r of rows.results) {
    const list = out.get(r.k!) ?? [];
    list.push({
      variantId: r.variant_id!,
      productId: r.product_id!,
      numericId: r.numeric_id,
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

export async function listProducts(db: D1Database, opts: { search?: string; filter?: Filter; page?: number }): Promise<ProductList> {
  const search = (opts.search ?? "").trim().slice(0, 100);
  const filter = opts.filter ?? "all";
  const page = Math.max(1, Math.min(10_000, Math.floor(opts.page ?? 1)));
  const importId = await getLiveImportId(db, "shopify");
  const pattern = search ? like(search) : null;

  const live = importId
    ? await db.prepare("SELECT file_generated_at, finished_at FROM feed_imports WHERE id = ?").bind(importId).first<{ file_generated_at: string | null; finished_at: number | null }>()
    : null;
  const read = await db.prepare("SELECT max(finished_at) AS t FROM product_syncs WHERE status = 'completed'").first<{ t: number | null }>();
  const synced = await db.prepare("SELECT max(synced_at) AS t FROM shopify_variants").first<{ t: number | null }>();
  const summaryRow = await db.prepare("SELECT value_json FROM settings WHERE key = ?").bind(MATCHING_SUMMARY_KEY).first<{ value_json: string }>();

  // Counts per filter (with the search), and totals (without it).
  const countCols = FILTERS.map((f) => `coalesce(sum(CASE WHEN ${FILTER_SQL[f]} THEN 1 ELSE 0 END), 0) AS "${f}"`).join(", ");
  const [countsRow, totalsRow] = await Promise.all([
    db.prepare(`${ROWS_CTE} SELECT ${countCols} FROM rows`).bind(importId, pattern).first<Record<Filter, number>>(),
    db.prepare(`${ROWS_CTE} SELECT coalesce(sum(kind = 'ram'), 0) AS ram, coalesce(sum(kind = 'gps'), 0) AS gps FROM rows`).bind(importId, null).first<{ ram: number; gps: number }>(),
  ]);
  const counts = Object.fromEntries(FILTERS.map((f) => [f, countsRow?.[f] ?? 0])) as Record<Filter, number>;

  const pageRows = (
    await db
      .prepare(
        `${ROWS_CTE} SELECT kind, sku, variant_id, title, st, corrected FROM rows WHERE ${FILTER_SQL[filter]}
         ORDER BY (?3 <> '' AND upper(coalesce(sku, '')) = upper(?3)) DESC, kind = 'gps', coalesce(sku, title), variant_id
         LIMIT ?4 OFFSET ?5`,
      )
      .bind(importId, pattern, search, PAGE_SIZE, (page - 1) * PAGE_SIZE)
      .all<{ kind: "ram" | "gps"; sku: string | null; variant_id: string | null; title: string | null; st: string | null; corrected: number }>()
  ).results;

  // In-use values for the RAM rows on this page: the same catalog code the Builder uses.
  const ramSkus = pageRows.filter((r) => r.kind === "ram").map((r) => r.sku!);
  const own = importId && ramSkus.length ? await loadProducts(db, importId, ramSkus) : new Map();
  const partSkus = [...new Set([...own.values()].flatMap((p) => p.components))].filter((s) => !own.has(s));
  const parts = importId && partSkus.length ? await loadProducts(db, importId, partSkus) : new Map();
  const allSkus = [...own.keys(), ...parts.keys()];
  const corrections: CorrectionInput[] = [];
  for (let i = 0; i < allSkus.length; i += 90) {
    const chunk = allSkus.slice(i, i + 90);
    const rs = await db
      .prepare(`SELECT id, sku, field, value_json FROM corrections WHERE undone_at IS NULL AND sku IN (${chunk.map(() => "?").join(",")}) ORDER BY created_at, rowid`)
      .bind(...chunk)
      .all<{ id: string; sku: string; field: string; value_json: string }>();
    for (const c of rs.results) corrections.push({ id: c.id, sku: c.sku, field: c.field as CorrectableField, value: JSON.parse(c.value_json) });
  }
  const catalog = buildCatalog([...own.values(), ...parts.values()], corrections);

  const hides = new Map<string, { everywhere: boolean; devices: number }>();
  if (ramSkus.length) {
    const hs = await db
      .prepare(`SELECT kit_sku, device_make FROM pins_hides WHERE action = 'hide' AND kit_sku IN (${ramSkus.map(() => "?").join(",")})`)
      .bind(...ramSkus)
      .all<{ kit_sku: string; device_make: string | null }>();
    for (const h of hs.results) {
      const x = hides.get(h.kit_sku) ?? { everywhere: false, devices: 0 };
      if (h.device_make === null) x.everywhere = true;
      else x.devices++;
      hides.set(h.kit_sku, x);
    }
  }

  const [ramLinks, gpsLinks] = await Promise.all([
    linkedProducts(db, "ram_sku", ramSkus),
    linkedProducts(db, "variant_id", pageRows.filter((r) => r.kind === "gps").map((r) => r.variant_id!)),
  ]);

  const rows: ProductRow[] = pageRows.map((r) => {
    if (r.kind === "gps") {
      const linked = gpsLinks.get(r.variant_id!) ?? [];
      return {
        kind: "gps",
        sku: null,
        variantId: r.variant_id,
        title: r.title,
        typeLabel: "GPS City only",
        isKit: false,
        isLegacy: false,
        ballSize: null,
        holePatterns: [],
        mountMethods: [],
        drilling: null,
        locations: [],
        deviceCount: 0,
        vehicleCount: 0,
        linked,
        availability: "no_ram_match",
        corrected: false,
        hidden: null,
      };
    }
    const part = catalog.kits.get(r.sku!) ?? catalog.parts.get(r.sku!);
    const linked = ramLinks.get(r.sku!) ?? [];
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
      vehicleCount: part?.vehicles.length ?? 0,
      linked,
      availability: availabilityOf(linked),
      corrected: r.corrected === 1,
      hidden: hides.get(r.sku!) ?? null,
    };
  });

  return {
    search,
    filter,
    page,
    pageSize: PAGE_SIZE,
    total: counts[filter],
    counts,
    totals: { ramProducts: totalsRow?.ram ?? 0, gpsOnly: totalsRow?.gps ?? 0 },
    ramDataFrom: importId ? { importId, fileGeneratedAt: live?.file_generated_at ?? null, liveSince: live?.finished_at ?? null } : null,
    gpsProductsReadAt: read?.t ?? synced?.t ?? null,
    matching: matchingSummary(summaryRow?.value_json),
    rows,
  };
}
