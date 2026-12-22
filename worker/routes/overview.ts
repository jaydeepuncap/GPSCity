// Admin API for the Overview screen (R6). Mounted under /api/overview, behind
// the App Bridge session-token check. Read-only.
//
//   GET /api/overview  → live RAM import, last import attempt, product matching
//                        summary, last product read from Shopify, and a plain-
//                        English "needs attention" list.

import { Hono } from "hono";
import type { HonoEnv } from "../env";
import { getLiveImportId } from "../import/write";
import { MATCHING_SUMMARY_KEY, type MatchingSummary } from "../matching/relink";
import { NIGHTLY_LAST_KEY, type NightlyResult } from "../nightly";
import { getFactsData } from "../builder/question-facts-data";
import { ENGINE_SETTINGS_KEY, mergeSettings, setting } from "../builder/engine-data";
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

const importApi = (r: ImportRow) => ({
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
  startedBy: r.started_by,
  startedAt: r.started_at,
  finishedAt: r.finished_at,
});

export interface Attention {
  level: "critical" | "warning" | "info";
  text: string;
  /** Which screen fixes it */
  screen: "imports" | "matching" | "settings" | "question-flow" | null;
}

export const overviewRoutes = new Hono<HonoEnv>();

overviewRoutes.get("/", async (c) => {
  const db = c.env.DB;
  const now = Date.now();
  const liveId = await getLiveImportId(db, "shopify");
  const live = liveId ? await db.prepare(`SELECT ${IMPORT_COLS} FROM feed_imports WHERE id = ?`).bind(liveId).first<ImportRow>() : null;
  const last = await db
    .prepare(`SELECT ${IMPORT_COLS} FROM feed_imports WHERE feed_type = 'shopify' ORDER BY started_at DESC, rowid DESC LIMIT 1`)
    .first<ImportRow>();
  const summaryRow = await db.prepare("SELECT value_json FROM settings WHERE key = ?").bind(MATCHING_SUMMARY_KEY).first<{ value_json: string }>();
  const matching = parse<MatchingSummary | null>(summaryRow?.value_json, null);
  const read = await db
    .prepare("SELECT id, status, variants_saved, error, started_by, started_at, finished_at FROM product_syncs WHERE kind = 'bulk' ORDER BY started_at DESC LIMIT 1")
    .first<{ id: string; status: string; variants_saved: number | null; error: string | null; started_by: string | null; started_at: number; finished_at: number | null }>();
  const relinkFailures = await db
    .prepare("SELECT count(*) AS n FROM audit_log WHERE action = 'matching.relink_failed' AND at > ?")
    .bind(now - STALE_PRODUCT_READ_DAYS * DAY)
    .first<{ n: number }>();

  const nightlyRow = await db.prepare("SELECT value_json FROM settings WHERE key = ?").bind(NIGHTLY_LAST_KEY).first<{ value_json: string }>();
  const nightly = parse<NightlyResult | null>(nightlyRow?.value_json, null);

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
    attention.push({ level: "warning", text: "GPS City's products haven't been read from Shopify yet, so nothing can be matched.", screen: "matching" });
  } else if (read.status === "failed") {
    attention.push({ level: "critical", text: `The last read of GPS City's products from Shopify failed${read.error ? `: ${read.error}` : "."}`, screen: "matching" });
  } else if (now - read.started_at > STALE_PRODUCT_READ_DAYS * DAY) {
    attention.push({ level: "warning", text: `GPS City's products were last read from Shopify ${days(now - read.started_at)} days ago.`, screen: "matching" });
  }
  // RAM part types in no component group, in the list shoppers use (the published one).
  if (live) {
    try {
      const [flow, data] = await Promise.all([getPublishedFlow(db), getFactsData(db, now)]);
      const text = unmappedMessage(componentMap(flow.flow, data.facts.US));
      const on = mergeSettings(await setting<Partial<EngineSettings>>(db, ENGINE_SETTINGS_KEY)).enabledPaths.includes("component");
      if (text) attention.push(on ? { level: "warning", text, screen: "question-flow" } : { level: "info", text: `${text} This matters once the Component path is switched on.`, screen: "question-flow" });
    } catch (e) {
      console.error("overview: component map", e);
    }
  }
  if (matching) {
    if (matching.ramSkusLinkedTwice > 0) {
      attention.push({ level: "warning", text: `${fmt(matching.ramSkusLinkedTwice)} RAM products are linked to two GPS City products. Staff must choose one.`, screen: "matching" });
    }
    if (matching.unmatched > 0) {
      attention.push({ level: "info", text: `${fmt(matching.unmatched)} GPS City RAM products have no match in RAM's data.`, screen: "matching" });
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

  return c.json({
    liveImport: live ? importApi(live) : null,
    lastImport: last ? importApi(last) : null,
    matching,
    lastProductRead: read
      ? { id: read.id, status: read.status, variantsSaved: read.variants_saved, note: read.error, startedBy: read.started_by, startedAt: read.started_at, finishedAt: read.finished_at }
      : null,
    nightly,
    attention,
  });
});
