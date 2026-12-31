import { eq } from "drizzle-orm";
import type { Env } from "../env";
import type { Db } from "./db";
import { shops, type ShopRow } from "./schema";
import { tokenLockKey } from "./tokens";
import { REVOKED } from "./token-crypto";
import { makeAdminGql } from "../matching/bulk";
import { handleBulkFinishWebhook, handleProductWebhook, relinkSafely } from "../matching/product-webhooks";

/** Extra context some topics need: the Worker env, the verified JSON body, and waitUntil. */
export interface WebhookContext {
  env: Env;
  payload: unknown;
  waitUntil: (p: Promise<unknown>) => void;
  /** When it happened in Shopify (X-Shopify-Triggered-At); a message can arrive much later. */
  triggeredAt?: number | null;
}

/** Room for clocks that differ a little. */
const REINSTALL_MARGIN_MS = 60_000;
/**
 * A late "uninstalled" message: the store got working access from Shopify AFTER
 * it left, so it has the app again. (A row whose access was cleared as finished
 * has no refresh token, and doesn't count.)
 */
const reinstalledSince = (shop: ShopRow, triggeredAt: number | null | undefined) =>
  !!triggeredAt && shop.isActive && !!shop.refreshToken && shop.updatedAt.getTime() > triggeredAt + REINSTALL_MARGIN_MS;

/**
 * Handlers for verified Shopify webhooks (pattern from Uncap Quotes,
 * lib/webhook-handlers.ts + lib/privacy-compliance.ts). Several stores share
 * the app: a message changes only the store it came from. Every handler is
 * idempotent and touches only the database, so it runs inline within
 * Shopify's 5-second response window.
 *
 * Topics (see shopify.app.toml):
 *  - APP_UNINSTALLED        → deactivate the shop and void its tokens
 *  - CUSTOMERS_DATA_REQUEST → GPS City stores no customer data: acknowledge
 *  - CUSTOMERS_REDACT       → GPS City stores no customer data: acknowledge
 *  - SHOP_REDACT            → delete everything stored for the shop, including
 *    its product data and links, and remove its staff IDs everywhere (RAM's
 *    own feed data, staff corrections to it and their reasons are not the
 *    shop's data and stay; see the SHOP_REDACT case for the full list)
 *    (https://shopify.dev/docs/apps/build/compliance/privacy-law-compliance)
 *  - PRODUCTS_CREATE / PRODUCTS_UPDATE / PRODUCTS_DELETE → keep shopify_products/_variants
 *    current; the product is re-read from Shopify inline (so a failure makes
 *    Shopify retry), links are recomputed afterwards via waitUntil only when a
 *    matching field changed (the nightly re-check catches anything missed)
 *  - BULK_OPERATIONS_FINISH → complete the product export in waitUntil (the
 *    next status check finishes it if this runs out of time)
 */
export async function handleWebhook(db: Db, topic: string, shop: ShopRow | undefined, ctx?: WebhookContext): Promise<void> {
  // A webhook for a shop we never stored (or already deleted): nothing to do.
  if (!shop) return;

  switch (topic) {
    case "APP_UNINSTALLED":
      if (reinstalledSince(shop, ctx?.triggeredAt)) {
        console.warn("[webhooks] ignored: an old uninstall message; the store has installed the app again");
        return;
      }
      await db
        .update(shops)
        .set({
          isActive: false,
          uninstalledAt: new Date(),
          accessToken: REVOKED,
          tokenExpiresAt: null,
          refreshToken: null,
          refreshTokenExpiresAt: null,
          updatedAt: new Date(),
        })
        .where(eq(shops.id, shop.id));
      return;

    case "CUSTOMERS_DATA_REQUEST":
    case "CUSTOMERS_REDACT":
      // No customer personal data is stored by GPS City; the delivery is
      // recorded in webhook_events as the audit trail.
      return;

    case "SHOP_REDACT":
      await eraseShop((db as unknown as { $client: D1Database }).$client, shop);
      return;

    case "PRODUCTS_CREATE":
    case "PRODUCTS_UPDATE":
    case "PRODUCTS_DELETE": {
      if (!ctx || !shop.isActive) return;
      const r = await handleProductWebhook(ctx.env.DB, makeAdminGql(ctx.env, shop), shop.id, topic, ctx.payload);
      if (r.action !== "ignored" && r.relinkNeeded) ctx.waitUntil(relinkSafely(ctx.env.DB, shop.id, "webhook"));
      return;
    }

    case "BULK_OPERATIONS_FINISH":
      if (!ctx || !shop.isActive) return;
      ctx.waitUntil(
        handleBulkFinishWebhook(ctx.env.DB, makeAdminGql(ctx.env, shop), shop.id, ctx.payload).catch((err) =>
          console.error("[webhooks] bulk finish failed:", (err as Error)?.message ?? err),
        ),
      );
      return;

    default:
      // Unsubscribed topic: acknowledge and ignore.
      return;
  }
}

