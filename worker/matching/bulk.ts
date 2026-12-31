// Reads GPS City's RAM products from Shopify with a BULK OPERATION (R2).
// Shopify API version: 2026-10 (SHOPIFY_API_VERSION).
//
// Docs checked 16 Dec 2026:
//  - https://shopify.dev/docs/api/admin-graphql/2026-10/mutations/bulkOperationRunQuery
//  - https://shopify.dev/docs/apps/build/apis/graphql-admin/bulk-operations/queries
//    (max 5 connections, 2 levels deep; JSONL result, child lines carry
//    __parentId and follow their parent; result URL kept 7 days; bulk
//    operations must be enabled for the app in the Dev Dashboard.)
//  - https://shopify.dev/docs/api/admin-graphql/2026-10/objects/ProductVariant
//    (sku, barcode, availableForSale, updatedAt, contextualPricing; read_products)
//
// Three steps: start the export → check its status (Shopify also sends the
// bulk_operations/finish webhook) → when COMPLETED, stream the JSONL file and
// save each product to shopify_products and each variant to shopify_variants
// (linked to its product). A failed or partial export changes
// nothing. Variants missing from a COMPLETE export are marked deleted (never
// removed), unless the export looks suspiciously small.

import type { Env } from "../env";
import type { ShopRow } from "../lib/schema";
import { adminGraphql, getShopify } from "../lib/shopify";
import { HttpResponseError, type Session } from "@shopify/shopify-api";
import { EXPIRY_BUFFER_MS, getValidOfflineSession, type TokenDeps } from "../lib/tokens";
import { logFailure } from "../lib/log";
import { historyStatements, shopifyChanges, type HistoryEvent, type ShopifyFacts } from "../history/record";
import { DEFAULT_RAM_VENDORS, relinkSafely } from "./relink";

/** Minimal Admin GraphQL caller, so tests can simulate Shopify. */
export type AdminGql = <T>(query: string, variables?: Record<string, unknown>) => Promise<T>;

/**
 * Real caller: the shop's (auto-refreshed) offline token. 10.3: one caller is
 * one job, and it keeps the access it got until that nearly expires (no
 * renewal per call). If Shopify rejects access that looked valid (401), it is
 * renewed once and the call retried once.
 */
export function makeAdminGql(env: Env, shop: ShopRow, deps: TokenDeps = {}): AdminGql {
  const now = deps.now ?? Date.now;
  let session: Session | null = null;
  const current = async () => {
    if (!session || !session.expires || session.expires.getTime() <= now() + EXPIRY_BUFFER_MS) session = await getValidOfflineSession(env, shop, deps);
    return session;
  };
  return async <T>(query: string, variables?: Record<string, unknown>) => {
    const s = await current();
    try {
      return await adminGraphql<T>(getShopify(env), s, query, variables);
    } catch (err) {
      if (!(err instanceof HttpResponseError) || err.response.code !== 401) throw err;
      session = await getValidOfflineSession(env, shop, { ...deps, rejected: s.accessToken });
      return adminGraphql<T>(getShopify(env), session, query, variables);
    }
  };
}

export { DEFAULT_RAM_VENDORS };
/** Don't mark products deleted if a complete export returns fewer than this share of what we have. */
const MIN_SHARE_FOR_DELETIONS = 0.5;
/** D1 takes at most 100 bound values per statement; rows per statement = 100 ÷ columns (products and variants 10 → 10). */
const MAX_BOUND_VALUES = 100;
const ROWS_PER_BATCH = 70;

