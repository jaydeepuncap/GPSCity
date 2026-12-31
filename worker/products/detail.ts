// Products screen (P.3): everything about ONE product, for the details panel.
//
//  - A RAM product: the Part data detail (RAM's value beside the value in use,
//    staff edits, parts, kits that use it), plus how many kits use it, the
//    linked GPS City product(s), pins/hides and the first page of history.
//  - A GPS City-only product: its Shopify data, why it has no match, and its
//    history.
// Everything but RAM's own data is the asking store's only (shopId).
// History for a RAM product = its own lines + the lines of the GPS City
// product(s) linked to it NOW, newest first, 50 at a time ("show more" passes
// the cursor of the last line shown).

import { kitsHiddenWithPart } from "../builder/engine-data";
import { getLiveImportId } from "../import/write";
import { shownStaff } from "../lib/store";
import { GPS_ONLY_LINK } from "./list";
import { partDetail } from "../routes/parts";

export const HISTORY_PAGE = 50;

export interface HistoryLine {
  id: string;
  at: number;
  kind: string;
  actor: string;
  summary: string;
  ramSku: string | null;
  variantId: string | null;
  importId: string | null;
  details: unknown;
}

export interface HistoryPage {
  lines: HistoryLine[];
  /** Pass as `before` to get the next (older) page; null when there is no more. */
  next: string | null;
}

export interface LinkedDetail {
  variantId: string;
  productId: string;
  numericId: string | null;
  /** Small copy of the variant's own first picture on Shopify's CDN, else the product's main picture; null when there's none (or not read yet). */
  imageUrl: string | null;
  handle: string;
  title: string | null;
  vendor: string | null;
  status: string | null;
  gpsSku: string | null;
  mpn: string | null;
  barcode: string | null;
  availability: string | null;
  availableForSale: boolean | null;
  method: string | null;
  problems: string[];
  manual: { ramSku: string | null; reason: string | null; by: string; at: number } | null;
  readAt: number;
}

/** Cursor = "<at>:<rowid>" of the last line shown. */
function parseCursor(before: string | null | undefined): { at: number; rowid: number } | null {
  const m = /^(\d{1,15}):(\d{1,15})$/.exec(before ?? "");
  return m ? { at: Number(m[1]), rowid: Number(m[2]) } : null;
}

export async function historyFor(
  db: D1Database,
  shopId: string,
  who: { ramSku: string } | { variantId: string },
  before?: string | null,
  limit = HISTORY_PAGE,
): Promise<HistoryPage> {
  const cursor = parseCursor(before);
  const where =
    "ramSku" in who
      ? "(h.ram_sku = ?1 OR h.variant_id IN (SELECT variant_id FROM product_links WHERE shop_id = ?5 AND ram_sku = ?1))"
      : "h.variant_id = ?1";
  // "+": find the lines by product, not by going through the whole store's history.
  const key = "ramSku" in who ? who.ramSku : who.variantId;
  const rows = (
    await db
      .prepare(
        `SELECT h.rowid AS rowid, h.id, h.at, h.kind, h.actor, h.summary, h.ram_sku, h.variant_id, h.import_id, h.details_json
         FROM product_history h WHERE ${where} AND (+h.shop_id = ?5 OR (+h.shop_id IS NULL AND h.kind LIKE 'ram!_%' ESCAPE '!')) AND (?2 IS NULL OR h.at < ?2 OR (h.at = ?2 AND h.rowid < ?3))
         ORDER BY h.at DESC, h.rowid DESC LIMIT ?4`,
      )
      .bind(key, cursor?.at ?? null, cursor?.rowid ?? 0, limit + 1, shopId)
      .all<{ rowid: number; id: string; at: number; kind: string; actor: string; summary: string; ram_sku: string | null; variant_id: string | null; import_id: string | null; details_json: string | null }>()
  ).results;
  const more = rows.length > limit;
  const shown = rows.slice(0, limit);
  const last = shown[shown.length - 1];
  const actorOf = await shownStaff(db, shopId, shown.map((r) => r.actor));
  return {
    lines: shown.map((r) => ({
      id: r.id,
      at: r.at,
      kind: r.kind,
      actor: actorOf(r.actor),
      summary: r.summary,
      ramSku: r.ram_sku,
      variantId: r.variant_id,
      importId: r.import_id,
      details: r.details_json ? JSON.parse(r.details_json) : null,
    })),
    next: more && last ? `${last.at}:${last.rowid}` : null,
  };
}

