// Works out and saves the RAM ↔ GPS City links (R2).
//
// Everything here is for ONE store; relinkStores does every store in turn (after
// a RAM update, which is common to all of them).
//
// Inputs: RAM's LIVE import (SKU + barcode of each product), GPS City's
// variants from shopify_variants + shopify_products (not deleted) and staff's
// manual links.
// Output: one product_links row per GPS City RAM variant, replaced in ONE D1
// batch (all-or-nothing), plus a summary in settings ("matching_summary") for
// the Overview screen.
//
// Runs after an import goes live, after a product export completes, and (later)
// after a manual link or a product webhook.

import { matchProducts, type GpsVariant, type ManualLink, type MatchProblem, type MatchStats, type RamKey } from "./match";
import { getLiveImportId } from "../import/write";
import { historyStatements, type HistoryEvent } from "../history/record";
import { logFailure } from "../lib/log";
import { auditStmt, saveSettingStmt, storeSetting } from "../lib/store";

export const MATCHING_SUMMARY_KEY = "matching_summary";
export const RAM_VENDORS_KEY = "ram_vendors";

export interface MatchingSummary extends MatchStats {
  computedAt: number;
  liveImportId: string | null;
  /** Number of GPS City RAM products carrying each problem */
  problemCounts: Partial<Record<MatchProblem, number>>;
}

/** product_links has 6 columns → 16 rows per statement (D1: 100 values max). */
const ROWS_PER_STATEMENT = 16;

export const DEFAULT_RAM_VENDORS = ["RAM Mount"];

/** The vendor names this store uses for RAM's products in Shopify (Settings). */
export async function ramVendors(db: D1Database, shopId: string): Promise<string[]> {
  const v = await storeSetting<unknown>(db, shopId, RAM_VENDORS_KEY);
  return Array.isArray(v) && v.length && v.every((x) => typeof x === "string") ? v : DEFAULT_RAM_VENDORS;
}

const METHOD_WORDS: Record<string, string> = { mpn: "by MPN", barcode: "by barcode", manual: "chosen by staff" };
const how = (method: string | null) => (method ? ` (${METHOD_WORDS[method] ?? method})` : "");

/**
 * History lines for matches that changed: a first match (or first "no match"),
 * a new RAM SKU, or a lost match. A different method for the SAME SKU is not
 * logged (the staff action that caused it has its own line).
 */
function linkEvents(
  old: Map<string, { ram_sku: string | null; method: string | null }>,
  matches: Array<{ variantId: string; ramSku: string | null; method: string | null }>,
  at: number,
  actor: string,
): HistoryEvent[] {
  const events: HistoryEvent[] = [];
  for (const m of matches) {
    const before = old.get(m.variantId);
    let summary: string | null = null;
    if (!before) summary = m.ramSku ? `Now linked to ${m.ramSku}${how(m.method)}` : "No RAM match found";
    else if (before.ram_sku !== m.ramSku) {
      if (!before.ram_sku) summary = `Now linked to ${m.ramSku}${how(m.method)}`;
      else if (!m.ramSku) summary = `No longer linked to ${before.ram_sku}: no RAM match now`;
      else summary = `Link changed: ${before.ram_sku} → ${m.ramSku}${how(m.method)}`;
    }
    if (!summary) continue;
    events.push({
      at,
      kind: "link_changed",
      ramSku: m.ramSku ?? before?.ram_sku ?? null,
      variantId: m.variantId,
      actor,
      summary,
      details: { from: before ? { ramSku: before.ram_sku, method: before.method } : null, to: { ramSku: m.ramSku, method: m.method } },
    });
  }
  return events;
}

