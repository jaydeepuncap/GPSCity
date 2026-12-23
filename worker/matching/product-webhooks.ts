// Keeps GPS City's products current during the day (R2), from Shopify webhooks.
// Shopify API version: 2026-10.
//
//  - products/create, products/update: if it's a RAM product (or one we already
//    know), RE-READ that one product from Shopify (safer than trusting the
//    message) and save it. Links are recomputed ONLY if something that matters
//    for matching changed (MPN, barcode, vendor, status, deleted): an ordinary
//    sale changes none of these, so busy days don't trigger heavy work.
//  - products/delete: mark the product's variants deleted, then relink.
//  - bulk_operations/finish: complete the matching product sync straight away.
//
// The subscriptions use include_fields = ["id", "vendor", "updated_at"]
// (https://shopify.dev/docs/apps/build/webhooks/delivery-structure), so the
// payload only tells us WHICH product changed.

import { DEFAULT_RAM_VENDORS, IMAGE_FIELD, imageUrl, UPSERT_COLUMNS, VARIANT_MEDIA_NODES, checkProductExport, deletedHistoryStmt, refreshProductDeleted, upsertVariantRows, type AdminGql, type SaveContext } from "./bulk";
import { relinkSafely, RAM_VENDORS_KEY } from "./relink";

// 10.4 (review N1): variants are read 100 at a time (pageInfo/endCursor) until
// all are read; removals are marked only after a COMPLETE read.
const VARIANTS_PER_PAGE = 100;
/** 25 pages = 2,500 variants, above Shopify's limit per product, so the loop always ends. */
const MAX_VARIANT_PAGES = 25;

const PRODUCT_QUERY = `query ProductForMatching($id: ID!, $after: String) {
  product(id: $id) {
    id
    handle
    title
    vendor
    status
    mpn: metafield(namespace: "mm-google-shopping", key: "mpn") { value }
    availability: metafield(namespace: "custom", key: "availability_type") { value }
    ${IMAGE_FIELD}
    variants(first: ${VARIANTS_PER_PAGE}, after: $after) {
      pageInfo { hasNextPage endCursor }
      nodes {
        id
        sku
        barcode
        availableForSale
        updatedAt
        priceUs: contextualPricing(context: { country: US }) { price { amount } }
        priceCa: contextualPricing(context: { country: CA }) { price { amount } }
        ${VARIANT_MEDIA_NODES}
      }
    }
  }
}`;

interface ProductPayload {
  product: {
    id: string;
    handle: string;
    title: string | null;
    vendor: string | null;
    status: string | null;
    mpn: { value: string | null } | null;
    availability: { value: string | null } | null;
    image?: { preview?: { image?: { url?: string | null } | null } | null } | null;
    variants: {
      pageInfo?: { hasNextPage: boolean; endCursor: string | null } | null;
      nodes: Array<{
        id: string;
        sku: string | null;
        barcode: string | null;
        availableForSale: boolean | null;
        updatedAt: string | null;
        priceUs: { price: { amount: string | null } | null } | null;
        priceCa: { price: { amount: string | null } | null } | null;
        media?: { nodes?: Array<{ preview?: { image?: { url?: string | null } | null } | null }> | null } | null;
      }>;
    };
  } | null;
}

export type ProductWebhookResult =
  | { action: "ignored"; reason: string }
  | { action: "saved" | "deleted"; productId: string; relinkNeeded: boolean };

/** Product history lines from webhooks are credited to "webhook" (an instant Shopify update). */
const WEBHOOK: SaveContext = { actor: "webhook" };

const str = (v: unknown) => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);

/** "123" / 123 / "gid://shopify/Product/123" → "gid://shopify/Product/123" */
export function productGid(id: unknown): string | null {
  if (typeof id === "number" && Number.isInteger(id) && id > 0) return `gid://shopify/Product/${id}`;
  if (typeof id === "string") {
    if (/^gid:\/\/shopify\/Product\/\d+$/.test(id)) return id;
    if (/^\d+$/.test(id)) return `gid://shopify/Product/${id}`;
  }
  return null;
}

async function ramVendors(db: D1Database): Promise<string[]> {
  const row = await db.prepare("SELECT value_json FROM settings WHERE key = ?").bind(RAM_VENDORS_KEY).first<{ value_json: string }>();
  try {
    const v = row ? JSON.parse(row.value_json) : null;
    if (Array.isArray(v) && v.length && v.every((x) => typeof x === "string")) return v;
  } catch {
    /* default below */
  }
  return DEFAULT_RAM_VENDORS;
}

/** Fields that matter for matching, per variant, as one comparable string. */
async function matchingSnapshot(db: D1Database, productId: string): Promise<string> {
  const rows = await db
    .prepare(
      `SELECT v.variant_id, p.vendor, p.status, p.mpn, v.barcode, v.deleted
       FROM shopify_variants v JOIN shopify_products p ON p.id = v.product_id WHERE v.product_id = ? ORDER BY v.variant_id`,
    )
    .bind(productId)
    .all<Record<string, unknown>>();
  return JSON.stringify(rows.results);
}