async function linkedDetails(db: D1Database, shopId: string, where: string, ...binds: string[]): Promise<LinkedDetail[]> {
  const rows = await db
    .prepare(
      `SELECT sv.variant_id, sv.product_id, p.numeric_id, p.image_url, sv.image_url AS v_image_url, p.handle, p.title, p.vendor, p.status, sv.sku, p.mpn, sv.barcode, p.availability,
              sv.available_for_sale, sv.synced_at, l.method, l.problems,
              m.ram_sku AS m_ram_sku, m.reason AS m_reason, m.created_by AS m_by, m.created_at AS m_at
       FROM product_links l JOIN shopify_variants sv ON sv.variant_id = l.variant_id AND sv.deleted = 0
       JOIN shopify_products p ON p.id = sv.product_id
       LEFT JOIN manual_links m ON m.variant_id = l.variant_id
       WHERE ${where} AND l.shop_id = ?${binds.length + 1} ORDER BY sv.variant_id`,
    )
    .bind(...binds, shopId)
    .all<Record<string, string | number | null>>();
  return rows.results.map((r) => ({
    variantId: String(r.variant_id),
    productId: String(r.product_id),
    numericId: (r.numeric_id as string | null) ?? null,
    imageUrl: ((r.v_image_url ?? r.image_url) as string | null) ?? null,
    handle: String(r.handle),
    title: (r.title as string | null) ?? null,
    vendor: (r.vendor as string | null) ?? null,
    status: (r.status as string | null) ?? null,
    gpsSku: (r.sku as string | null) ?? null,
    mpn: (r.mpn as string | null) ?? null,
    barcode: (r.barcode as string | null) ?? null,
    availability: (r.availability as string | null) ?? null,
    availableForSale: r.available_for_sale === null ? null : r.available_for_sale === 1,
    method: (r.method as string | null) ?? null,
    problems: r.problems ? String(r.problems).split("|") : [],
    manual: r.m_by ? { ramSku: (r.m_ram_sku as string | null) ?? null, reason: (r.m_reason as string | null) ?? null, by: String(r.m_by), at: Number(r.m_at) } : null,
    readAt: Number(r.synced_at),
  }));
}

/** Everything about one RAM product, or null if it isn't in RAM's live data. */
export async function ramProductDetail(db: D1Database, shopId: string, sku: string) {
  const part = await partDetail(db, shopId, sku);
  if (!part) return null;
  const importId = await getLiveImportId(db, "shopify");
  const usedInCount = await db
    .prepare("SELECT count(DISTINCT i.sku) AS n FROM import_products i JOIN ram_version_parts p ON p.hash = i.hash WHERE i.import_id = ? AND p.part_sku = ?")
    .bind(importId, sku)
    .first<{ n: number }>();
  const pinsHides = (
    await db
      .prepare("SELECT id, action, device_make, device_model, position, reason, created_by, created_at FROM pins_hides WHERE shop_id = ? AND kit_sku = ? ORDER BY created_at, rowid")
      .bind(shopId, sku)
      .all<Record<string, string | number | null>>()
  ).results.map((r) => ({
    id: String(r.id),
    action: String(r.action),
    device: r.device_make ? { make: String(r.device_make), model: String(r.device_model) } : null,
    position: (r.position as number | null) ?? null,
    reason: (r.reason as string | null) ?? null,
    by: String(r.created_by),
    at: Number(r.created_at),
  }));
  // RAM's barcode, when the SKU first appeared in RAM's data, and when the live RAM data arrived (Basic information).
  const facts = await db
    .prepare(
      `SELECT v.barcode, r.first_seen_at, f.finished_at, i.image_url
       FROM import_products i JOIN ram_product_versions v ON v.hash = i.hash
       LEFT JOIN ram_products r ON r.sku = i.sku LEFT JOIN feed_imports f ON f.id = i.import_id
       WHERE i.import_id = ? AND i.sku = ?`,
    )
    .bind(importId, sku)
    .first<{ barcode: string; first_seen_at: number | null; finished_at: number | null; image_url: string | null }>();
  const { history: corrections, ...rest } = part;
  const gpsCity = await linkedDetails(db, shopId, "l.ram_sku = ?1", sku);
  return {
    ...rest,
    barcode: facts?.barcode ?? null,
    firstSeenAt: facts?.first_seen_at ?? null,
    ramDataAt: facts?.finished_at ?? null,
    corrections, // staff edits for this SKU, newest first (the Part data list)
    usedInCount: usedInCount?.n ?? 0,
    gpsCity,
    // RAM's own picture, only when GPS City has no product for it (then the GPS City product's picture is shown instead).
    ramImageUrl: gpsCity.length ? null : facts?.image_url ?? null,
    pinsHides,
    history: await historyFor(db, shopId, { ramSku: sku }),
  };
}

