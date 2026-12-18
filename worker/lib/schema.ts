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
 * This is a single-store custom app, so RAM data is not split per shop.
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

/** One row per distinct version of a RAM product (content-addressed). */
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
    sku: text("sku").notNull(),
    hash: text("hash")
      .notNull()
      .references(() => ramProductVersions.hash),
  },
  (t) => [primaryKey({ columns: [t.importId, t.sku] }), index("import_products_hash_idx").on(t.hash)],
);

/** Kit contents per product version (from RAM's "components"). */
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
    sku: text("sku").notNull(),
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
  (t) => [index("corrections_sku_field_idx").on(t.sku, t.field)],
);

/** App settings as key/value JSON, including "live_import:<feed>" pointers. */
export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  valueJson: text("value_json").notNull(),
  updatedBy: text("updated_by"),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .default(sql`(unixepoch() * 1000)`),
});

/** Who changed what in the admin, and when. */
export const auditLog = sqliteTable(
  "audit_log",
  {
    id: text("id").primaryKey(),
    actor: text("actor").notNull(), // staff user id, or "schedule"/"system"
    action: text("action").notNull(), // e.g. "correction.add", "import.rollback"
    target: text("target"), // e.g. SKU or import id
    detailsJson: text("details_json"),
    at: integer("at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (t) => [index("audit_log_at_idx").on(t.at), index("audit_log_target_idx").on(t.target)],
);

/* ===================================================================
 * RAM Mount Builder: product matching (R2). GPS City's products as read from
 * Shopify, and the link from each GPS City variant to a RAM SKU.
 * =================================================================== */

/** GPS City's products/variants as last read from Shopify (one row per variant). */
export const shopifyProducts = sqliteTable(
  "shopify_products",
  {
    variantId: text("variant_id").primaryKey(), // gid://shopify/ProductVariant/<id>
    productId: text("product_id").notNull(), // gid://shopify/Product/<id>
    handle: text("handle").notNull(),
    title: text("title"),
    vendor: text("vendor"),
    status: text("status"), // ACTIVE | DRAFT | ARCHIVED
    sku: text("sku"), // GPS City's own SKU: shown to staff, never used to match
    barcode: text("barcode"),
    mpn: text("mpn"), // mm-google-shopping.mpn
    availability: text("availability"), // custom.availability_type (placeholder field name)
    availableForSale: integer("available_for_sale", { mode: "boolean" }),
    // For ranking by price only (never shown to shoppers). Filled later if the
    // bulk export can include market prices: needs checking.
    priceUs: text("price_us"),
    priceCa: text("price_ca"),
    shopifyUpdatedAt: text("shopify_updated_at"), // Shopify's updatedAt (ISO)
    deleted: integer("deleted", { mode: "boolean" }).notNull().default(false),
    syncedAt: integer("synced_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (t) => [
    index("shopify_products_product_idx").on(t.productId),
    index("shopify_products_mpn_idx").on(t.mpn),
    index("shopify_products_barcode_idx").on(t.barcode),
    index("shopify_products_vendor_idx").on(t.vendor),
  ],
);

/** Current result of the matching rules for each GPS City variant. */
export const productLinks = sqliteTable(
  "product_links",
  {
    variantId: text("variant_id").primaryKey(),
    ramSku: text("ram_sku"), // null = not matched
    method: text("method"), // manual | mpn | barcode | null
    problems: text("problems").notNull().default(""), // "|"-joined problem codes (worker/matching/match.ts)
    computedAt: integer("computed_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (t) => [index("product_links_ram_sku_idx").on(t.ramSku)],
);

/** Staff's manual choices; they beat MPN and barcode and survive every sync. History: audit_log. */
export const manualLinks = sqliteTable("manual_links", {
  variantId: text("variant_id").primaryKey(),
  ramSku: text("ram_sku"), // null = staff confirmed "no RAM match"
  reason: text("reason"),
  createdBy: text("created_by").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .default(sql`(unixepoch() * 1000)`),
});

/** Each read of GPS City's products from Shopify (bulk export), for the Overview screen. */
export const productSyncs = sqliteTable(
  "product_syncs",
  {
    id: text("id").primaryKey(),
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
  (t) => [index("product_syncs_started_idx").on(t.startedAt), index("product_syncs_bulk_idx").on(t.bulkOperationId)],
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
  (t) => [index("pins_hides_kit_idx").on(t.kitSku)],
);

export const schema = {
  shops,
  webhookEvents,
  feedImports,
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
  productLinks,
  manualLinks,
  productSyncs,
  pinsHides,
};
export type ShopRow = typeof shops.$inferSelect;
export type NewShopRow = typeof shops.$inferInsert;
export type FeedImportRow = typeof feedImports.$inferSelect;
export type RamProductVersionRow = typeof ramProductVersions.$inferSelect;
export type CorrectionRow = typeof corrections.$inferSelect;
export type ShopifyProductRow = typeof shopifyProducts.$inferSelect;
export type ProductLinkRow = typeof productLinks.$inferSelect;