/** Shopify search query for the RAM vendors, e.g. vendor:'RAM Mount'. */
export function vendorSearch(vendors: string[]): string {
  return vendors
    .map((v) => v.replace(/['"\\]/g, "").trim())
    .filter(Boolean)
    .map((v) => `vendor:'${v}'`)
    .join(" OR ");
}

/**
 * The product's main image as a small copy (at most 160×160, enough for the
 * admin's thumbnail at 2× screens). Admin API 2026-10: Product.featuredMedia →
 * Media.preview (MediaPreviewImage) → image (null until READY) →
 * Image.url(transform: ImageTransformInput). Needs read_products only.
 */
export const IMAGE_FIELD = "image: featuredMedia { preview { image { url(transform: { maxWidth: 160, maxHeight: 160 }) } } }";
/** The picture itself, as a small copy (same transform as IMAGE_FIELD). */
const PREVIEW_URL = "preview { image { url(transform: { maxWidth: 160, maxHeight: 160 }) } }";
/**
 * A variant's own first picture (ProductVariant.media, Admin API 2026-10). In
 * the bulk read it's a nested list (products > variants > media: two levels
 * nested, Shopify's bulk limit; "first" is ignored there, so every picture
 * comes as its own line and the first one per variant is kept).
 */
export const VARIANT_MEDIA_BULK = `media(first: 1) { edges { node { ${PREVIEW_URL} } } }`;
export const VARIANT_MEDIA_NODES = `media(first: 1) { nodes { ${PREVIEW_URL} } }`;

/** Keep an image link only if it's a plain https address (Shopify's CDN); anything else is dropped. */
export function imageUrl(v: unknown): string | null {
  if (typeof v !== "string" || v.length > 2000) return null;
  try {
    return new URL(v).protocol === "https:" ? v : null;
  } catch {
    return null;
  }
}

export function productsBulkQuery(vendors: string[], includePrices: boolean): string {
  const prices = includePrices
    ? `
              priceUs: contextualPricing(context: { country: US }) { price { amount } }
              priceCa: contextualPricing(context: { country: CA }) { price { amount } }`
    : "";
  return `{
  products(query: ${JSON.stringify(vendorSearch(vendors))}) {
    edges {
      node {
        id
        handle
        title
        vendor
        status
        updatedAt
        mpn: metafield(namespace: "mm-google-shopping", key: "mpn") { value }
        availability: metafield(namespace: "custom", key: "availability_type") { value }
        ${IMAGE_FIELD}
        variants {
          edges {
            node {
              id
              sku
              barcode
              availableForSale
              updatedAt${prices}
              ${VARIANT_MEDIA_BULK}
            }
          }
        }
      }
    }
  }
}`;
}

const RUN_MUTATION = `mutation RunProductExport($query: String!) {
  bulkOperationRunQuery(query: $query) {
    bulkOperation { id status }
    userErrors { field message code }
  }
}`;

const STATUS_QUERY = `query ProductExportStatus($id: ID!) {
  bulkOperation(id: $id) { id status errorCode objectCount url partialDataUrl }
}`;

interface RunPayload {
  bulkOperationRunQuery: {
    bulkOperation: { id: string; status: string } | null;
    userErrors: Array<{ field?: string[] | null; message: string; code?: string | null }>;
  };
}
interface StatusPayload {
  bulkOperation: {
    id: string;
    status: string;
    errorCode: string | null;
    objectCount: string | number | null;
    url: string | null;
    partialDataUrl: string | null;
  } | null;
}

export interface StartResult {
  syncId: string;
  bulkOperationId: string;
  pricesIncluded: boolean;
}

/**
 * Start a bulk export of one store's RAM vendors' products. If Shopify refuses the
 * market prices inside a bulk export, it retries once without them.
 */
export async function startProductExport(
  db: D1Database,
  gql: AdminGql,
  opts: { shopId: string; vendors?: string[]; startedBy: string; includePrices?: boolean },
): Promise<StartResult> {
  const vendors = opts.vendors?.length ? opts.vendors : DEFAULT_RAM_VENDORS;
  let includePrices = opts.includePrices ?? true;
  let payload = await gql<RunPayload>(RUN_MUTATION, { query: productsBulkQuery(vendors, includePrices) });
  let note: string | null = null;

  if (includePrices && payload.bulkOperationRunQuery.userErrors.length) {
    note = `Market prices left out: Shopify said "${payload.bulkOperationRunQuery.userErrors.map((e) => e.message).join("; ")}"`;
    includePrices = false;
    payload = await gql<RunPayload>(RUN_MUTATION, { query: productsBulkQuery(vendors, false) });
  }

  const { bulkOperation, userErrors } = payload.bulkOperationRunQuery;
  if (!bulkOperation || userErrors.length) {
    const msg = userErrors.map((e) => e.message).join("; ") || "Shopify did not start the export.";
    throw new Error(`Shopify refused the product export: ${msg}`);
  }

  const syncId = crypto.randomUUID();
  await db
    .prepare("INSERT INTO product_syncs (id, shop_id, kind, bulk_operation_id, status, error, started_by, started_at) VALUES (?, ?, 'bulk', ?, 'running', ?, ?, ?)")
    .bind(syncId, opts.shopId, bulkOperation.id, note, opts.startedBy, Date.now())
    .run();
  return { syncId, bulkOperationId: bulkOperation.id, pricesIncluded: includePrices };
}

export interface CheckResult {
  status: "running" | "completed" | "failed";
  variantsSaved?: number;
  markedDeleted?: number;
  message?: string;
}

/** Check one of this store's exports (`gql` must be the same store's); when it's COMPLETED, read and save the result. Safe to call repeatedly. */
export async function checkProductExport(
  db: D1Database,
  gql: AdminGql,
  shopId: string,
  syncId: string,
  fetchFn: typeof fetch = fetch,
): Promise<CheckResult> {
  const sync = await db
    .prepare("SELECT bulk_operation_id, status, started_at, started_by, variants_saved FROM product_syncs WHERE id = ? AND shop_id = ?")
    .bind(syncId, shopId)
    .first<{ bulk_operation_id: string | null; status: string; started_at: number; started_by: string | null; variants_saved: number | null }>();
  if (!sync || !sync.bulk_operation_id) throw new Error(`Product sync ${syncId} not found`);
  if (sync.status === "completed") return { status: "completed", variantsSaved: sync.variants_saved ?? 0 };
  if (sync.status === "failed") return { status: "failed" };

  const { bulkOperation: op } = await gql<StatusPayload>(STATUS_QUERY, { id: sync.bulk_operation_id });
  if (!op) return finishFailed(db, syncId, "Shopify no longer knows this export.");

  if (op.status === "CREATED" || op.status === "RUNNING") return { status: "running" };
  if (op.status !== "COMPLETED") {
    logFailure("product export", `ended as ${op.status}${op.errorCode ? ` (${op.errorCode})` : ""}`, { syncId });
    return finishFailed(db, syncId, EXPORT_FAILED);
  }

  const objectCount = op.objectCount === null ? null : Number(op.objectCount);
  if (!op.url) {
    // Completed with no results: don't treat every product as deleted.
    await db
      .prepare("UPDATE product_syncs SET status = 'completed', object_count = ?, variants_saved = 0, error = ?, finished_at = ? WHERE id = ?")
      .bind(objectCount ?? 0, "Shopify returned no RAM products. Nothing was marked deleted.", Date.now(), syncId)
      .run();
    return { status: "completed", variantsSaved: 0, markedDeleted: 0, message: "Shopify returned no RAM products." };
  }

  const res = await fetchFn(op.url);
  if (!res.ok || !res.body) {
    logFailure("product export", `result download answered HTTP ${res.status}`, { syncId });
    return finishFailed(db, syncId, EXPORT_FAILED);
  }

  const ctx: SaveContext = { shopId, actor: sync.started_by ?? "system", syncId };
  const saved = await saveJsonl(db, res.body, sync.started_at, ctx);
  const deletion = await markMissingDeleted(db, sync.started_at, saved, ctx);
  await db
    .prepare("UPDATE product_syncs SET status = 'completed', object_count = ?, variants_saved = ?, error = coalesce(error, ?), finished_at = ? WHERE id = ?")
    .bind(objectCount, saved, deletion.note, Date.now(), syncId)
    .run();
  await relinkSafely(db, shopId, ctx.actor); // new product data: recompute the links
  return { status: "completed", variantsSaved: saved, markedDeleted: deletion.marked, message: deletion.note ?? undefined };
}

/** What staff see when Shopify's product export doesn't finish (the technical status is in the server log). */
export const EXPORT_FAILED = "Shopify couldn't finish sending the product list. Nothing was changed. Try again in a few minutes.";

async function finishFailed(db: D1Database, syncId: string, message: string): Promise<CheckResult> {
  await db.prepare("UPDATE product_syncs SET status = 'failed', error = ?, finished_at = ? WHERE id = ?").bind(message, Date.now(), syncId).run();
  return { status: "failed", message };
}

/** Split a byte stream into text lines. */
async function* lines(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder(); // stream mode keeps characters split across chunks intact
  let buf = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      buf += decoder.decode();
      break;
    }
    buf += decoder.decode(value, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf("\n")) !== -1) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line) yield line;
    }
  }
  if (buf.trim()) yield buf.trim();
}

