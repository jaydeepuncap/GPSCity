import { eq } from "drizzle-orm";
import type { Db } from "./db";
import { shops, type ShopRow } from "./schema";
import { REVOKED } from "./token-crypto";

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
 *  - SHOP_REDACT            → delete everything stored for the shop
 *    (https://shopify.dev/docs/apps/build/compliance/privacy-law-compliance)
 */
export async function handleWebhook(db: Db, topic: string, shop: ShopRow | undefined): Promise<void> {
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
      // Sent 48 hours after uninstall. Every table references shops(id)
      // ON DELETE CASCADE (webhook_events included).
      await db.delete(shops).where(eq(shops.id, shop.id));
      return;

    default:
      // Unsubscribed topic: acknowledge and ignore.
      return;
  }
}
