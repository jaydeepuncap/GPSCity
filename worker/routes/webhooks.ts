import { Hono } from "hono";
import { eq } from "drizzle-orm";
import type { HonoEnv } from "../env";
import { getShopify } from "../lib/shopify";
import { getDb } from "../lib/db";
import { shops, webhookEvents } from "../lib/schema";
import { handleWebhook } from "../lib/webhook-handlers";

export const webhookRoutes = new Hono<HonoEnv>();

/** 10.4 (review S4): the most a notification may be. Shopify's messages for this app are a few KB. */
export const WEBHOOK_MAX_BYTES = 1024 * 1024;

/**
 * Read the body as text, stopping as soon as it passes `max` bytes (null).
 * Checks the declared length first, then counts while reading, so an
 * oversized message is never held in full.
 */
export async function readLimited(req: Request, max: number): Promise<string | null> {
  const declared = Number(req.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > max) return null;
  if (!req.body) return "";
  const reader = req.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    parts.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const p of parts) {
    all.set(p, at);
    at += p.byteLength;
  }
  return new TextDecoder().decode(all);
}

/**
 * Single endpoint for all app-specific webhooks (pattern from Uncap Quotes,
 * routes/webhooks.ts).
 *
 * 0. A message over 1 MB is acknowledged (200) and ignored, unread: it can't
 *    be signature-checked, so it changes nothing; a real product change is
 *    caught by the nightly re-check. (Nil's choice: refusing would make Shopify
 *    resend for hours and could turn the app's notifications off.)
 * 1. Verify the HMAC over the RAW body with the client secret
 *    (https://shopify.dev/docs/apps/build/webhooks/verify-deliveries).
 *    Invalid → 401, nothing else runs. Never skipped.
 * 2. A store that isn't in our database (never installed, or already erased) →
 *    acknowledged (200, so Shopify stops resending) and ignored: nothing is
 *    stored or changed. Every other message changes only the store it came from.
 * 3. De-duplicate on X-Shopify-Webhook-Id (and topic + X-Shopify-Event-Id).
 * 4. Run the idempotent handler. On failure the dedupe record is removed and
 *    we answer 500 so Shopify retries the delivery.
 */
webhookRoutes.post("/", async (c) => {
  const rawBody = await readLimited(c.req.raw, WEBHOOK_MAX_BYTES);
  if (rawBody === null) {
    console.warn("[webhooks] ignored: message over 1 MB", { topic: c.req.header("X-Shopify-Topic") ?? null });
    return c.text("OK", 200);
  }

  const result = await getShopify(c.env).webhooks.validate({ rawBody, rawRequest: c.req.raw });
  if (!result.valid) {
    return c.text("Unauthorized", 401);
  }

  const { topic, domain, webhookId } = result;
  const eventId = c.req.header("X-Shopify-Event-Id") ?? null;
  const db = getDb(c.env);
  const shop = await db.query.shops.findFirst({ where: eq(shops.domain, domain) });
  if (!shop) {
    console.warn("[webhooks] ignored: not a store with this app", { topic });
    return c.text("OK", 200);
  }

  // Same delivery again, or another delivery of the same change → skip.
  const inserted = await db
    .insert(webhookEvents)
    .values({ id: webhookId, shopId: shop.id, topic, eventId, status: "received" })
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
      triggeredAt: Date.parse(c.req.header("X-Shopify-Triggered-At") ?? "") || null,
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