interface ProductLine {
  id: string;
  handle?: string;
  title?: string | null;
  vendor?: string | null;
  status?: string | null;
  mpn?: { value?: string | null } | null;
  availability?: { value?: string | null } | null;
  image?: { preview?: { image?: { url?: string | null } | null } | null } | null;
}
interface VariantLine {
  id: string;
  __parentId: string;
  sku?: string | null;
  barcode?: string | null;
  availableForSale?: boolean | null;
  updatedAt?: string | null;
  priceUs?: { price?: { amount?: string | null } | null } | null;
  priceCa?: { price?: { amount?: string | null } | null } | null;
}
/** A variant's picture line in the bulk file (a nested list item; its parent is the variant). */
interface MediaLine {
  __parentId: string;
  preview?: { image?: { url?: string | null } | null } | null;
}

/**
 * The shape of one input row (one variant joined to its product), in this
 * order. Readers (bulk export, product webhook, local CSV loader) all build
 * rows like this; upsertVariantRows splits each into a product and a variant.
 */
export const UPSERT_COLUMNS = [
  "variant_id",
  "product_id",
  "handle",
  "title",
  "vendor",
  "status",
  "sku",
  "barcode",
  "mpn",
  "availability",
  "available_for_sale",
  "price_us",
  "price_ca",
  "shopify_updated_at",
  // Optional last values: readers without images (the local CSV loader) leave them off.
  "image_url", // the product's main picture
  "variant_image_url", // the variant's own first picture
];

