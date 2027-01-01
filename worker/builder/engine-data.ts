// Feeds the rules engine (engine/) from the database (R3).
//
// Memory: the full RAM data with every device and vehicle list needs ~65 MB in
// memory (measured on the 28 Oct 2026 file), half a Worker's 128 MB. So:
//  - the CORE of every product (types, ball sizes, hole patterns, locations,
//    drilling, kit contents) is loaded once per live import and kept in this
//    isolate's memory, read from D1 in pages;
//  - device and vehicle fit are looked up in D1 ONLY for the device or vehicle
//    asked about (tables ram_version_devices / ram_version_vehicles).
// Corrections, what the store sells, settings, rules, ranking and pins are read
// fresh on every run (small), so staff changes apply immediately.
//
// Several stores share this database. RAM's data (the core, and the device and
// vehicle lists) is common to all; everything else is read for ONE store. A
// shopId of null (a store that never installed the app) finds nothing of anybody's.

import { buildCatalog, SUPPORTS_CASE_TAG } from "../../engine/catalog";
import { DEFAULT_RULES, type ConnectionRules } from "../../engine/rules";
import { kitsUsingPart } from "../../engine/rank";
import { runEngine, type EngineOutput } from "../../engine/run";
import { otherOptions, type KeptDetail, type SwapResult } from "../../engine/swap";
import type { Audience } from "../../engine/assemble";
import {
  DEFAULT_RANKING,
  DEFAULT_SETTINGS,
  type Answers,
  type Candidate,
  type CatalogInput,
  type CorrectionInput,
  type DeviceFit,
  type EngineSettings,
  type PinHide,
  type RankCriterion,
  type NotActiveStatus,
  type SaleInfo,
  type VehicleFit,
} from "../../engine/types";
import type { CleanProduct } from "../import/normalise";
import { getLiveImportId } from "../import/write";
import { storeSetting } from "../lib/store";

export const ENGINE_SETTINGS_KEY = "engine_settings";
export const CONNECTION_RULES_KEY = "connection_rules";
export const RANKING_KEY = "ranking";

const CORE_PAGE = 250;

interface CoreCache {
  importId: string;
  products: CatalogInput[];
}
let coreCache: CoreCache | null = null;

/** For tests: forget the cached core. */
export function clearEngineCache() {
  coreCache = null;
}

/** Every product of an import, without its device/vehicle lists (sizes kept). */
export async function loadCore(db: D1Database, importId: string): Promise<CatalogInput[]> {
  if (coreCache?.importId === importId) return coreCache.products;
  const products: CatalogInput[] = [];
  for (let offset = 0; ; offset += CORE_PAGE) {
    const page = await db
      .prepare(
        `SELECT v.data_json AS data_json FROM import_products i JOIN ram_product_versions v ON v.hash = i.hash
         WHERE i.import_id = ? ORDER BY i.sku LIMIT ? OFFSET ?`,
      )
      .bind(importId, CORE_PAGE, offset)
      .all<{ data_json: string }>();
    for (const row of page.results) {
      const p = JSON.parse(row.data_json) as CleanProduct;
      products.push({
        ...p,
        deviceListSize: p.devices.length,
        vehicleListSize: p.vehicles.length,
        devices: [],
        vehicles: [],
        tags: p.tags.filter((t) => t === SUPPORTS_CASE_TAG), // the only one the engine uses
        warnings: [],
      });
    }
    if (page.results.length < CORE_PAGE) break;
  }
  coreCache = { importId, products };
  return products;
}