/**
 * shop/redact, sent 48 hours after uninstall: erase ONE store's records. Every
 * other store's rows stay exactly as they are. All in one transaction: if any
 * step fails nothing is erased, Shopify sends the request again, and this runs again.
 *
 *  - The store's products, links, product reads, pins and hides, and its product
 *    history (which holds staff IDs) go. Children before parents (the database
 *    checks the links).
 *  - Settings: the alert email, the status notes (last nightly run, matching
 *    summary) and the token-renewal marker (10.3) go; Builder settings and the
 *    question lists stay, without staff IDs.
 *  - Activity log: entries holding the shop's data (its products and links, the
 *    alert email, nightly status) go; the others stay, with staff IDs replaced
 *    and no picked product.
 *  - Staff corrections to RAM's data and their reasons STAY (Nil's choice: they
 *    explain why RAM's data was corrected), with staff IDs replaced.
 *  - RAM's data is common to every store: only this store's staff IDs are
 *    replaced there (who started an update, went back to an old one, or changed
 *    the import limits).
 *  - Delivery records go: the store's own, and those of stores never installed.
 */
async function eraseShop(db: D1Database, shop: ShopRow): Promise<void> {
  const id = shop.id;
  const ANON = "removed";
  const ROBOT = "('schedule', 'system', 'webhook')"; // automatic actors, not people
  // Every staff change is in the activity log, so it names all of the store's staff.
  const ITS_STAFF = `(SELECT actor FROM audit_log WHERE shop_id = ? AND actor NOT IN ${ROBOT})`;
  // With no other store left, every staff ID in the shared rows is this store's, logged or not.
  const staffIn = (col: string) => `(${col} IN ${ITS_STAFF} OR (${col} NOT IN ${ROBOT} AND NOT EXISTS (SELECT 1 FROM shops WHERE id <> ?)))`;
  const sql = (text: string, ...binds: string[]) => db.prepare(text).bind(...binds);
  await db.batch([
    ...["product_history", "product_links", "manual_links", "shopify_variants", "shopify_products", "product_syncs", "pins_hides"].map((t) => sql(`DELETE FROM ${t} WHERE shop_id = ?`, id)),
    // RAM's own history lines are common to the stores; with no store left they go as well.
    sql("DELETE FROM product_history WHERE NOT EXISTS (SELECT 1 FROM shops WHERE id <> ?)", id),
    // The shared rows first: they need the activity log's staff IDs.
    sql(`UPDATE feed_imports SET started_by = '${ANON}' WHERE ${staffIn("started_by")}`, id, id),
    sql(`UPDATE product_history SET actor = '${ANON}' WHERE shop_id IS NULL AND actor IN ${ITS_STAFF}`, id),
    sql(`UPDATE settings SET updated_by = '${ANON}' WHERE shop_id = '' AND ${staffIn("updated_by")}`, id, id),
    sql("DELETE FROM settings WHERE shop_id = '' AND key = ?", tokenLockKey(shop.domain)),
    sql("DELETE FROM settings WHERE shop_id = ? AND key IN ('alert_email', 'nightly_last', 'matching_summary')", id),
    sql(`UPDATE settings SET updated_by = '${ANON}' WHERE shop_id = ? AND updated_by IS NOT NULL AND updated_by NOT IN ${ROBOT}`, id),
    sql(`UPDATE question_flow_versions SET published_by = '${ANON}' WHERE shop_id = ? AND published_by NOT IN ${ROBOT}`, id),
    sql(`UPDATE question_flow_draft SET updated_by = '${ANON}' WHERE shop_id = ? AND updated_by NOT IN ${ROBOT}`, id),
    sql(`UPDATE question_flow_checks SET checked_by = '${ANON}' WHERE shop_id = ? AND checked_by NOT IN ${ROBOT}`, id),
    sql("DELETE FROM audit_log WHERE shop_id = ? AND (action LIKE 'matching.%' OR action IN ('settings.save', 'nightly.run'))", id),
    sql("UPDATE audit_log SET details_json = json_remove(details_json, '$.request.link') WHERE shop_id = ? AND action = 'products.update' AND json_valid(details_json)", id),
    sql(`UPDATE audit_log SET actor = '${ANON}' WHERE shop_id = ? AND actor NOT IN ${ROBOT}`, id),
    sql(`UPDATE corrections SET created_by = '${ANON}', undone_by = CASE WHEN undone_by IS NULL THEN NULL ELSE '${ANON}' END WHERE shop_id = ?`, id),
    sql("DELETE FROM webhook_events WHERE shop_id = ? OR shop_id IS NULL", id),
    sql("DELETE FROM shops WHERE id = ?", id),
  ]);
}