const PRODUCT_COLUMNS = ["id", "shop_id", "numeric_id", "handle", "title", "vendor", "status", "mpn", "availability", "image_url"];
const VARIANT_COLUMNS = ["variant_id", "shop_id", "product_id", "sku", "barcode", "available_for_sale", "price_us", "price_ca", "shopify_updated_at", "image_url"];

/** "gid://shopify/Product/123" → "123" (for admin links); anything else → null. */
export function numericProductId(id: string): string | null {
  const m = /^gid:\/\/shopify\/Product\/(\d+)$/.exec(id);
  return m ? m[1] : null;
}

/**
 * Insert or update rows. A row that belongs to another store is left as it is, and
 * never changes store. One without a store (written by older code while the
 * database was being changed) becomes this store's: Shopify's IDs are never shared.
 */
function upsertSql(db: D1Database, table: string, columns: string[], key: string, rows: unknown[][], syncedAt: number): D1PreparedStatement[] {
  const out: D1PreparedStatement[] = [];
  const rowSql = `(${columns.map(() => "?").join(",")},0,${syncedAt})`;
  const updates = columns
    .filter((c) => c !== key && c !== "shop_id")
    .map((c) => `${c} = excluded.${c}`)
    .join(", ");
  const perStatement = Math.floor(MAX_BOUND_VALUES / columns.length);
  for (let i = 0; i < rows.length; i += perStatement) {
    const chunk = rows.slice(i, i + perStatement);
    out.push(
      db
        .prepare(
          `INSERT INTO ${table} (${columns.join(",")}, deleted, synced_at) VALUES ${chunk.map(() => rowSql).join(",")}
           ON CONFLICT(${key}) DO UPDATE SET ${updates}, deleted = 0, synced_at = excluded.synced_at, shop_id = excluded.shop_id
           WHERE ${table}.shop_id = excluded.shop_id OR ${table}.shop_id IS NULL`,
        )
        .bind(...chunk.flat()),
    );
  }
  return out;
}

/** Products first (each once), then their variants, so every variant's link to its product holds. */
function upsertStatements(db: D1Database, shopId: string, rows: unknown[][], syncedAt: number): D1PreparedStatement[] {
  const products = new Map<string, unknown[]>();
  const variants: unknown[][] = [];
  for (const r of rows) {
    const [variantId, productId, handle, title, vendor, status, sku, barcode, mpn, availability, afs, priceUs, priceCa, updatedAt, image, variantImage] = r;
    products.set(String(productId), [productId, shopId, numericProductId(String(productId)), handle, title, vendor, status, mpn, availability, imageUrl(image)]);
    variants.push([variantId, shopId, productId, sku, barcode, afs, priceUs, priceCa, updatedAt, imageUrl(variantImage)]);
  }
  return [
    ...upsertSql(db, "shopify_products", PRODUCT_COLUMNS, "id", [...products.values()], syncedAt),
    ...upsertSql(db, "shopify_variants", VARIANT_COLUMNS, "variant_id", variants, syncedAt),
  ];
}

/**
 * A product counts as deleted only when every one of its variants is deleted.
 * Pass a product id to update just that product of the store.
 */
export async function refreshProductDeleted(db: D1Database, shopId: string, productId?: string): Promise<void> {
  const live = "EXISTS (SELECT 1 FROM shopify_variants v WHERE v.product_id = shopify_products.id AND v.deleted = 0)";
  const sql = `UPDATE shopify_products SET deleted = CASE WHEN ${live} THEN 0 ELSE 1 END WHERE shop_id = ? AND deleted <> CASE WHEN ${live} THEN 0 ELSE 1 END`;
  if (productId) await db.prepare(`${sql} AND id = ?`).bind(shopId, productId).run();
  else await db.prepare(sql).bind(shopId).run();
}

