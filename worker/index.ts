import { Hono } from "hono";
import { logger } from "hono/logger";
import type { Context } from "hono";
import type { Env, HonoEnv } from "./env";
import { isValidShopDomain } from "./lib/shopify";

/**
 * Serve the built admin SPA from the ASSETS binding, injecting the public
 * Shopify API key into the App Bridge `<meta name="shopify-api-key">` tag.
 *
 * The HTML ships with a `__SHOPIFY_API_KEY__` placeholder. We replace it
 * at the edge from the Worker's own SHOPIFY_API_KEY so the front end always
 * matches the backend.
 */
async function serveSpa(c: Context<HonoEnv>): Promise<Response> {
  const res = await c.env.ASSETS.fetch(c.req.raw);
  const contentType = res.headers.get("content-type") ?? "";
  if (!contentType.includes("text/html")) return res;

  const html = (await res.text()).replaceAll(
    "__SHOPIFY_API_KEY__",
    c.env.SHOPIFY_API_KEY ?? "",
  );
  c.header("Content-Security-Policy", embeddedFrameAncestors(c.req.query("shop")));
  return c.html(html);
}

/**
 * Iframe (clickjacking) protection, required on every HTML response:
 * https://shopify.dev/docs/apps/build/security/app-server/set-up-iframe-protection
 * The admin UI may only be framed by the merchant's own store admin and
 * admin.shopify.com. Shopify loads the app with ?shop=; without a valid one we
 * allow admin.shopify.com alone (never a *.myshopify.com wildcard).
 */
export function embeddedFrameAncestors(shop: string | undefined): string {
  return shop && isValidShopDomain(shop)
    ? `frame-ancestors https://${shop} https://admin.shopify.com;`
    : "frame-ancestors https://admin.shopify.com;";
}

const app = new Hono<HonoEnv>();

app.use("*", logger());

// Centralized error handler: log the failure, return a generic JSON envelope
// (never internal details).
app.onError((err, c) => {
  console.error(`[error] ${c.req.method} ${new URL(c.req.url).pathname}:`, err);
  return c.json({ error: "internal_error", message: "Something went wrong." }, 500);
});

// Health check — confirms the Worker is running.
app.get("/api/health", (c) => c.json({ ok: true }));

// Everything else: the embedded admin SPA (React handles client-side routes).
app.all("*", (c) => serveSpa(c));

export default {
  fetch: (request: Request, env: Env, ctx: ExecutionContext) => app.fetch(request, env, ctx),
};
