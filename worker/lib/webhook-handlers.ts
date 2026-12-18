import { eq } from "drizzle-orm";
import type { Env } from "../env";
import type { Db } from "./db";
import { manualLinks, pinsHides, productHistory, productLinks, productSyncs, shopifyProducts, shopifyVariants, shops, type ShopRow } from "./schema";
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
 *    GPS City's product data and links (RAM's own feed data is not the shop's
 *    data and stays)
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