async function markProductDeleted(db: D1Database, productId: string): Promise<number> {
  const now = Date.now();
  const [, r] = await db.batch([
    deletedHistoryStmt(db, "product_id = ? AND deleted = 0", [productId], now, WEBHOOK, "Deleted in Shopify"),
    db.prepare("UPDATE shopify_variants SET deleted = 1, synced_at = ? WHERE product_id = ? AND deleted = 0").bind(now, productId),
    db.prepare("UPDATE shopify_products SET deleted = 1, synced_at = ? WHERE id = ? AND deleted = 0").bind(now, productId),
  ]);
  return r.meta.changes ?? 0;
}

/**
 * Handle products/create, products/update or products/delete. Saves data
 * inline; the caller recomputes links (relinkSafely) when relinkNeeded.
 */
export async function handleProductWebhook(
  db: D1Database,
  gql: AdminGql,
  topic: string,
  payload: unknown,
): Promise<ProductWebhookResult> {
  const body = (typeof payload === "object" && payload !== null ? payload : {}) as { id?: unknown; vendor?: unknown };
  const productId = productGid(body.id);
  if (!productId) return { action: "ignored", reason: "no product id in the message" };

  if (topic === "PRODUCTS_DELETE") {
    const changed = await markProductDeleted(db, productId);
    return { action: "deleted", productId, relinkNeeded: changed > 0 };
  }

  const known = await db.prepare("SELECT 1 AS x FROM shopify_products WHERE id = ?").bind(productId).first();
  const vendors = (await ramVendors(db)).map((v) => v.toLowerCase());
  const isRam = typeof body.vendor === "string" && vendors.includes(body.vendor.trim().toLowerCase());
  if (!known && !isRam) return { action: "ignored", reason: "not a RAM product" };

  const before = await matchingSnapshot(db, productId);
  const { product } = await gql<ProductPayload>(PRODUCT_QUERY, { id: productId, after: null });
  if (!product) {
    const changed = await markProductDeleted(db, productId);
    return { action: "deleted", productId, relinkNeeded: changed > 0 };
  }
  // Every page of variants first (a failure here throws before anything is
  // written, so Shopify resends the notification).
  const variants = [...product.variants.nodes];
  let page = product.variants.pageInfo;
  let pages = 1;
  while (page?.hasNextPage && page.endCursor && pages < MAX_VARIANT_PAGES) {
    const next = (await gql<ProductPayload>(PRODUCT_QUERY, { id: productId, after: page.endCursor })).product;
    if (!next) break;
    variants.push(...next.variants.nodes);
    page = next.variants.pageInfo;
    pages += 1;
  }
  const complete = !page?.hasNextPage;

  const syncedAt = Date.now();
  const rows = variants.map((v) => [
    v.id,
    product.id,
    product.handle,
    str(product.title),
    str(product.vendor),
    str(product.status),
    str(v.sku),
    str(v.barcode),
    str(product.mpn?.value),
    str(product.availability?.value),
    v.availableForSale === null || v.availableForSale === undefined ? null : v.availableForSale ? 1 : 0,
    str(v.priceUs?.price?.amount),
    str(v.priceCa?.price?.amount),
    str(v.updatedAt),
    imageUrl(product.image?.preview?.image?.url),
    imageUrl(v.media?.nodes?.[0]?.preview?.image?.url),
  ]);
  if (rows.some((r) => r.length !== UPSERT_COLUMNS.length)) throw new Error("variant row shape mismatch");
  await upsertVariantRows(db, rows, syncedAt, WEBHOOK);
  // Variants removed from the product in Shopify: mark deleted (with history),
  // but only when every variant was read; otherwise an unread one would look removed.
  if (complete) {
    await db.batch([
      deletedHistoryStmt(db, "product_id = ? AND synced_at < ? AND deleted = 0", [productId, syncedAt], syncedAt, WEBHOOK, "Removed from its product in Shopify"),
      db.prepare("UPDATE shopify_variants SET deleted = 1 WHERE product_id = ? AND synced_at < ? AND deleted = 0").bind(productId, syncedAt),
    ]);
  }
  await refreshProductDeleted(db, productId);

  const after = await matchingSnapshot(db, productId);
  return { action: "saved", productId, relinkNeeded: before !== after };
}

/** Handle bulk_operations/finish: complete the product sync it belongs to. */
export async function handleBulkFinishWebhook(db: D1Database, gql: AdminGql, payload: unknown): Promise<string> {
  const body = (typeof payload === "object" && payload !== null ? payload : {}) as { admin_graphql_api_id?: unknown };
  const opId = typeof body.admin_graphql_api_id === "string" ? body.admin_graphql_api_id : null;
  if (!opId) return "ignored: no bulk operation id";
  const sync = await db.prepare("SELECT id FROM product_syncs WHERE bulk_operation_id = ? ORDER BY started_at DESC LIMIT 1").bind(opId).first<{ id: string }>();
  if (!sync) return "ignored: not one of our product syncs";
  const r = await checkProductExport(db, gql, sync.id);
  return r.status;
}

export { relinkSafely };
