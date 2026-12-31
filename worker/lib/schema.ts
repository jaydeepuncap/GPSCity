// Drizzle schema for the D1 database (binding: DB).
//
// After changing this file run `npm run db:generate` to write the SQL migration
// to /migrations, then `npm run db:migrate:local` to apply it locally.
//
// Pattern follows Uncap Quotes (worker/lib/schema.ts there), trimmed to what
// GPS City needs: shop identity, encrypted tokens, and webhook de-duplication.
import { sql } from "drizzle-orm";
import { sqliteTable, text, integer, index, uniqueIndex, primaryKey } from "drizzle-orm/sqlite-core";

const timestamps = {
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .default(sql`(unixepoch() * 1000)`),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .default(sql`(unixepoch() * 1000)`),
};

/**
 * One row per installed store.
 *
 * access_token and refresh_token are ALWAYS stored encrypted (AES-GCM, see
 * lib/token-crypto.ts) — never write a plaintext token to these columns.
 * The sentinel "REVOKED" marks a token voided by app/uninstalled.
 */
export const shops = sqliteTable(
  "shops",
  {
    id: text("id").primaryKey(), // Shopify Shop ID (numeric part of the GID)
    shopifyGid: text("shopify_gid"), // gid://shopify/Shop/<id>
    domain: text("domain").notNull(), // <store>.myshopify.com — identity for Admin API / OAuth

    // Expiring offline token set (encrypted at rest).
    accessToken: text("access_token").notNull(),
    scope: text("scope").notNull().default(""),
    tokenExpiresAt: integer("token_expires_at", { mode: "timestamp_ms" }),
    refreshToken: text("refresh_token"),
    refreshTokenExpiresAt: integer("refresh_token_expires_at", { mode: "timestamp_ms" }),

    // Shop profile (from the Admin API `shop` query at install / shop/update).
    name: text("name"),
    email: text("email"),
    currency: text("currency"),
    countryCode: text("country_code"),
    planName: text("plan_name"),

    isActive: integer("is_active", { mode: "boolean" }).notNull().default(true),
    installedAt: integer("installed_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
    uninstalledAt: integer("uninstalled_at", { mode: "timestamp_ms" }),
    ...timestamps,
  },
  (t) => [uniqueIndex("shops_domain_idx").on(t.domain)],
);

/**
 * Which store a row belongs to: shops.id (several stores of one organization
 * share this database, each with its own data). Null = RAM's data, common to
 * all stores (e.g. "added by a RAM update"). Every save of a store's row names
 * the store (lib/store.ts).
 *
 * Deliberately NOT a database link to shops: erasing a store deletes its rows
 * table by table (webhook-handlers.ts), so no change to the shops table can
 * ever take other rows with it.
 */
const shopId = () => text("shop_id");

/**
 * One row per Shopify webhook delivery, used to skip duplicates.
 * id = X-Shopify-Webhook-Id; (topic, event_id) is unique so a second delivery
 * of the same change (X-Shopify-Event-Id) is skipped too.
 */
export const webhookEvents = sqliteTable(
  "webhook_events",
  {
    id: text("id").primaryKey(), // X-Shopify-Webhook-Id
    shopId: text("shop_id").references(() => shops.id, { onDelete: "cascade" }),
    topic: text("topic").notNull(),
    eventId: text("event_id"), // X-Shopify-Event-Id
    status: text("status").notNull().default("received"),
    error: text("error"),
    receivedAt: integer("received_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
    processedAt: integer("processed_at", { mode: "timestamp_ms" }),
  },
  (t) => [
    index("webhook_events_shop_topic_idx").on(t.shopId, t.topic),
    index("webhook_events_received_idx").on(t.receivedAt),
    uniqueIndex("webhook_events_topic_event_idx").on(t.topic, t.eventId),
  ],
);

/* ===================================================================
 * RAM Mount Builder: nightly RAM feed import (R1) and staff corrections (R8).
 *
 * RAM's data is common to every store, so it is not split per shop.
 *
 * Versioning: every distinct version of a RAM product is stored ONCE in
 * ram_product_versions, keyed by a content fingerprint (hash of its clean
 * record). An import is just the list of versions it contains
 * (import_products). Going live or rolling back = pointing the
 * "live_import:<feed>" setting at an import: one write, no copying.
 * =================================================================== */

/** One row per import run. */
export const feedImports = sqliteTable(
  "feed_imports",
  {
    id: text("id").primaryKey(), // random id
    feedType: text("feed_type").notNull(), // "shopify" | "sellable" | "discontinued"
    source: text("source").notNull(), // "api" | "file"
    fileKey: text("file_key"), // R2 object key of the stored feed file
    fileName: text("file_name"),
    fileGeneratedAt: text("file_generated_at"), // header generated_at, as RAM wrote it
    fileBytes: integer("file_bytes"),
    // running | validating | live | rejected | failed | archived | rolled_back
    status: text("status").notNull().default("running"),
    productsTotal: integer("products_total"),
    productsAdded: integer("products_added"),
    productsChanged: integer("products_changed"),
    productsRemoved: integer("products_removed"),
    countsJson: text("counts_json"), // kits, kits with parts, part refs, devices, ...
    problemsJson: text("problems_json"), // plain-English reasons for rejection/failure
    warningsCount: integer("warnings_count").notNull().default(0),
    startedBy: text("started_by"), // "schedule" or staff user id
    startedAt: integer("started_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
    finishedAt: integer("finished_at", { mode: "timestamp_ms" }),
  },
  (t) => [index("feed_imports_feed_started_idx").on(t.feedType, t.startedAt), index("feed_imports_status_idx").on(t.status)],
);

/**
 * One row per RAM part number (SKU) ever seen in any of RAM's files. This is
 * the "ID" every other table links to (staff corrections, GPS City links,
 * history). Rows are never deleted: a SKU RAM drops stays here, so its history
 * and staff edits keep pointing at something. Whether it is in RAM's file
 * TODAY comes from the live import (import_products), not from this table.
 *
 * RAM's SKU is RAM's own permanent code, so it is the key. RAM's file also
 * carries RAM's own Shopify product ids; those belong to RAM's store, not GPS
 * City's, and are not used.
 */
export const ramProducts = sqliteTable("ram_products", {
  sku: text("sku").primaryKey(),
  firstSeenAt: integer("first_seen_at", { mode: "timestamp_ms" })
    .notNull()
    .default(sql`(unixepoch() * 1000)`),
});

/**
 * One row per distinct version of a RAM product (content-addressed).
 *
 * `sku` deliberately has NO database link to ram_products: adding one means
 * rebuilding this table, and Cloudflare warns that dropping a parent table
 * deletes its linked rows (here every version's parts/devices/vehicles/
 * locations). Each version is reached through import_products, which IS
 * linked to ram_products.
 */
export const ramProductVersions = sqliteTable(
  "ram_product_versions",
  {
    hash: text("hash").primaryKey(), // fingerprint of the clean record
    sku: text("sku").notNull(),
    barcode: text("barcode").notNull(),
    title: text("title").notNull(),
    solutionType: text("solution_type"),
    isLegacy: integer("is_legacy", { mode: "boolean" }).notNull().default(false),
    ballSize: text("ball_size"),
    drilling: text("drilling").notNull(), // required | not_needed | unknown
    dataJson: text("data_json").notNull(), // full clean record (worker/import/normalise.ts)
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (t) => [index("ram_versions_sku_idx").on(t.sku), index("ram_versions_barcode_idx").on(t.barcode)],
);

/** Which product version belongs to which import. */
export const importProducts = sqliteTable(
  "import_products",
  {
    importId: text("import_id")
      .notNull()
      .references(() => feedImports.id, { onDelete: "cascade" }),
    sku: text("sku")
      .notNull()
      .references(() => ramProducts.sku),
    hash: text("hash")
      .notNull()
      .references(() => ramProductVersions.hash),
    // RAM's first picture of the product in this import (https link on RAM's
    // image server), or null. Outside the fingerprint, so a changed picture
    // isn't a RAM change. Migration 0010.
    imageUrl: text("image_url"),
  },
  (t) => [primaryKey({ columns: [t.importId, t.sku] }), index("import_products_hash_idx").on(t.hash)],
);

/**
 * Kit contents per product version (from RAM's "components").
 * part_sku has NO database link on purpose: RAM's file sometimes lists parts
 * that are not in the file (counted as brokenPartReferences), and a hard link
 * would make the whole import fail.
 */
export const ramVersionParts = sqliteTable(
  "ram_version_parts",
  {
    hash: text("hash")
      .notNull()
      .references(() => ramProductVersions.hash, { onDelete: "cascade" }),
    partSku: text("part_sku").notNull(),
    position: integer("position").notNull(), // RAM's order; it carries no meaning
  },
  (t) => [primaryKey({ columns: [t.hash, t.partSku] }), index("ram_version_parts_part_idx").on(t.partSku)],
);

/** Device fit per product version. */
export const ramVersionDevices = sqliteTable(
  "ram_version_devices",
  {
    hash: text("hash")
      .notNull()
      .references(() => ramProductVersions.hash, { onDelete: "cascade" }),
    make: text("make").notNull(),
    model: text("model").notNull(),
    types: text("types").notNull().default(""), // "|"-joined device types; empty if unknown
    best: integer("best", { mode: "boolean" }).notNull().default(false), // RAM best-fit list
    listed: integer("listed", { mode: "boolean" }).notNull().default(true), // in RAM's main lists
  },
  (t) => [primaryKey({ columns: [t.hash, t.make, t.model] }), index("ram_version_devices_device_idx").on(t.make, t.model)],
);

/** Vehicle fit per product version, as year ranges. */
export const ramVersionVehicles = sqliteTable(
  "ram_version_vehicles",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    hash: text("hash")
      .notNull()
      .references(() => ramProductVersions.hash, { onDelete: "cascade" }),
    make: text("make").notNull(),
    model: text("model").notNull(),
    yearFrom: integer("year_from"), // null = RAM gave no year
    yearTo: integer("year_to"),
    kind: text("kind").notNull(), // car_truck | motorcycle
    best: integer("best", { mode: "boolean" }).notNull().default(false),
  },
  (t) => [index("ram_version_vehicles_hash_idx").on(t.hash), index("ram_version_vehicles_vehicle_idx").on(t.make, t.model)],
);

/** Mounting locations per product version (RAM's field called "vehicle"). */
export const ramVersionLocations = sqliteTable(
  "ram_version_locations",
  {
    hash: text("hash")
      .notNull()
      .references(() => ramProductVersions.hash, { onDelete: "cascade" }),
    area: text("area").notNull(), // e.g. "Car & Truck"
    spot: text("spot").notNull().default(""), // e.g. "Dashboard"; empty if RAM gives only an area
  },
  (t) => [primaryKey({ columns: [t.hash, t.area, t.spot] }), index("ram_version_locations_loc_idx").on(t.area, t.spot)],
);

/**
 * Staff corrections to RAM's data (R8). Keyed by SKU, so they apply to every
 * import, past and future. NEVER deleted by an import; "undo" sets undone_*.
 */
export const corrections = sqliteTable(
  "corrections",
  {
    id: text("id").primaryKey(),
    shopId: shopId(),
    sku: text("sku")
      .notNull()
      .references(() => ramProducts.sku),
    field: text("field").notNull(), // e.g. "partTypes", "ballSize", "holePatterns", "locations", "drilling", "devices"
    valueJson: text("value_json").notNull(), // the corrected value
    reason: text("reason"),
    createdBy: text("created_by").notNull(), // staff user id
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
    undoneBy: text("undone_by"),
    undoneAt: integer("undone_at", { mode: "timestamp_ms" }),
  },
  (t) => [index("corrections_sku_field_idx").on(t.sku, t.field), index("corrections_shop_idx").on(t.shopId, t.sku)],
);

/**
 * Settings as key/value JSON, one set per store. shop_id "" = for the whole app:
 * RAM's data ("live_import:<feed>", "ram_etag:<feed>", "import_limits") and the
 * token-renewal markers ("token_lock:<store address>").
 */
export const settings = sqliteTable(
  "settings",
  {
    shopId: text("shop_id").notNull().default(""), // "" = for the whole app
    key: text("key").notNull(),
    valueJson: text("value_json").notNull(),
    updatedBy: text("updated_by"),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (t) => [primaryKey({ columns: [t.shopId, t.key] })],
);

/** Who changed what in the admin, and when. */
export const auditLog = sqliteTable(
  "audit_log",
  {
    id: text("id").primaryKey(),
    shopId: shopId(), // null = automatic, for no store (e.g. a nightly RAM update)
    actor: text("actor").notNull(), // staff user id, or "schedule"/"system"
    action: text("action").notNull(), // e.g. "correction.add", "import.rollback"
    target: text("target"), // e.g. SKU or import id
    detailsJson: text("details_json"),
    at: integer("at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (t) => [index("audit_log_at_idx").on(t.at), index("audit_log_target_idx").on(t.target), index("audit_log_shop_idx").on(t.shopId, t.at)],
);

/* ===================================================================
 * RAM Mount Builder: product matching (R2). GPS City's products as read from
 * Shopify, and the link from each GPS City variant to a RAM SKU.
 * =================================================================== */

/**
 * GPS City's products as last read from Shopify (one row per PRODUCT).
 * Shopify API version 2026-10. Only products from the RAM vendors are read.
 */
export const shopifyProducts = sqliteTable(
  "shopify_products",
  {
    id: text("id").primaryKey(), // gid://shopify/Product/<id> (or "csv:<handle>" from the local CSV loader)
    shopId: shopId(),
    // The number at the end of the GID: Shopify admin links use it
    // (shopify:admin/products/<number>). Null for local CSV rows.
    numericId: text("numeric_id"),
    handle: text("handle").notNull(),
    title: text("title"),
    vendor: text("vendor"),
    status: text("status"), // ACTIVE | DRAFT | ARCHIVED
    mpn: text("mpn"), // product metafield mm-google-shopping.mpn
    availability: text("availability"), // product metafield custom.availability_type (placeholder field name)
    // Link to a small copy (max 160×160) of the product's main image on Shopify's
    // CDN: featuredMedia.preview.image.url(transform). Null when there's no image.
    imageUrl: text("image_url"),
    deleted: integer("deleted", { mode: "boolean" }).notNull().default(false), // true when every variant is deleted
    syncedAt: integer("synced_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (t) => [
    index("shopify_products_mpn_idx").on(t.mpn),
    index("shopify_products_vendor_idx").on(t.vendor),
    index("shopify_products_handle_idx").on(t.handle),
    index("shopify_products_shop_idx").on(t.shopId),
  ],
);

/** GPS City's variants (what a shopper actually buys), each linked to its product. */
export const shopifyVariants = sqliteTable(
  "shopify_variants",
  {
    variantId: text("variant_id").primaryKey(), // gid://shopify/ProductVariant/<id>
    shopId: shopId(),
    productId: text("product_id")
      .notNull()
      .references(() => shopifyProducts.id, { onDelete: "cascade" }),
    sku: text("sku"), // GPS City's own SKU: shown to staff, never used to match
    barcode: text("barcode"),
    availableForSale: integer("available_for_sale", { mode: "boolean" }),
    // For ranking by price only (never shown to shoppers). Filled later if the
    // bulk export can include market prices: needs checking.
    priceUs: text("price_us"),
    priceCa: text("price_ca"),
    shopifyUpdatedAt: text("shopify_updated_at"), // Shopify's variant updatedAt (ISO)
    // The variant's own first picture (small copy, max 160×160): ProductVariant.media
    // → preview.image.url(transform). Null when it has none: the page then uses
    // the product's main picture (shopify_products.image_url).
    imageUrl: text("image_url"),
    deleted: integer("deleted", { mode: "boolean" }).notNull().default(false),
    syncedAt: integer("synced_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (t) => [
    index("shopify_variants_product_idx").on(t.productId),
    index("shopify_variants_barcode_idx").on(t.barcode),
    index("shopify_variants_sku_idx").on(t.sku),
    index("shopify_variants_shop_idx").on(t.shopId),
  ],
);

/** Current result of the matching rules for each GPS City variant. */
export const productLinks = sqliteTable(
  "product_links",
  {
    variantId: text("variant_id")
      .primaryKey()
      .references(() => shopifyVariants.variantId, { onDelete: "cascade" }),
    shopId: shopId(),
    ramSku: text("ram_sku").references(() => ramProducts.sku), // null = not matched
    method: text("method"), // manual | mpn | barcode | null
    problems: text("problems").notNull().default(""), // "|"-joined problem codes (worker/matching/match.ts)
    computedAt: integer("computed_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (t) => [index("product_links_ram_sku_idx").on(t.ramSku), index("product_links_shop_idx").on(t.shopId, t.ramSku)],
);

/** Staff's manual choices; they beat MPN and barcode and survive every sync. History: product_history. */
export const manualLinks = sqliteTable(
  "manual_links",
  {
    variantId: text("variant_id")
      .primaryKey()
      .references(() => shopifyVariants.variantId, { onDelete: "cascade" }),
    shopId: shopId(),
    ramSku: text("ram_sku").references(() => ramProducts.sku), // null = staff confirmed "no RAM match"
    reason: text("reason"),
    createdBy: text("created_by").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (t) => [index("manual_links_shop_idx").on(t.shopId)],
);

/** Each read of GPS City's products from Shopify (bulk export), for the Overview screen. */
export const productSyncs = sqliteTable(
  "product_syncs",
  {
    id: text("id").primaryKey(),
    shopId: shopId(),
    kind: text("kind").notNull(), // "bulk" (full read) | "webhook" (one product)
    bulkOperationId: text("bulk_operation_id"), // gid://shopify/BulkOperation/<id>
    status: text("status").notNull().default("running"), // running | completed | failed
    objectCount: integer("object_count"),
    variantsSaved: integer("variants_saved"),
    error: text("error"),
    startedBy: text("started_by"),
    startedAt: integer("started_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
    finishedAt: integer("finished_at", { mode: "timestamp_ms" }),
  },
  (t) => [index("product_syncs_started_idx").on(t.startedAt), index("product_syncs_bulk_idx").on(t.bulkOperationId), index("product_syncs_shop_idx").on(t.shopId, t.startedAt)],
);

/**
 * RAM Mount Builder: staff pins and hides (R10 Rules and ranking). A pin moves a
 * kit up (position 1 = top); a hide removes it. Everywhere (device null) or for
 * one device only. Removing a row undoes it; history is in audit_log.
 */
export const pinsHides = sqliteTable(
  "pins_hides",
  {
    id: text("id").primaryKey(),
    shopId: shopId(),
    kitSku: text("kit_sku").notNull(), // RAM kit SKU (or an assembled kit's part list)
    action: text("action").notNull(), // pin | hide
    deviceMake: text("device_make"), // null = everywhere
    deviceModel: text("device_model"),
    position: integer("position"), // pins only; 1 = top
    reason: text("reason"),
    createdBy: text("created_by").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (t) => [index("pins_hides_kit_idx").on(t.kitSku), index("pins_hides_shop_idx").on(t.shopId, t.kitSku)],
);

/**
 * One row per event in a product's life, for the History timeline on the
 * Products screen. Linked to the RAM part (ram_sku) and/or the GPS City
 * variant (variant_id), and to the RAM update or product read that caused it.
 * Written by the app (P.2); never edited. Staff ids are Shopify staff user ids.
 */
export const productHistory = sqliteTable(
  "product_history",
  {
    id: text("id").primaryKey(),
    shopId: shopId(), // null = a line about RAM's data (ram_added, ram_changed, ram_removed, ram_back)
    at: integer("at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
    // ram_added | ram_changed | ram_removed | ram_back | shopify_added | shopify_changed | shopify_deleted |
    // link_changed | manual_link | manual_link_removed | correction_added | correction_undone |
    // hidden | unhidden | pinned | unpinned
    kind: text("kind").notNull(),
    ramSku: text("ram_sku").references(() => ramProducts.sku),
    variantId: text("variant_id").references(() => shopifyVariants.variantId, { onDelete: "cascade" }),
    importId: text("import_id").references(() => feedImports.id, { onDelete: "set null" }),
    syncId: text("sync_id").references(() => productSyncs.id, { onDelete: "set null" }),
    actor: text("actor").notNull(), // staff user id, or "schedule" / "system" / "webhook"
    summary: text("summary").notNull(), // plain English, e.g. "RAM changed the title"
    detailsJson: text("details_json"),
  },
  (t) => [
    index("product_history_ram_sku_idx").on(t.ramSku, t.at),
    index("product_history_variant_idx").on(t.variantId, t.at),
    index("product_history_at_idx").on(t.at),
    index("product_history_shop_idx").on(t.shopId, t.at),
  ],
);

/**
 * Question flow (R4a, R14): each PUBLISHED version of the Builder's question
 * list (engine/questions/flow.ts). Never edited or deleted, so any version can
 * be restored. The store's highest version number is the one shoppers get; Restore
 * makes a draft, and publishing it adds a new version.
 */
export const questionFlowVersions = sqliteTable(
  "question_flow_versions",
  {
    shopId: text("shop_id").notNull().default(""),
    version: integer("version").notNull(), // 1, 2, 3... for each store
    flowJson: text("flow_json").notNull(),
    summary: text("summary").notNull(), // plain English: what changed
    publishedBy: text("published_by").notNull(), // Shopify staff user id (ID token "sub"), or "system"
    publishedAt: integer("published_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
    restoredFrom: integer("restored_from"), // version it was restored from, if any
  },
  (t) => [primaryKey({ columns: [t.shopId, t.version] })],
);

/**
 * The one draft of the question list each store's staff are editing. Shoppers
 * never see it. `revision` goes up by one on every save, so two people can't
 * overwrite each other's changes without noticing.
 */
export const questionFlowDraft = sqliteTable(
  "question_flow_draft",
  {
    shopId: text("shop_id").notNull().default("").primaryKey(),
    id: integer("id").notNull().default(1), // always 1
    flowJson: text("flow_json").notNull(),
    basedOnVersion: integer("based_on_version").notNull(),
    revision: integer("revision").notNull().default(1),
    updatedBy: text("updated_by").notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
    restoredFrom: integer("restored_from"), // the version Restore copied in, if any (kept until published or discarded)
  },
);

/**
 * Each store's last dead-end check. Publish reuses it only when it was run
 * on exactly the same list (flow_hash), the same RAM and GPS City data
 * (data_fingerprint) and the same switched-on paths; otherwise Publish runs
 * the check again.
 */
export const questionFlowChecks = sqliteTable(
  "question_flow_checks",
  {
    shopId: text("shop_id").notNull().default("").primaryKey(),
    id: integer("id").notNull().default(1), // always 1
    flowHash: text("flow_hash").notNull(), // SHA-256 of the list checked
    dataFingerprint: text("data_fingerprint").notNull(),
    enabledPaths: text("enabled_paths").notNull(), // JSON array
    ok: integer("ok", { mode: "boolean" }).notNull(),
    reportJson: text("report_json").notNull(),
    checkedBy: text("checked_by").notNull(),
    checkedAt: integer("checked_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
);

// P4: RAM's API allows 10 requests a minute per key. The nightly import and
// the Settings "Test key" button share this count: one row per call to RAM,
// rows older than a minute are removed.
export const ramApiCalls = sqliteTable(
  "ram_api_calls",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    at: integer("at").notNull(), // milliseconds since 1970
  },
  (t) => [index("ram_api_calls_at_idx").on(t.at)],
);

export const schema = {
  questionFlowChecks,
  ramApiCalls,
  shops,
  webhookEvents,
  feedImports,
  ramProducts,
  ramProductVersions,
  importProducts,
  ramVersionParts,
  ramVersionDevices,
  ramVersionVehicles,
  ramVersionLocations,
  corrections,
  settings,
  auditLog,
  shopifyProducts,
  shopifyVariants,
  productLinks,
  manualLinks,
  productSyncs,
  pinsHides,
  productHistory,
  questionFlowVersions,
  questionFlowDraft,
};
export type ShopRow = typeof shops.$inferSelect;
export type NewShopRow = typeof shops.$inferInsert;
export type FeedImportRow = typeof feedImports.$inferSelect;
export type RamProductVersionRow = typeof ramProductVersions.$inferSelect;
export type CorrectionRow = typeof corrections.$inferSelect;
export type ShopifyProductRow = typeof shopifyProducts.$inferSelect;
export type ShopifyVariantRow = typeof shopifyVariants.$inferSelect;
export type ProductLinkRow = typeof productLinks.$inferSelect;
