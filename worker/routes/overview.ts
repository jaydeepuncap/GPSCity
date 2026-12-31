// Admin API for the Overview screen (R6). Mounted under /api/overview, behind
// the App Bridge session-token check. Read-only.
//
//   GET /api/overview  → live RAM import, last import attempt, product matching
//                        summary, last product read from Shopify, and a plain-
//                        English "needs attention" list.

import { Hono } from "hono";
import type { HonoEnv } from "../env";
import { shopIdOf, shownStaff, storeSetting } from "../lib/store";
import { getLiveImportId } from "../import/write";
import { MATCHING_SUMMARY_KEY, RAM_VENDORS_KEY, ramVendors, type MatchingSummary } from "../matching/relink";
import { NIGHTLY_LAST_KEY, type NightlyResult } from "../nightly";
import { getFactsData } from "../builder/question-facts-data";
import { ENGINE_SETTINGS_KEY, mergeSettings } from "../builder/engine-data";
import type { EngineSettings } from "../../engine/types";
import { getPublishedFlow } from "../builder/question-flow-store";
import { componentMap, unmappedMessage } from "../../engine/questions/component-map";

const DAY = 24 * 60 * 60 * 1000;
/** RAM refreshes nightly: warn when the live data is older than this. */
const STALE_IMPORT_DAYS = 2;
/** The nightly product re-check should keep this fresh. */
const STALE_PRODUCT_READ_DAYS = 7;

const parse = <T>(s: string | null | undefined, fallback: T): T => {
  if (!s) return fallback;
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
};
const fmt = (n: number) => n.toLocaleString("en-US");
const days = (ms: number) => Math.floor(ms / DAY);

interface ImportRow {
  id: string;
  feed_type: string;
  source: string;
  file_name: string | null;
  file_generated_at: string | null;
  status: string;
  products_total: number | null;
  products_added: number | null;
  products_changed: number | null;
  products_removed: number | null;
  counts_json: string | null;
  problems_json: string | null;
  warnings_count: number;
  started_by: string | null;
  started_at: number;
  finished_at: number | null;
}
const IMPORT_COLS = `id, feed_type, source, file_name, file_generated_at, status, products_total, products_added, products_changed,
  products_removed, counts_json, problems_json, warnings_count, started_by, started_at, finished_at`;

const importApi = (r: ImportRow, staff: (actor: string) => string) => ({
  id: r.id,
  feedType: r.feed_type,
  source: r.source,
  fileName: r.file_name,
  fileGeneratedAt: r.file_generated_at,
  status: r.status,
  productsTotal: r.products_total,
  added: r.products_added,
  changed: r.products_changed,
  removed: r.products_removed,
  counts: parse<Record<string, number> | null>(r.counts_json, null),
  problems: parse<string[]>(r.problems_json, []),
  warningsCount: r.warnings_count,
  startedBy: r.started_by && staff(r.started_by),
  startedAt: r.started_at,
  finishedAt: r.finished_at,
});

export interface Attention {
  level: "critical" | "warning" | "info";
  text: string;
  /** Which screen fixes it */
  screen: "imports" | "matching" | "settings" | "question-flow" | null;
}

/** A new store sees the "Set up this store" card this long, even when its products are already matched. */
const SETUP_DAYS = 14;

export const overviewRoutes = new Hono<HonoEnv>();

