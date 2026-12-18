import { Hono } from "hono";
import { eq } from "drizzle-orm";
import type { HonoEnv } from "../env";
import { getShopify, isAllowedShop } from "../lib/shopify";
import { getDb } from "../lib/db";
import { shops, webhookEvents } from "../lib/schema";
import { handleWebhook } from "../lib/webhook-handlers";

export const webhookRoutes = new Hono<HonoEnv>();

/**
 * Single endpoint for all app-specific webhooks (pattern from Uncap Quotes,
 * routes/webhooks.ts).
 *
 * 1. Verify the HMAC over the RAW body with the client secret
 *    (https://shopify.dev/docs/apps/build/webhooks/verify-deliveries).
 *    Invalid → 401, nothing else runs. Never skipped.
 * 2. A store other than ALLOWED_SHOP_DOMAIN → acknowledged (200, so Shopify
 *    stops resending) and ignored: nothing is stored or changed. This stops
 *    another store's "erase my data" from touching GPS City's records.
 * 3. De-duplicate on X-Shopify-Webhook-Id (and topic + X-Shopify-Event-Id).
 * 4. Run the idempotent handler. On failure the dedupe record is removed and
 *    we answer 500 so Shopify retries the delivery.
 */
webhookRoutes.post("/", async (c) => {
  const rawBody = await c.req.text();

  const result = await getShopify(c.env).webhooks.validate({ rawBody, rawRequest: c.req.raw });
  if (!result.valid) {
    return c.text("Unauthorized", 401);
  }

  const { topic, domain, webhookId } = result;
  if (!isAllowedShop(c.env, domain)) {
    console.warn("[webhooks] ignored: not the store this app is for", { topic });
    return c.text("OK", 200);
  }
  const eventId = c.req.header("X-Shopify-Event-Id") ?? null;
  const db = getDb(c.env);
  const shop = await db.query.shops.findFirst({ where: eq(shops.domain, domain) });

  // Same delivery again, or another delivery of the same change → skip.
  const inserted = await db
    .insert(webhookEvents)
    .values({ id: webhookId, shopId: shop?.id ?? null, topic, eventId, status: "received" })
    .onConflictDoNothing()
    .returning({ id: webhookEvents.id });
  if (!inserted.length) return c.text("OK", 200);

  try {
    let payload: unknown = null;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      payload = null; // verified but not JSON: handlers that need a body ignore it
    }
    await handleWebhook(db, topic, shop, {
      env: c.env,
      payload,
      waitUntil: (p) => c.executionCtx.waitUntil(p),
    });
    // SHOP_REDACT deletes the shop and (by cascade) this record; update is then a no-op.
    await db
      .update(webhookEvents)
      .set({ status: "processed", processedAt: new Date() })
      .where(eq(webhookEvents.id, webhookId));
    return c.text("OK", 200);
  } catch (err) {
    await db.delete(webhookEvents).where(eq(webhookEvents.id, webhookId)).catch(() => {});
    console.error("[webhooks] handler failed", { topic, domain, webhookId, message: (err as Error)?.message });
    return c.text("Webhook processing failed", 500);
  }
});