const str = (v: unknown) => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);

/** Whose products are being saved, and who/what is saving them (for the product history). */
export interface SaveContext {
  shopId: string;
  actor: string; // staff user id, "schedule", "system", "webhook", "cli:local"
  syncId?: string | null; // the product read (product_syncs) this came from
}

const asText = (v: unknown) => (typeof v === "string" ? v : v === null || v === undefined ? null : String(v));

/**
 * History lines for these rows (at most ROWS_PER_BATCH), compared with what is
 * stored now: first read, back after being deleted, or changed. Stock and price
 * are deliberately not compared.
 */
async function shopifyHistory(db: D1Database, rows: unknown[][], syncedAt: number, ctx: SaveContext): Promise<HistoryEvent[]> {
  if (!rows.length) return [];
  const ids = rows.map((r) => String(r[0]));
  const stored = await db
    .prepare(
      `SELECT v.variant_id, v.deleted, v.sku, v.barcode, p.title, p.handle, p.vendor, p.status, p.mpn, p.availability
       FROM shopify_variants v JOIN shopify_products p ON p.id = v.product_id WHERE +v.shop_id = ? AND v.variant_id IN (${ids.map(() => "?").join(",")})`,
    )
    .bind(ctx.shopId, ...ids)
    .all<ShopifyFacts & { variant_id: string; deleted: number }>();
  const byId = new Map(stored.results.map((r) => [r.variant_id, r]));
  const events: HistoryEvent[] = [];
  for (const r of rows) {
    const [variantId, , handle, title, vendor, status, sku, barcode, mpn, availability] = r.map(asText);
    const now: ShopifyFacts = { title, handle, vendor, status, mpn, availability, sku, barcode };
    const base = { at: syncedAt, variantId: variantId!, syncId: ctx.syncId ?? null, actor: ctx.actor };
    const old = byId.get(variantId!);
    if (!old) {
      events.push({ ...base, kind: "shopify_added", summary: "First read from Shopify", details: { title, mpn, status } });
      continue;
    }
    const { words, fields } = shopifyChanges(old, now);
    if (old.deleted) {
      events.push({ ...base, kind: "shopify_back", summary: words.length ? `Back in Shopify; changed: ${words.join(", ")}` : "Back in Shopify", details: { fields } });
    } else if (words.length) {
      events.push({ ...base, kind: "shopify_changed", summary: `Changed in Shopify: ${words.join(", ")}`, details: { fields } });
    }
  }
  return events;
}

/** Save one batch of rows and their history lines together (all-or-nothing). */
async function saveBatch(db: D1Database, rows: unknown[][], syncedAt: number, ctx: SaveContext): Promise<void> {
  const events = await shopifyHistory(db, rows, syncedAt, ctx);
  // History after the upserts: a first-read line needs its variant row to exist.
  await db.batch([...upsertStatements(db, ctx.shopId, rows, syncedAt), ...historyStatements(db, ctx.shopId, events)]);
}

/**
 * History line for every variant of the store matched by `where` (on shopify_variants) that
 * is about to be marked deleted. Put it BEFORE the UPDATE in the same batch.
 */
