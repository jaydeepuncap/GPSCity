import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { Context, MiddlewareHandler } from "hono";
import type { Env, HonoEnv } from "./env";
import { allowedShopDomain } from "./lib/shopify";
import { sessionAuth } from "./middleware/session";
import { tokenStatus } from "./lib/tokens";
import { webhookRoutes } from "./routes/webhooks";
import { importRoutes } from "./routes/imports";
import { matchingRoutes } from "./routes/matching";
import { overviewRoutes } from "./routes/overview";
import { productRoutes } from "./routes/products";
import { partRoutes } from "./routes/parts";
import { rulesRoutes } from "./routes/rules";
import { settingsRoutes } from "./routes/settings";
import { isNightlyHour, runNightly } from "./nightly";
import { testerRoutes } from "./routes/tester";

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
  c.header("Content-Security-Policy", embeddedFrameAncestors(allowedShopDomain(c.env)));
  return c.html(html);
}

/**
 * Iframe (clickjacking) protection, required on every HTML response:
 * https://shopify.dev/docs/apps/build/security/app-server/set-up-iframe-protection
 * The admin UI may only be framed by the store's own admin and
 * admin.shopify.com. 10.4 (review N3): the store is the one in
 * ALLOWED_SHOP_DOMAIN, never the ?shop= value from the address (anyone can
 * change that); without the setting, admin.shopify.com alone (never a
 * *.myshopify.com wildcard).
 */
export function embeddedFrameAncestors(allowedShop: string | null): string {
  return allowedShop
    ? `frame-ancestors https://${allowedShop} https://admin.shopify.com;`
    : "frame-ancestors https://admin.shopify.com;";
}

/**
 * 10.4 (review S1): one log line per request with the method, the PATH only,
 * the result and the time. Never the part after "?": Shopify puts a short-lived
 * sign-in code (id_token) there when it opens the app, and staff searches go
 * there too.
 */
export const safeLogger = (print: (line: string) => void = console.log): MiddlewareHandler => async (c, next) => {
  const start = Date.now();
  await next();
  print(`${c.req.method} ${new URL(c.req.url).pathname} ${c.res.status} ${Date.now() - start}ms`);
};

/**
 * 10.4 (review S4): admin requests are small. The largest real edit (185
 * devices) is about 14 KB; an edit at the 1,000-device limit is about 74 KB.
 */
export const API_MAX_BYTES = 128 * 1024;
export const apiBodyLimit = bodyLimit({
  maxSize: API_MAX_BYTES,
  onError: (c) => c.json({ error: "too_large", message: "That's too much data for one request." }, 413),
});

const app = new Hono<HonoEnv>();

app.use("*", safeLogger());

// Centralized error handler: log the failure, return a generic JSON envelope
// (never internal details).
app.onError((err, c) => {
  console.error(`[error] ${c.req.method} ${new URL(c.req.url).pathname}:`, err);
  return c.json({ error: "internal_error", message: "Something went wrong." }, 500);
});

// Shopify webhooks (HMAC-verified inside the route; no session token).
app.route("/webhooks", webhookRoutes);

// Health check — confirms the Worker is running. Public (no session token).
app.get("/api/health", (c) => c.json({ ok: true }));

// Every other /api route requires a verified App Bridge session token; the
// middleware also installs/reconnects the shop (Token Exchange).
app.use("/api/*", apiBodyLimit); // before the sign-in check: an oversized request is refused unread
app.use("/api/*", async (c, next) => {
  if (c.req.path === "/api/health") return next();
  return sessionAuth(c, next);
});

// The current shop's profile + token health. NEVER returns token values.
app.get("/api/shop", (c) => {
  const shop = c.get("shop")!;
  return c.json({
    shop: {
      id: shop.id,
      domain: shop.domain,
      name: shop.name,
      email: shop.email,
      currency: shop.currency,
      countryCode: shop.countryCode,
      planName: shop.planName,
      installedAt: shop.installedAt,
    },
    token: tokenStatus(shop),
  });
});

// RAM feed imports (run from a stored file, list, details). Session-token protected.
app.route("/api/imports", importRoutes);

// Product matching (summary, lists, manual links, read products from Shopify). Session-token protected.
app.route("/api/matching", matchingRoutes);

// Overview screen and Kit tester. Session-token protected.
app.route("/api/overview", overviewRoutes);
app.route("/api/tester", testerRoutes);

// Part data: search, RAM's values vs values in use, staff corrections. Session-token protected.
app.route("/api/parts", partRoutes);

// Products screen: one list (RAM + GPS City-only), search, filter counts, details, history. Session-token protected.
app.route("/api/products", productRoutes);

// Rules and ranking: connection rules, ranking order, pins/hides, preview. Session-token protected.
app.route("/api/rules", rulesRoutes);

// Settings (Builder options, import limits, alert email, RAM vendor names, API key set or not). Session-token protected.
app.route("/api/settings", settingsRoutes);

// Unknown API paths: JSON 404 (never fall through to the SPA HTML).
app.all("/api/*", (c) => c.json({ error: "not_found" }, 404));

// Everything else: the embedded admin SPA (React handles client-side routes).
app.all("*", (c) => serveSpa(c));

export default {
  fetch: (request: Request, env: Env, ctx: ExecutionContext) => app.fetch(request, env, ctx),

  // Nightly job (see worker/nightly.ts). wrangler.toml schedules 09:30 and
  // 10:30 UTC; only the run at 2 AM Los Angeles time does the work.
  scheduled: (controller: ScheduledController, env: Env, ctx: ExecutionContext) => {
    if (!isNightlyHour(new Date(controller.scheduledTime))) return;
    ctx.waitUntil(
      runNightly(env).catch((err) => console.error("[nightly] failed:", err instanceof Error ? err.message : String(err))),
    );
  },
};
