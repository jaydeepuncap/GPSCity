// Question flow (R4a): the kit facts list (engine/questions/facts.ts) built
// from the database and kept in this Worker's memory, so each shopper answer
// is counted without reading the database again.
//
// What it depends on: the live RAM import, what GPS City sells (product
// links), staff corrections, Builder settings and pins/hides. At most every
// 30 seconds those small inputs are read again and fingerprinted; the list is
// rebuilt only when the fingerprint changes. The big part (every product, with
// every device list and every kit's vehicle list) is read only on a rebuild.
//
// Each store has its own list. A kit that is the same for two stores is kept
// once, and at most MAX_STORES lists stay in memory (the least used one goes).

import { buildCatalog } from "../../engine/catalog";
import { buildFactsList, type FactsList } from "../../engine/questions/facts";
import type { CatalogInput, CorrectionInput, DeviceFit, EngineSettings, Market, PinHide, SaleInfo, VehicleFit } from "../../engine/types";
import { getLiveImportId } from "../import/write";
import { storeSetting } from "../lib/store";
import { ENGINE_SETTINGS_KEY, loadCore, loadCorrections, loadPins, loadSales, mergeSettings } from "./engine-data";

export const FACTS_CHECK_MS = 30_000;
const PAGE = 5000;

export interface FactsData {
  facts: Record<Market, FactsList>;
  /** Builder settings used (which paths are on, etc.) */
  settings: EngineSettings;
  liveImportId: string | null;
  fingerprint: string;
  builtAt: number;
  /** How long the last rebuild took (ms) */
  buildMs: number;
}

/** Stores whose list stays in memory: a Worker has 128 MB. */
export const MAX_STORES = 4;
/** By store ID, least recently used first. */
const cache = new Map<string, { data: FactsData; checkedAt: number }>();

function keep(key: string, entry: { data: FactsData; checkedAt: number }): FactsData {
  cache.delete(key);
  cache.set(key, entry);
  while (cache.size > MAX_STORES) cache.delete(cache.keys().next().value!);
  return entry.data;
}

/** For tests: forget the copies in memory. */
export function clearFactsCache() {
  cache.clear();
}

interface SmallInputs {
  liveImportId: string | null;
  sales: Map<string, SaleInfo>;
  corrections: CorrectionInput[];
  settings: EngineSettings;
  pins: PinHide[];
}

async function loadSmallInputs(db: D1Database, shopId: string | null): Promise<SmallInputs> {
  const [liveImportId, sales, corrections, settings, pins] = await Promise.all([
    getLiveImportId(db, "shopify"),
    loadSales(db, shopId),
    loadCorrections(db, shopId),
    storeSetting<Partial<EngineSettings>>(db, shopId, ENGINE_SETTINGS_KEY).then(mergeSettings),
    loadPins(db, shopId),
  ]);
  return { liveImportId, sales, corrections, settings, pins };
}

/** A short fingerprint of everything the facts list depends on. */
function fingerprintOf(i: SmallInputs): string {
  const sales = [...i.sales.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const text = JSON.stringify([i.liveImportId, sales, i.corrections, i.settings, i.pins]);
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let k = 0; k < text.length; k++) {
    const c = text.charCodeAt(k);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ c, 0x5bd1e995);
  }
  return `${(h1 >>> 0).toString(36)}-${(h2 >>> 0).toString(36)}-${text.length}`;
}

