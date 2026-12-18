import { eq, sql } from "drizzle-orm";
import type { Env } from "../env";
import type { Db } from "./db";
import { manualLinks, pinsHides, productHistory, productLinks, productSyncs, shopifyProducts, shopifyVariants, shops, webhookEvents, type ShopRow } from "./schema";
import { REVOKED } from "./token-crypto";
import { makeAdminGql } from "../matching/bulk";
import { handleBulkFinishWebhook, handleProductWebhook, relinkSafely } from "../matching/product-webhooks";

/** Extra context some topics need: the Worker env, the verified JSON body, and waitUntil. */
export interface WebhookContext {
  env: Env;
  payload: unknown;
  waitUntil: (p: Promise<unknown>) => void;
}

/**
 * Handlers for verified Shopify webhooks (pattern from Uncap Quotes,
 * lib/webhook-handlers.ts + lib/privacy-compliance.ts). Every handler is
 * idempotent and touches only the database, so it runs inline within
 * Shopify's 5-second response window.
 *
 * Topics (see shopify.app.toml):
 *  - APP_UNINSTALLED        → deactivate the shop and void its tokens
 *  - CUSTOMERS_DATA_REQUEST → GPS City stores no customer data: acknowledge
 *  - CUSTOMERS_REDACT       → GPS City stores no customer data: acknowledge
 *  - SHOP_REDACT            → delete everything stored for the shop, including
 *    GPS City's product data and links, and remove staff IDs everywhere (RAM's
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
      // Sent 48 hours after uninstall. GPS City's product data and links are
      // the shop's data: delete them. webhook_events cascades from shops(id).
      // This is a single-store app, so these tables aren't split per shop.
      // Children before parents (the database checks the links); the product
      // history holds staff ids and GPS City product events, so it goes too.
      await db.delete(productHistory);
      await db.delete(productLinks);
      await db.delete(manualLinks);
      await db.delete(shopifyVariants);
      await db.delete(shopifyProducts);
      await db.delete(productSyncs);
      await db.delete(pinsHides);
      // 10.2 (review S3): the rest of the shop's records.
      //  - Settings: the alert email, the status notes (last nightly run,
      //    matching summary) and any token-renewal marker (10.3) go; Builder
      //    settings stay, without staff IDs.
      //  - Activity log: entries holding the shop's data (GPS City products and
      //    links, the alert email, nightly status) go; entries about RAM's data
      //    stay, with staff IDs replaced and no picked GPS City product.
      //  - Staff corrections to RAM's data and their reasons STAY (Nil's choice:
      //    they explain why RAM's data was corrected and the Builder uses them),
      //    with staff IDs replaced; the same for who started a RAM update.
      //  - Leftover webhook records go.
      const ANON = "removed";
      const ROBOT = "('schedule', 'system', 'webhook')"; // automatic actors, not people
      await db.run(sql`DELETE FROM settings WHERE key IN ('alert_email', 'nightly_last', 'matching_summary') OR key LIKE 'token_lock:%'`);
      await db.run(sql.raw(`UPDATE settings SET updated_by = '${ANON}' WHERE updated_by IS NOT NULL AND updated_by NOT IN ${ROBOT}`));
      await db.run(sql`DELETE FROM audit_log WHERE action LIKE 'matching.%' OR action IN ('settings.save', 'nightly.run')`);
      await db.run(sql`UPDATE audit_log SET details_json = json_remove(details_json, '$.request.link') WHERE action = 'products.update' AND json_valid(details_json)`);
      await db.run(sql.raw(`UPDATE audit_log SET actor = '${ANON}' WHERE actor NOT IN ${ROBOT}`));
      await db.run(sql.raw(`UPDATE corrections SET created_by = '${ANON}', undone_by = CASE WHEN undone_by IS NULL THEN NULL ELSE '${ANON}' END`));
      await db.run(sql.raw(`UPDATE feed_imports SET started_by = '${ANON}' WHERE started_by IS NOT NULL AND started_by NOT IN ${ROBOT}`));
      await db.delete(webhookEvents);
      // The shop row last: if any step above fails, Shopify retries and this runs again.
      await db.delete(shops).where(eq(shops.id, shop.id));
      return;

    case "PRODUCTS_CREATE":
    case "PRODUCTS_UPDATE":
    case "PRODUCTS_DELETE": {
      if (!ctx || !shop.isActive) return;
      const r = await handleProductWebhook(ctx.env.DB, makeAdminGql(ctx.env, shop), topic, ctx.payload);
      if (r.action !== "ignored" && r.relinkNeeded) ctx.waitUntil(relinkSafely(ctx.env.DB, "webhook"));
      return;
    }

    case "BULK_OPERATIONS_FINISH":
      if (!ctx || !shop.isActive) return;
      ctx.waitUntil(
        handleBulkFinishWebhook(ctx.env.DB, makeAdminGql(ctx.env, shop), ctx.payload).catch((err) =>
          console.error("[webhooks] bulk finish failed:", (err as Error)?.message ?? err),
        ),
      );
      return;

    default:
      // Unsubscribed topic: acknowledge and ignore.
      return;
  }
}