/** Everything about one GPS City-only product (no RAM match), or null if unknown / deleted / linked. */
export async function gpsProductDetail(db: D1Database, shopId: string, variantId: string) {
  // GPS_ONLY_LINK reads the live import id as ?1, so the variant id is ?2.
  const importId = (await getLiveImportId(db, "shopify")) ?? "";
  const [product] = await linkedDetails(db, shopId, `l.variant_id = ?2 AND ${GPS_ONLY_LINK}`, importId, variantId);
  if (!product) return null;
  return { product, history: await historyFor(db, shopId, { variantId }) };
}

/**
 * What hiding this RAM product would hide (P.5, option A), for the warning
 * shown before staff confirm. A complete kit hides only itself. A part also
 * hides every RAM kit that uses it at any level, counted by the Builder's own
 * catalog and rule, plus any combination the Builder would put together with
 * it (those depend on the shopper's answers, so they can't be counted here).
 * `partOf` lists other parts built with it, which are NOT hidden (see below).
 * Null if the SKU isn't in RAM's live data.
 */
export async function hideImpact(
  db: D1Database,
  shopId: string,
  sku: string,
): Promise<{ sku: string; isKit: boolean; kits: Array<{ sku: string; title: string | null }>; partOf: Array<{ sku: string; title: string | null }> } | null> {
  const importId = await getLiveImportId(db, "shopify");
  if (!importId) return null;
  const row = await db
    .prepare("SELECT v.solution_type AS st FROM import_products i JOIN ram_product_versions v ON v.hash = i.hash WHERE i.import_id = ? AND i.sku = ?")
    .bind(importId, sku)
    .first<{ st: string | null }>();
  if (!row) return null;
  if (row.st === "Complete kits") return { sku, isKit: true, kits: [], partOf: [] };
  const skus = await kitsHiddenWithPart(db, shopId, sku);
  const titles = new Map<string, string | null>();
  for (let i = 0; i < skus.length; i += 90) {
    const chunk = skus.slice(i, i + 90);
    const res = await db
      .prepare(`SELECT i.sku AS sku, v.title AS title FROM import_products i JOIN ram_product_versions v ON v.hash = i.hash WHERE i.import_id = ? AND i.sku IN (${chunk.map(() => "?").join(",")})`)
      .bind(importId, ...chunk)
      .all<{ sku: string; title: string | null }>();
    for (const r of res.results) titles.set(r.sku, r.title);
  }
  // Other PARTS (not complete kits) that RAM lists as built with this part, e.g. an
  // arm that comes with this plate. The Builder treats them as single parts, so
  // hiding this part does NOT hide them; the warning names them so staff know.
  const partOf = (
    await db
      .prepare(
        `SELECT DISTINCT i.sku AS sku, v.title AS title FROM import_products i
         JOIN ram_version_parts p ON p.hash = i.hash JOIN ram_product_versions v ON v.hash = i.hash
         WHERE i.import_id = ? AND p.part_sku = ? AND coalesce(v.solution_type, '') <> 'Complete kits' ORDER BY i.sku`,
      )
      .bind(importId, sku)
      .all<{ sku: string; title: string | null }>()
  ).results;
  return { sku, isKit: false, kits: skus.map((k) => ({ sku: k, title: titles.get(k) ?? null })), partOf };
}