overviewRoutes.get("/", async (c) => {
  const db = c.env.DB;
  const now = Date.now();
  const liveId = await getLiveImportId(db, "shopify");
  const live = liveId ? await db.prepare(`SELECT ${IMPORT_COLS} FROM feed_imports WHERE id = ?`).bind(liveId).first<ImportRow>() : null;
  const last = await db
    .prepare(`SELECT ${IMPORT_COLS} FROM feed_imports WHERE feed_type = 'shopify' ORDER BY started_at DESC, rowid DESC LIMIT 1`)
    .first<ImportRow>();
  const summaryRow = await db.prepare("SELECT value_json FROM settings WHERE shop_id = ? AND key = ?").bind(shopIdOf(c), MATCHING_SUMMARY_KEY).first<{ value_json: string }>();
  const matching = parse<MatchingSummary | null>(summaryRow?.value_json, null);
  const read = await db
    .prepare("SELECT id, status, variants_saved, error, started_by, started_at, finished_at FROM product_syncs WHERE shop_id = ? AND kind = 'bulk' ORDER BY started_at DESC LIMIT 1")
    .bind(shopIdOf(c))
    .first<{ id: string; status: string; variants_saved: number | null; error: string | null; started_by: string | null; started_at: number; finished_at: number | null }>();
  const relinkFailures = await db
    .prepare("SELECT count(*) AS n FROM audit_log WHERE shop_id = ? AND action = 'matching.relink_failed' AND at > ?")
    .bind(shopIdOf(c), now - STALE_PRODUCT_READ_DAYS * DAY)
    .first<{ n: number }>();

  const nightlyRow = await db.prepare("SELECT value_json FROM settings WHERE shop_id = ? AND key = ?").bind(shopIdOf(c), NIGHTLY_LAST_KEY).first<{ value_json: string }>();
  const nightly = parse<NightlyResult | null>(nightlyRow?.value_json, null);

  const shop = await db.prepare("SELECT installed_at FROM shops WHERE id = ?").bind(shopIdOf(c)).first<{ installed_at: number }>();
  const vendors = await ramVendors(db, shopIdOf(c));
  const matched = matching?.matched ?? 0;
  // One product saved by a Shopify message isn't "read": that takes a finished read of all of them.
  const everRead = await db.prepare("SELECT 1 AS x FROM product_syncs WHERE shop_id = ? AND kind = 'bulk' AND status = 'completed' AND variants_saved > 0 LIMIT 1").bind(shopIdOf(c)).first();
  const vendorsSaved = await db.prepare("SELECT updated_at FROM settings WHERE shop_id = ? AND key = ?").bind(shopIdOf(c), RAM_VENDORS_KEY).first<{ updated_at: number }>();
  const setup = everRead && matched && now - (shop?.installed_at ?? 0) > SETUP_DAYS * DAY ? null : { vendors, read: !!everRead, products: matching?.gpsRamProducts ?? 0, matched };

  const attention: Attention[] = [];
  if (nightly) {
    if (nightly.ram.status === "error" || nightly.ram.status === "rejected" || nightly.ram.status === "failed") {
      attention.push({ level: "critical", text: `Last night's RAM import: ${nightly.ram.message}`, screen: "imports" });
    } else if (nightly.ram.status === "no_key") {
      attention.push({ level: "info", text: nightly.ram.message, screen: "settings" });
    }
    if (nightly.products.status === "error") attention.push({ level: "warning", text: `Last night's product re-check: ${nightly.products.message}`, screen: "matching" });
  }
  if (!live) {
    attention.push({ level: "critical", text: "RAM's product data hasn't been imported yet, so the Builder has nothing to show.", screen: "imports" });
  } else {
    const age = now - (live.finished_at ?? live.started_at);
    if (age > STALE_IMPORT_DAYS * DAY) {
      attention.push({ level: "warning", text: `RAM's data was last updated ${days(age)} days ago. RAM updates nightly.`, screen: "imports" });
    }
  }
  if (last && last.id !== liveId && (last.status === "rejected" || last.status === "failed")) {
    const first = parse<string[]>(last.problems_json, [])[0];
    attention.push({
      level: "critical",
      text: `The last import was ${last.status}${first ? `: ${first}` : "."} Yesterday's data is still live.`,
      screen: "imports",
    });
  }
  if (!read) {
    attention.push({ level: "warning", text: "Your store's products haven't been read from Shopify yet, so nothing can be matched.", screen: "matching" });
  } else if (read.status === "failed") {
    attention.push({ level: "critical", text: `The last read of your store's products from Shopify failed${read.error ? `: ${read.error}` : "."}`, screen: "matching" });
  } else if (read.status === "completed" && read.variants_saved === 0) {
    attention.push({
      level: "warning",
      ...((vendorsSaved?.updated_at ?? 0) > read.started_at
        ? { text: "The RAM vendor name was changed after the last read, which found no products. Read the products from Shopify again.", screen: "matching" as const }
        : {
            text: `Shopify found no products with the vendor ${vendors.map((v) => `“${v}”`).join(" or ")}. Check “RAM vendor name(s) in Shopify” in Settings, then read the products again.`,
            screen: "settings" as const,
          }),
    });
  } else if (now - read.started_at > STALE_PRODUCT_READ_DAYS * DAY) {
    attention.push({ level: "warning", text: `Your store's products were last read from Shopify ${days(now - read.started_at)} days ago.`, screen: "matching" });
  }
  // RAM part types in no component group, in the list shoppers use (the published one).
  if (live) {
    try {
      const [flow, data] = await Promise.all([getPublishedFlow(db, shopIdOf(c)), getFactsData(db, shopIdOf(c), now)]);
      const text = unmappedMessage(componentMap(flow.flow, data.facts.US));
      const on = mergeSettings(await storeSetting<Partial<EngineSettings>>(db, shopIdOf(c), ENGINE_SETTINGS_KEY)).enabledPaths.includes("component");
      if (text) attention.push(on ? { level: "warning", text, screen: "question-flow" } : { level: "info", text: `${text} This matters once the Component path is switched on.`, screen: "question-flow" });
    } catch (e) {
      console.error("overview: component map", e);
    }
  }
  if (matching) {
    if (matching.ramSkusLinkedTwice > 0) {
      attention.push({ level: "warning", text: `${fmt(matching.ramSkusLinkedTwice)} RAM products are linked to two store products. Staff must choose one.`, screen: "matching" });
    }
    if (matching.unmatched > 0) {
      attention.push({ level: "info", text: `${fmt(matching.unmatched)} RAM products in your store have no match in RAM's data.`, screen: "matching" });
    }
  }
  if ((relinkFailures?.n ?? 0) > 0) {
    attention.push({ level: "warning", text: "Product links couldn't be recalculated recently. Old links are still in use.", screen: "matching" });
  }
  attention.push({
    level: "info",
    text: "Whether products are sold in Canada isn't known yet (open decision), so the Builder doesn't check the market.",
    screen: "settings",
  });

  const staff = await shownStaff(db, shopIdOf(c), [live?.started_by ?? null, last?.started_by ?? null]);
  return c.json({
    liveImport: live ? importApi(live, staff) : null,
    lastImport: last ? importApi(last, staff) : null,
    matching,
    lastProductRead: read
      ? { id: read.id, status: read.status, variantsSaved: read.variants_saved, note: read.error, startedBy: read.started_by, startedAt: read.started_at, finishedAt: read.finished_at }
      : null,
    nightly,
    setup,
    attention,
  });
});