/** Device and vehicle entries matching the answers, per SKU. */
async function loadFit(db: D1Database, importId: string, a: Answers): Promise<{ devices: Map<string, DeviceFit[]>; vehicles: Map<string, VehicleFit[]> }> {
  const devices = new Map<string, DeviceFit[]>();
  const vehicles = new Map<string, VehicleFit[]>();
  if (a.device) {
    const rows = await db
      .prepare(
        `SELECT i.sku AS sku, d.make AS make, d.model AS model, d.types AS types, d.best AS best, d.listed AS listed
         FROM import_products i JOIN ram_version_devices d ON d.hash = i.hash
         WHERE i.import_id = ? AND d.make = ? COLLATE NOCASE AND d.model = ? COLLATE NOCASE`,
      )
      .bind(importId, a.device.make.trim(), a.device.model.trim())
      .all<{ sku: string; make: string; model: string; types: string; best: number; listed: number }>();
    for (const r of rows.results) {
      const list = devices.get(r.sku) ?? [];
      list.push({ make: r.make, model: r.model, types: r.types ? r.types.split("|") : [], best: !!r.best, listed: !!r.listed, sources: [] });
      devices.set(r.sku, list);
    }
  }
  if (a.vehicle) {
    const rows = await db
      .prepare(
        `SELECT i.sku AS sku, v.make AS make, v.model AS model, v.year_from AS year_from, v.year_to AS year_to, v.kind AS kind, v.best AS best
         FROM import_products i JOIN ram_version_vehicles v ON v.hash = i.hash
         WHERE i.import_id = ? AND v.make = ? COLLATE NOCASE AND (v.model = ? COLLATE NOCASE OR v.model LIKE 'All %')
           AND v.year_from <= ? AND v.year_to >= ?`,
      )
      .bind(importId, a.vehicle.make.trim(), a.vehicle.model.trim(), a.vehicle.year, a.vehicle.year)
      .all<{ sku: string; make: string; model: string; year_from: number; year_to: number; kind: string; best: number }>();
    for (const r of rows.results) {
      const list = vehicles.get(r.sku) ?? [];
      list.push({ make: r.make, model: r.model, yearFrom: r.year_from, yearTo: r.year_to, kind: r.kind as VehicleFit["kind"], best: !!r.best });
      vehicles.set(r.sku, list);
    }
  }
  return { devices, vehicles };
}

export async function loadCorrections(db: D1Database, shopId: string | null): Promise<CorrectionInput[]> {
  const rows = await db
    .prepare("SELECT id, sku, field, value_json FROM corrections WHERE shop_id = ? AND undone_at IS NULL ORDER BY created_at, rowid")
    .bind(shopId)
    .all<{ id: string; sku: string; field: string; value_json: string }>();
  const out: CorrectionInput[] = [];
  for (const r of rows.results) {
    try {
      out.push({ id: r.id, sku: r.sku, field: r.field as CorrectionInput["field"], value: JSON.parse(r.value_json) });
    } catch {
      /* unreadable value: skipped; the engine reports shape problems for readable ones */
    }
  }
  return out;
}