export async function relinkAll(db: D1Database, shopId: string, actor = "system"): Promise<MatchingSummary> {
  const liveImportId = await getLiveImportId(db, "shopify");

  const ram: RamKey[] = liveImportId
    ? (
        await db
          .prepare("SELECT v.sku AS sku, v.barcode AS barcode FROM import_products i JOIN ram_product_versions v ON v.hash = i.hash WHERE i.import_id = ?")
          .bind(liveImportId)
          .all<RamKey>()
      ).results
    : [];

  const gps = (
    await db
      .prepare(
        // ORDER BY v.rowid keeps the order rows were first saved in, as before the products/variants split.
        `SELECT v.variant_id AS variantId, v.product_id AS productId, p.handle AS handle, p.title AS title, p.vendor AS vendor,
                v.sku AS sku, v.barcode AS barcode, p.mpn AS mpn, p.availability AS availability, p.status AS status
         FROM shopify_variants v JOIN shopify_products p ON p.id = v.product_id WHERE v.shop_id = ? AND v.deleted = 0 ORDER BY v.rowid`,
      )
      .bind(shopId)
      .all<GpsVariant>()
  ).results;

  const manual = (await db.prepare("SELECT variant_id AS variantId, ram_sku AS ramSku FROM manual_links WHERE shop_id = ?").bind(shopId).all<ManualLink>()).results;

  const result = matchProducts(ram, gps, { ramVendors: await ramVendors(db, shopId), manualLinks: manual });

  const problemCounts: Partial<Record<MatchProblem, number>> = {};
  for (const m of result.matches) for (const p of m.problems) problemCounts[p] = (problemCounts[p] ?? 0) + 1;

  const computedAt = Date.now();
  const summary: MatchingSummary = { ...result.stats, computedAt, liveImportId, problemCounts };

  const rows = result.matches.map((m) => [m.variant.variantId, shopId, m.ramSku, m.method, m.problems.join("|"), computedAt]);
  const oldLinks = new Map(
    (await db.prepare("SELECT variant_id, ram_sku, method FROM product_links WHERE shop_id = ?").bind(shopId).all<{ variant_id: string; ram_sku: string | null; method: string | null }>()).results.map(
      (r) => [r.variant_id, r],
    ),
  );
  const history = linkEvents(
    oldLinks,
    result.matches.map((m) => ({ variantId: m.variant.variantId, ramSku: m.ramSku, method: m.method })),
    computedAt,
    actor,
  );
  const stmts: D1PreparedStatement[] = [
    // Links without a store: written by older code while the database was being changed.
    db.prepare("DELETE FROM product_links WHERE shop_id = ?1 OR (shop_id IS NULL AND variant_id IN (SELECT variant_id FROM shopify_variants WHERE shop_id = ?1))").bind(shopId),
  ];
  for (let i = 0; i < rows.length; i += ROWS_PER_STATEMENT) {
    const chunk = rows.slice(i, i + ROWS_PER_STATEMENT);
    stmts.push(
      db
        .prepare(`INSERT INTO product_links (variant_id, shop_id, ram_sku, method, problems, computed_at) VALUES ${chunk.map(() => "(?,?,?,?,?,?)").join(",")}`)
        .bind(...chunk.flat()),
    );
  }
  stmts.push(...historyStatements(db, shopId, history)); // after the new links: same batch, all-or-nothing
  stmts.push(saveSettingStmt(db, shopId, MATCHING_SUMMARY_KEY, summary, "system", computedAt));
  await db.batch(stmts);
  return summary;
}

/** Relink, but never let a failure break the caller (an import or a sync): log it instead. */
export async function relinkSafely(db: D1Database, shopId: string, actor: string): Promise<MatchingSummary | null> {
  try {
    return await relinkAll(db, shopId, actor);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[matching] relink failed:", message);
    await auditStmt(db, shopId, actor, "matching.relink_failed", null, { message })
      .run()
      .catch(() => {});
    return null;
  }
}

/**
 * Relink every store, one after the other (RAM's data changed). A store that
 * uninstalled is included, so its links are right if it comes back. One store's
 * failure is logged for that store and doesn't stop the others. Never throws.
 *
 * `by.shopId`: the store whose staff did it. The other stores' history says
 * "system", never another store's staff ID.
 */
export async function relinkStores(db: D1Database, by: { actor: string; shopId: string | null }): Promise<Map<string, MatchingSummary | null>> {
  const out = new Map<string, MatchingSummary | null>();
  try {
    const { results } = await db.prepare("SELECT id FROM shops ORDER BY installed_at, id").all<{ id: string }>();
    for (const { id } of results) out.set(id, await relinkSafely(db, id, by.shopId === null || by.shopId === id ? by.actor : "system"));
  } catch (err) {
    logFailure("relink-stores", err);
  }
  return out;
}
