// Drizzle schema for the D1 database (binding: DB).
//
// After changing this file run `npm run db:generate` to write the SQL migration
// to /migrations, then `npm run db:migrate:local` to apply it locally.
//
// Pattern follows Uncap Quotes (worker/lib/schema.ts there), trimmed to what
// GPS City needs: shop identity, encrypted tokens, and webhook de-duplication.
import { sql } from "drizzle-orm";
import { sqliteTable, text, integer, index, uniqueIndex } from "drizzle-orm/sqlite-core";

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

export const schema = { shops, webhookEvents };
export type ShopRow = typeof shops.$inferSelect;
export type NewShopRow = typeof shops.$inferInsert;