const toPrice = (v: string | null) => {
  if (v === null) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/** What this store sells, per RAM SKU (only live, non-deleted Shopify variants). */
export async function loadSales(db: D1Database, shopId: string | null): Promise<Map<string, SaleInfo>> {
  const rows = await db
    .prepare(
      `SELECT l.ram_sku AS ram_sku, v.variant_id AS variant_id, p.status AS status, p.availability AS availability, v.available_for_sale AS afs,
              v.price_us AS price_us, v.price_ca AS price_ca
       FROM product_links l JOIN shopify_variants v ON v.variant_id = l.variant_id JOIN shopify_products p ON p.id = v.product_id
       WHERE l.shop_id = ? AND l.ram_sku IS NOT NULL AND v.deleted = 0 ORDER BY v.variant_id`,
    )
    .bind(shopId)
    .all<{ ram_sku: string; variant_id: string; status: string | null; availability: string | null; afs: number | null; price_us: string | null; price_ca: string | null }>();
  const sales = new Map<string, SaleInfo>();
  for (const r of rows.results) {
    const s = sales.get(r.ram_sku) ?? { variantIds: [], availability: null, availableForSale: null, price: {} };
    sales.set(r.ram_sku, s);
    // P1: only an ACTIVE Shopify product may be offered. Anything else (draft,
    // archived, unlisted, or no status recorded) is kept only for the reason.
    const status = notActiveStatus(r.status);
    if (status) {
      if (!s.notActive?.includes(status)) s.notActive = [...(s.notActive ?? []), status];
      continue;
    }
    s.variantIds.push(r.variant_id);
    const av = (r.availability ?? "").trim().toLowerCase();
    if (av === "discontinued") s.availability = "discontinued";
    else if (av === "special_order" && s.availability !== "discontinued") s.availability = "special_order";
    s.availableForSale = r.afs === null ? s.availableForSale : r.afs === 1;
    s.price = { US: toPrice(r.price_us), CA: toPrice(r.price_ca) };
    // Market ("sold in Canada?") is not known yet (open decision 11): left unknown.
  }
  return sales;
}

/** null for an ACTIVE product; otherwise why it can't be offered. Shopify sends ACTIVE, the CSV loader "Active". */
export function notActiveStatus(status: string | null): NotActiveStatus | null {
  const s = (status ?? "").trim().toLowerCase();
  if (s === "active") return null;
  if (s === "draft" || s === "archived" || s === "unlisted") return s;
  return "unknown";
}

/** Stored values over the approved defaults; anything of the wrong type is ignored. */
export function mergeSettings(stored: Partial<EngineSettings> | null): EngineSettings {
  const s = { ...DEFAULT_SETTINGS };
  if (!stored || typeof stored !== "object") return s;
  if (Array.isArray(stored.enabledPaths)) s.enabledPaths = stored.enabledPaths.filter((p) => typeof p === "string") as EngineSettings["enabledPaths"];
  if (typeof stored.hideLegacy === "boolean") s.hideLegacy = stored.hideLegacy;
  if (stored.specialOrder === "show" || stored.specialOrder === "hide") s.specialOrder = stored.specialOrder;
  if (Array.isArray(stored.drillMethods) && stored.drillMethods.every((m) => typeof m === "string")) s.drillMethods = stored.drillMethods;
  if (stored.assembledKits === "off" || stored.assembledKits === "tester_only" || stored.assembledKits === "live") s.assembledKits = stored.assembledKits;
  if (typeof stored.nearDuplicateByArm === "boolean") s.nearDuplicateByArm = stored.nearDuplicateByArm;
  return s;
}

export function mergeRules(stored: Partial<ConnectionRules> | null): ConnectionRules {
  const r = { ...DEFAULT_RULES };
  if (stored && typeof stored === "object") for (const k of Object.keys(r) as Array<keyof ConnectionRules>) if (typeof stored[k] === "boolean") r[k] = stored[k]!;
  return r;
}

const RANK_STEPS: RankCriterion[] = ["pinned", "source", "in_stock", "ram_best_fit", "lower_price"];
export function mergeRanking(stored: unknown): RankCriterion[] {
  if (!Array.isArray(stored)) return DEFAULT_RANKING;
  const steps = stored.filter((x): x is RankCriterion => RANK_STEPS.includes(x as RankCriterion));
  return steps.length ? [...new Set(steps)] : DEFAULT_RANKING;
}

export async function loadPins(db: D1Database, shopId: string | null): Promise<PinHide[]> {
  const rows = await db
    .prepare("SELECT id, kit_sku, action, device_make, device_model, position FROM pins_hides WHERE shop_id = ? ORDER BY created_at, rowid")
    .bind(shopId)
    .all<{ id: string; kit_sku: string; action: string; device_make: string | null; device_model: string | null; position: number | null }>();
  return rows.results
    .filter((r) => r.action === "pin" || r.action === "hide")
    .map((r) => ({
      id: r.id,
      kitSku: r.kit_sku,
      action: r.action as PinHide["action"],
      device: r.device_make && r.device_model ? { make: r.device_make, model: r.device_model } : null,
      position: r.position ?? undefined,
    }));
}

export interface BuilderResult extends EngineOutput {
  liveImportId: string | null;
  ignoredCorrections: Array<{ id: string; reason: string }>;
}

/** Proposed (unsaved) rules, ranking, pins or settings, for previews. */
export interface BuilderOverrides {
  settings?: EngineSettings;
  rules?: ConnectionRules;
  ranking?: RankCriterion[];
  pins?: PinHide[];
  /** Leave out kits the Builder puts together itself, for a screen that only shows RAM's own kits. */
  ramKitsOnly?: boolean;
  /** Only these RAM kits may be offered */
  onlyKits?: Set<string>;
}

/**
 * Run the engine on the stored data. The Kit tester uses audience "tester".
 * `overrides` replace the stored values for this run only (nothing is saved).
 */
export async function runBuilder(db: D1Database, shopId: string | null, answers: Answers, audience: Audience, overrides: BuilderOverrides = {}): Promise<BuilderResult> {
  const importId = await getLiveImportId(db, "shopify");
  if (!importId) {
    return {
      options: [],
      ranked: [],
      duplicates: [],
      rejected: [],
      stages: { ramKits: 0, fitting: 0, fittingSoldAsKit: 0, fittingSoldAsKitOrParts: 0, eligible: 0 },
      notes: [],
      noMatch: "RAM's product data hasn't been imported yet.",
      rankingUsed: DEFAULT_RANKING,
      liveImportId: null,
      ignoredCorrections: [],
    };
  }

  const { catalog, sales, settings: stored, rules, ranking, pins } = await loadEngineInputs(db, shopId, importId, answers, overrides);
  const settings: EngineSettings = overrides.ramKitsOnly ? { ...stored, assembledKits: "off" } : stored;
  const out = runEngine({ catalog, sales, answers, settings, rules, ranking, pins, audience, onlyKits: overrides.onlyKits });
  return { ...out, liveImportId: importId, ignoredCorrections: catalog.ignoredCorrections };
}

/** Everything the engine reads for these answers (shared by runBuilder and runSwap). */
async function loadEngineInputs(db: D1Database, shopId: string | null, importId: string, answers: Answers, overrides: BuilderOverrides = {}) {
  const [core, fit, corrections, sales, settings, rules, ranking, pins] = await Promise.all([
    loadCore(db, importId),
    loadFit(db, importId, answers),
    loadCorrections(db, shopId),
    loadSales(db, shopId),
    overrides.settings ?? storeSetting<Partial<EngineSettings>>(db, shopId, ENGINE_SETTINGS_KEY).then(mergeSettings),
    overrides.rules ?? storeSetting<Partial<ConnectionRules>>(db, shopId, CONNECTION_RULES_KEY).then(mergeRules),
    overrides.ranking ?? storeSetting<unknown>(db, shopId, RANKING_KEY).then(mergeRanking),
    overrides.pins ?? loadPins(db, shopId),
  ]);
  const products = core.map((p) => {
    const d = fit.devices.get(p.sku);
    const v = fit.vehicles.get(p.sku);
    return d || v ? { ...p, devices: d ?? [], vehicles: v ?? [] } : p;
  });
  return { catalog: buildCatalog(products, corrections), sales, settings, rules, ranking, pins };
}

/**
 * P9 "See other options" for one part of a result kit, on the stored data.
 * `audience` decides who may see swaps: they follow Settings → Assembled kits
 * ("live": everyone; "tester_only": the Kit tester; "off": nobody).
 */
export async function runSwap(
  db: D1Database,
  shopId: string | null,
  answers: Answers,
  kit: Candidate,
  partSku: string,
  audience: Audience,
  kept: KeptDetail[] = [],
): Promise<SwapResult | { unavailable: true }> {
  const importId = await getLiveImportId(db, "shopify");
  if (!importId) return { unavailable: true };
  const inputs = await loadEngineInputs(db, shopId, importId, answers);
  const mode = inputs.settings.assembledKits;
  if (!(mode === "live" || (mode === "tester_only" && audience === "tester"))) return { unavailable: true };
  return otherOptions({ kit, partSku, answers, kept, ...inputs });
}

/**
 * The RAM kits (live data) that hiding this part would also hide: the
 * Builder's own catalog and rule (engine/rank.ts kitsUsingPart), so the
 * warning and the Builder can't disagree.
 */
export async function kitsHiddenWithPart(db: D1Database, shopId: string | null, partSku: string): Promise<string[]> {
  const importId = await getLiveImportId(db, "shopify");
  if (!importId) return [];
  const [core, corrections] = await Promise.all([loadCore(db, importId), loadCorrections(db, shopId)]);
  return kitsUsingPart(buildCatalog(core, corrections).kits.values(), partSku);
}
