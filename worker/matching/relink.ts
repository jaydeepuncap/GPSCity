// Works out and saves the RAM ↔ GPS City links (R2).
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

export const MATCHING_SUMMARY_KEY = "matching_summary";
export const RAM_VENDORS_KEY = "ram_vendors";

export interface MatchingSummary extends MatchStats {
  computedAt: number;
  liveImportId: string | null;
  /** Number of GPS City RAM products carrying each problem */
  problemCounts: Partial<Record<MatchProblem, number>>;
}

/** product_links has 5 columns → 20 rows per statement (D1: 100 values max). */
const ROWS_PER_STATEMENT = 20;

async function ramVendors(db: D1Database): Promise<string[]> {
  const row = await db.prepare("SELECT value_json FROM settings WHERE key = ?").bind(RAM_VENDORS_KEY).first<{ value_json: string }>();
  try {
    const v = row ? JSON.parse(row.value_json) : null;
    if (Array.isArray(v) && v.every((x) => typeof x === "string") && v.length) return v;
  } catch {
    /* fall through to default */
  }
  return ["RAM Mount"];
}

export async function relinkAll(db: D1Database): Promise<MatchingSummary> {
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
         FROM shopify_variants v JOIN shopify_products p ON p.id = v.product_id WHERE v.deleted = 0 ORDER BY v.rowid`,
      )
      .all<GpsVariant>()
  ).results;

  const manual = (await db.prepare("SELECT variant_id AS variantId, ram_sku AS ramSku FROM manual_links").all<ManualLink>()).results;

  const result = matchProducts(ram, gps, { ramVendors: await ramVendors(db), manualLinks: manual });

  const problemCounts: Partial<Record<MatchProblem, number>> = {};
  for (const m of result.matches) for (const p of m.problems) problemCounts[p] = (problemCounts[p] ?? 0) + 1;

  const computedAt = Date.now();
  const summary: MatchingSummary = { ...result.stats, computedAt, liveImportId, problemCounts };

  const rows = result.matches.map((m) => [m.variant.variantId, m.ramSku, m.method, m.problems.join("|"), computedAt]);
  const stmts: D1PreparedStatement[] = [db.prepare("DELETE FROM product_links")];
  for (let i = 0; i < rows.length; i += ROWS_PER_STATEMENT) {
    const chunk = rows.slice(i, i + ROWS_PER_STATEMENT);
    stmts.push(
      db
        .prepare(`INSERT INTO product_links (variant_id, ram_sku, method, problems, computed_at) VALUES ${chunk.map(() => "(?,?,?,?,?)").join(",")}`)
        .bind(...chunk.flat()),
    );
  }
  stmts.push(
    db
      .prepare(
        `INSERT INTO settings (key, value_json, updated_by, updated_at) VALUES (?, ?, 'system', ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
      )
      .bind(MATCHING_SUMMARY_KEY, JSON.stringify(summary), computedAt),
  );
  await db.batch(stmts);
  return summary;
}

/** Relink, but never let a failure break the caller (an import or a sync): log it instead. */
export async function relinkSafely(db: D1Database, actor: string): Promise<MatchingSummary | null> {
  try {
    return await relinkAll(db);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[matching] relink failed:", message);
    await db
      .prepare("INSERT INTO audit_log (id, actor, action, target, details_json, at) VALUES (?, ?, 'matching.relink_failed', NULL, ?, ?)")
      .bind(crypto.randomUUID(), actor, JSON.stringify({ message }), Date.now())
      .run()
      .catch(() => {});
    return null;
  }
}
