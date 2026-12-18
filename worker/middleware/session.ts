import type { MiddlewareHandler } from "hono";
import type { HonoEnv } from "../env";
import { getShopify, isAllowedShop, isValidShopDomain } from "../lib/shopify";
import { ensureInstalled } from "../auth";

/**
 * Authenticate embedded API requests with the App Bridge session token
 * (Bearer JWT), verified by @shopify/shopify-api's decodeSessionToken
 * (HS256 signature with the client secret, exp/nbf, aud = our client ID).
 * If the shop isn't installed yet (or its token is stale), performs Token
 * Exchange transparently. Pattern from Uncap Quotes (routes/middleware.ts).
 *
 * On an invalid/missing token we answer 401 with
 * X-Shopify-Retry-Invalid-Session-Request so App Bridge fetches a fresh token
 * and retries (https://shopify.dev/docs/apps/build/authentication-authorization/implement-token-exchange).
 */
export const sessionAuth: MiddlewareHandler<HonoEnv> = async (c, next) => {
  const authHeader = c.req.header("Authorization") || "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : null;
  if (!token) {
    c.header("X-Shopify-Retry-Invalid-Session-Request", "1");
    return c.json({ error: "unauthorized", message: "Missing session token" }, 401);
  }

  let shopDomain: string;
  let staffUserId: string | undefined;
  try {
    const payload = await getShopify(c.env).session.decodeSessionToken(token);
    shopDomain = new URL(payload.dest).host;
    // `sub` is the Shopify user ID of the staff member using the app; used to
    // record who started an import or made a correction.
    staffUserId = typeof payload.sub === "string" && payload.sub ? payload.sub : undefined;
    if (!isValidShopDomain(shopDomain)) throw new Error("invalid shop domain");
  } catch {
    // Don't echo verification details back to the caller.
    c.header("X-Shopify-Retry-Invalid-Session-Request", "1");
    return c.json({ error: "unauthorized", message: "Invalid session token" }, 401);
  }

  // Single-store app: only the store in ALLOWED_SHOP_DOMAIN gets in (and is
  // installed). Any other store, or every store when the setting is empty, is
  // refused before anything is stored for it.
  if (!isAllowedShop(c.env, shopDomain)) {
    return c.json({ error: "shop_not_allowed", message: "This app is only for GPS City's store." }, 403);
  }

  let shop;
  try {
    shop = await ensureInstalled(c.env, shopDomain, token);
  } catch (err) {
    // Shopify rejects an expired ID token (~1 min life) with 400 → treat as a
    // routine retry, per Shopify's token-exchange guidance.
    const status = (err as { response?: { code?: number } })?.response?.code;
    if (status === 400) {
      c.header("X-Shopify-Retry-Invalid-Session-Request", "1");
      return c.json({ error: "unauthorized", message: "Session token rejected; retry" }, 401);
    }
    console.error(`[auth] install failed for ${shopDomain}:`, (err as Error)?.message ?? err);
    return c.json({ error: "install_failed", message: "Installation failed." }, 500);
  }

  c.set("shop", shop);
  c.set("shopId", shop.id);
  c.set("shopDomain", shopDomain);
  c.set("staffUserId", staffUserId);
  await next();
};
