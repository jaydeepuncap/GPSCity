import { Hono } from "hono";
import type { Context } from "hono";
import type { Env, HonoEnv } from "./env";
import { apiBodyLimit, embeddedFrameAncestors, safeLogger } from "./lib/http";
import { isValidShopDomain } from "./lib/shopify";
import { installedStoreId } from "./lib/store";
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
import { questionFlowRoutes } from "./routes/question-flow";
import { proxyRoutes } from "./routes/proxy";

/** The store named in the address (?shop=), when it has the app installed. */
async function installedShopInAddress(c: Context<HonoEnv>): Promise<string | null> {
  const shop = (c.req.query("shop") ?? "").toLowerCase();
  if (!isValidShopDomain(shop)) return null;
  const id = await installedStoreId(c.env.DB, shop).catch(() => null); // the page still opens in admin.shopify.com
  return id ? shop : null;
}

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
  c.header("Content-Security-Policy", embeddedFrameAncestors(await installedShopInAddress(c)));
  return c.html(html);
}

// The entry module must export only its default handler: see lib/http.ts.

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

// P7: storefront requests through Shopify's app proxy. Signature-verified inside
// the route (no session token: shoppers aren't signed in to the admin).
app.route("/proxy", proxyRoutes);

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

// Settings (Builder options, import limits, RAM vendor names, API key set or not). Session-token protected.
app.route("/api/settings", settingsRoutes);

// Question list (admin screen 9): live list, draft. Session-token protected.
app.route("/api/question-flow", questionFlowRoutes);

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