/** Every device entry of every product (kits borrow their holder's), and every KIT's vehicle entries. */
async function loadAllFit(db: D1Database, importId: string) {
  const devices = new Map<string, DeviceFit[]>();
  for (let offset = 0; ; offset += PAGE) {
    const page = await db
      .prepare(
        `SELECT i.sku AS sku, d.make AS make, d.model AS model, d.types AS types, d.best AS best, d.listed AS listed
         FROM import_products i JOIN ram_version_devices d ON d.hash = i.hash
         WHERE i.import_id = ? ORDER BY i.sku, d.make, d.model LIMIT ? OFFSET ?`,
      )
      .bind(importId, PAGE, offset)
      .all<{ sku: string; make: string; model: string; types: string; best: number; listed: number }>();
    for (const r of page.results) {
      const list = devices.get(r.sku) ?? [];
      list.push({ make: r.make, model: r.model, types: r.types ? r.types.split("|") : [], best: !!r.best, listed: !!r.listed, sources: [] });
      devices.set(r.sku, list);
    }
    if (page.results.length < PAGE) break;
  }
  const vehicles = new Map<string, VehicleFit[]>();
  for (let offset = 0; ; offset += PAGE) {
    const page = await db
      .prepare(
        `SELECT i.sku AS sku, x.make AS make, x.model AS model, x.year_from AS year_from, x.year_to AS year_to, x.kind AS kind, x.best AS best
         FROM import_products i JOIN ram_version_vehicles x ON x.hash = i.hash JOIN ram_product_versions v ON v.hash = i.hash
         WHERE i.import_id = ? AND v.solution_type = 'Complete kits' ORDER BY x.id LIMIT ? OFFSET ?`,
      )
      .bind(importId, PAGE, offset)
      .all<{ sku: string; make: string; model: string; year_from: number | null; year_to: number | null; kind: string; best: number }>();
    for (const r of page.results) {
      const list = vehicles.get(r.sku) ?? [];
      list.push({ make: r.make, model: r.model, yearFrom: r.year_from, yearTo: r.year_to, kind: r.kind as VehicleFit["kind"], best: !!r.best });
      vehicles.set(r.sku, list);
    }
    if (page.results.length < PAGE) break;
  }
  return { devices, vehicles };
}

/** Replace each entry of `other` with the matching entry of `first` when they are identical. */
function shareSame<T extends { sku: string }>(first: T[], other: T[]): T[] {
  const bySku = new Map(first.map((x) => [x.sku, x]));
  return other.map((x) => {
    const twin = bySku.get(x.sku);
    return twin && JSON.stringify(twin) === JSON.stringify(x) ? twin : x;
  });
}

const EMPTY_FACTS = (market: Market): FactsList => ({ market, kits: [], components: [], deviceHides: [], notes: ["RAM's product data hasn't been imported yet."] });

async function build(db: D1Database, inputs: SmallInputs, fingerprint: string, now: number): Promise<FactsData> {
  const started = Date.now();
  if (!inputs.liveImportId) {
    return { facts: { US: EMPTY_FACTS("US"), CA: EMPTY_FACTS("CA") }, settings: inputs.settings, liveImportId: null, fingerprint, builtAt: now, buildMs: 0 };
  }
  const [core, fit] = await Promise.all([loadCore(db, inputs.liveImportId), loadAllFit(db, inputs.liveImportId)]);
  // Copies with the full lists; the shared core (used by the Builder) is not changed.
  const products: CatalogInput[] = core.map((p) => ({ ...p, devices: fit.devices.get(p.sku) ?? [], vehicles: fit.vehicles.get(p.sku) ?? [] }));
  const catalog = buildCatalog(products, inputs.corrections);
  const facts = {
    US: buildFactsList(catalog, inputs.sales, inputs.settings, inputs.pins, "US"),
    CA: buildFactsList(catalog, inputs.sales, inputs.settings, inputs.pins, "CA"),
  };
  // Entries that are the same as another store's: keep one copy.
  for (const { data } of cache.values()) {
    if (data.liveImportId !== inputs.liveImportId) continue;
    facts.US.kits = shareSame(data.facts.US.kits, facts.US.kits);
    facts.US.components = shareSame(data.facts.US.components, facts.US.components);
  }
  // Most entries are the same in both markets: keep one copy of those (halves the memory).
  facts.CA.kits = shareSame(facts.US.kits, facts.CA.kits);
  facts.CA.components = shareSame(facts.US.components, facts.CA.components);
  return { facts, settings: inputs.settings, liveImportId: inputs.liveImportId, fingerprint, builtAt: now, buildMs: Date.now() - started };
}

/**
 * The kit facts lists (US and Canada) of one store, for the question flow. Rebuilt only when
 * the RAM import, product links, corrections, settings or pins/hides change;
 * those are checked at most every 30 seconds.
 */
export async function getFactsData(db: D1Database, shopId: string | null, now: number = Date.now()): Promise<FactsData> {
  const key = shopId ?? "";
  const known = cache.get(key);
  if (known && now - known.checkedAt < FACTS_CHECK_MS) return keep(key, known);
  const inputs = await loadSmallInputs(db, shopId);
  const fingerprint = fingerprintOf(inputs);
  if (known && known.data.fingerprint === fingerprint) return keep(key, { data: { ...known.data, settings: inputs.settings }, checkedAt: now });
  return keep(key, { data: await build(db, inputs, fingerprint, now), checkedAt: now });
}