export function deletedHistoryStmt(db: D1Database, where: string, binds: unknown[], at: number, ctx: SaveContext, summary: string): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO product_history (id, shop_id, at, kind, variant_id, sync_id, actor, summary)
       SELECT lower(hex(randomblob(16))), shop_id, ?, 'shopify_deleted', variant_id, ?, ?, ? FROM shopify_variants WHERE shop_id = ? AND ${where}`,
    )
    .bind(at, ctx.syncId ?? null, ctx.actor, summary, ctx.shopId, ...binds);
}

/**
 * Upsert variant rows (values in UPSERT_COLUMNS order) in batches, marking
 * them seen at `syncedAt`, with their history lines. Also used by the local
 * GPS City CSV loader.
 */
export async function upsertVariantRows(db: D1Database, rows: unknown[][], syncedAt: number, ctx: SaveContext): Promise<void> {
  for (let i = 0; i < rows.length; i += ROWS_PER_BATCH) {
    await saveBatch(db, rows.slice(i, i + ROWS_PER_BATCH), syncedAt, ctx);
  }
}

/** Stream the JSONL result and upsert every variant (joined to its product). Returns variants saved. */
export async function saveJsonl(db: D1Database, body: ReadableStream<Uint8Array>, syncedAt: number, ctx: SaveContext): Promise<number> {
  const products = new Map<string, ProductLine>();
  let pending: unknown[][] = [];
  /** Rows not saved yet, by variant id, so a picture line that follows its variant fills it in. */
  let pendingById = new Map<string, unknown[]>();
  /** Pictures whose variant row was already saved (only if Shopify sends one late): set at the end. */
  const late = new Map<string, string>();
  let saved = 0;

  const flush = async () => {
    if (!pending.length) return;
    await saveBatch(db, pending, syncedAt, ctx);
    saved += pending.length;
    pending = [];
    pendingById = new Map();
  };

  for await (const line of lines(body)) {
    const obj = JSON.parse(line) as ProductLine | VariantLine | MediaLine;
    if (!("__parentId" in obj) || !obj.__parentId) {
      if (typeof (obj as ProductLine).id === "string" && (obj as ProductLine).id.startsWith("gid://shopify/Product/")) products.set((obj as ProductLine).id, obj as ProductLine);
      continue;
    }
    if (obj.__parentId.startsWith("gid://shopify/ProductVariant/")) {
      // A variant's picture: keep the first one only.
      const url = imageUrl((obj as MediaLine).preview?.image?.url);
      if (!url) continue;
      const row = pendingById.get(obj.__parentId);
      if (row) {
        if (row[15] == null) row[15] = url;
      } else if (!late.has(obj.__parentId)) late.set(obj.__parentId, url);
      continue;
    }
    const v = obj as VariantLine;
    const p = products.get(v.__parentId);
    if (!p || typeof v.id !== "string" || !v.id.startsWith("gid://shopify/ProductVariant/")) continue;
    // Save a full batch only now, so the previous variant's picture lines (which follow it) are already in.
    if (pending.length >= ROWS_PER_BATCH) await flush();
    const row = [
      v.id,
      p.id,
      p.handle ?? "",
      str(p.title),
      str(p.vendor),
      str(p.status),
      str(v.sku),
      str(v.barcode),
      str(p.mpn?.value),
      str(p.availability?.value),
      v.availableForSale === null || v.availableForSale === undefined ? null : v.availableForSale ? 1 : 0,
      str(v.priceUs?.price?.amount),
      str(v.priceCa?.price?.amount),
      str(v.updatedAt),
      imageUrl(p.image?.preview?.image?.url),
      null, // the variant's own picture: filled by the picture line that follows, if any
    ];
    pending.push(row);
    pendingById.set(v.id, row);
  }
  await flush();
  if (late.size) {
    const stmts = [...late].map(([id, url]) => db.prepare("UPDATE shopify_variants SET image_url = ? WHERE variant_id = ? AND shop_id = ? AND synced_at = ?").bind(url, id, ctx.shopId, syncedAt));
    for (let i = 0; i < stmts.length; i += 50) await db.batch(stmts.slice(i, i + 50));
  }
  return saved;
}

/** After a COMPLETE export: the store's variants not seen in it are marked deleted, unless the export looks too small. */
async function markMissingDeleted(db: D1Database, syncedAt: number, saved: number, ctx: SaveContext): Promise<{ marked: number; note: string | null }> {
  const before = await db
    .prepare("SELECT count(*) AS n FROM shopify_variants WHERE shop_id = ? AND deleted = 0 AND synced_at < ?")
    .bind(ctx.shopId, syncedAt)
    .first<{ n: number }>();
  const missing = before?.n ?? 0;
  if (missing === 0) return { marked: 0, note: null };
  const knownBefore = missing + saved;
  if (saved < knownBefore * MIN_SHARE_FOR_DELETIONS) {
    return {
      marked: 0,
      note: `Shopify returned ${saved} variants but ${knownBefore} were known, so nothing was marked deleted. Please check.`,
    };
  }
  const [, r] = await db.batch([
    deletedHistoryStmt(db, "deleted = 0 AND synced_at < ?", [syncedAt], Date.now(), ctx, "Not among Shopify's RAM products any more (deleted, or its vendor changed)"),
    db.prepare("UPDATE shopify_variants SET deleted = 1 WHERE shop_id = ? AND deleted = 0 AND synced_at < ?").bind(ctx.shopId, syncedAt),
  ]);
  await refreshProductDeleted(db, ctx.shopId);
  return { marked: r.meta.changes ?? missing, note: null };
}
