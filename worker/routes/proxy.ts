import { Hono } from "hono";
import type { Context, MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { Env, HonoEnv } from "../env";
import { verifyAppProxy } from "../lib/app-proxy";
import { installedStoreId, shopIdOf } from "../lib/store";
import { getFactsData } from "../builder/question-facts-data";
import { searchParts } from "../builder/part-search-data";
import { checkCart, parseCartRequest, shopifyLiveVariants, type LiveVariants } from "../builder/cart-check";
import { makeAdminGql } from "../matching/bulk";
import { getDb } from "../lib/db";
import { shops, type ShopRow } from "../lib/schema";
import { and, eq } from "drizzle-orm";
import { getPublishedFlow } from "../builder/question-flow-store";
import { OPTIONS_UNAVAILABLE, otherOptionsFor, toShopperOptions, toShopperStep } from "../builder/shopper-view";
import { nextStep } from "../../engine/questions/next-step";
import { parseOptionsRequest, parseStepRequest } from "./tester";

/**
 * P7: the storefront door (Shopify app proxy). Shoppers reach it on GPS City's
 * own website, at the address set in shopify.app.toml [app_proxy] (e.g.
 * /apps/ram-builder/…); Shopify signs each request and forwards it here, to
 * /proxy/…. No shopper screen uses it yet.
 *
 * Every request passes these checks, in this order, before any route runs:
 *   1. size of the query (4 KB) and the method (GET, POST)
 *   2. Shopify's signature (lib/app-proxy.ts): wrong/missing/old → 401
 *   3. a store that has the app installed; any other → 403
 *   4. speed limit per shopper (Cloudflare rate limit, approximate)
 *   5. body size (16 KB)
 * Answers are JSON, never cached, and carry no staff data.
 *
 * The customer is c.get("proxy").customerId: from Shopify's SIGNED
 * logged_in_customer_id only. A customer ID sent by the browser (header, body,
 * any other parameter) is never read.
 *
 * Routes, all under /v1 (a later incompatible change becomes /v2):
 *   GET  /v1/ping              is the door working (this step)
 *   GET  /v1/builder/paths     the paths a shopper can start (P8)
 *   POST /v1/builder/step      next question, or up to 3 kits (P8)
 *   POST /v1/builder/options   "See other options" for one part of a shown kit (P9)
 *   GET  /v1/parts/search?q=   part-number search (P10)
 *   POST /v1/cart/check        check before add to cart (P11)
 *   Saved kits (P12) were skipped by Uncap's decision: no customer data is stored.
 *   reserved: /v1/devices/…    Search by Device (OUT OF SCOPE – needs Nil's approval)
 */

export const PROXY_MAX_QUERY_BYTES = 4 * 1024;
export const PROXY_MAX_BODY_BYTES = 16 * 1024;
const METHODS = new Set(["GET", "POST"]);

const refuse = (c: Context<HonoEnv>, status: 401 | 403 | 404 | 405 | 413 | 414 | 429 | 500 | 503, error: string, message: string) =>
  c.json({ error, message }, status);

/** No caching (answers can be about one customer), no sniffing, not indexed. */
const proxyHeaders: MiddlewareHandler<HonoEnv> = async (c, next) => {
  await next();
  c.header("Cache-Control", "no-store");
  c.header("X-Content-Type-Options", "nosniff");
  c.header("X-Robots-Tag", "noindex");
};

const shapeCheck: MiddlewareHandler<HonoEnv> = async (c, next) => {
  if (new URL(c.req.url).search.length > PROXY_MAX_QUERY_BYTES) {
    return refuse(c, 414, "too_long", "That request is too long.");
  }
  if (!METHODS.has(c.req.method)) {
    c.header("Allow", "GET, POST");
    return refuse(c, 405, "method_not_allowed", "That kind of request isn't supported.");
  }
  return next();
};

const signatureCheck: MiddlewareHandler<HonoEnv> = async (c, next) => {
  const rawQuery = new URL(c.req.url).search.replace(/^\?/, "");
  const check = await verifyAppProxy(rawQuery, { current: c.env.SHOPIFY_API_SECRET, old: c.env.SHOPIFY_API_SECRET_OLD });
  if (!check.ok) {
    // The reason only: never the query (it holds the customer ID and signature).
    console.warn(`[proxy] refused (${check.status}): ${check.reason}`);
    return check.status === 500
      ? refuse(c, 500, "internal_error", "Something went wrong.")
      : refuse(c, 401, "unauthorized", "This request didn't come through the store.");
  }
  let shopId: string | null;
  try {
    shopId = await installedStoreId(c.env.DB, check.shop);
  } catch {
    return refuse(c, 503, "try_again", "Something went wrong. Please try again."); // logged by installedStoreId
  }
  if (!shopId) {
    console.warn("[proxy] refused (403): the app isn't installed on this store");
    return refuse(c, 403, "not_installed", "This app isn't installed on this store.");
  }
  c.set("shopId", shopId);
  if (check.secretUsed === "old") console.warn("[proxy] signed with the OLD client secret");
  c.set("proxy", { shop: check.shop, customerId: check.customerId, pathPrefix: check.pathPrefix });
  return next();
};

/**
 * The shopper's address, as Shopify reported it. Shopify passes it in
 * X-Forwarded-For (https://shopify.dev/docs/apps/build/online-store/app-proxies/authenticate-app-proxies);
 * a shopper can put their own entries in front of it, and Cloudflare adds the
 * address of the server that connected (Shopify's) at the end
 * (https://developers.cloudflare.com/fundamentals/reference/http-headers/).
 * So: drop Cloudflare's entry at the end, then take the LAST entry left (the
 * one Shopify wrote), never the first. Empty: one shared limit for the store.
 */
export function shopperAddress(forwardedFor: string | undefined, connecting: string | undefined): string {
  const hops = (forwardedFor ?? "").split(",").map((h) => h.trim()).filter(Boolean);
  const from = (connecting ?? "").trim();
  while (hops.length > 1 && from && hops[hops.length - 1] === from) hops.pop();
  return (hops[hops.length - 1] ?? "").slice(0, 64);
}

const tooMany = (c: Context<HonoEnv>) => {
  c.header("Retry-After", "60");
  return refuse(c, 429, "busy", "Too many requests. Please wait a moment and try again.");
};

/**
 * Speed limits (wrangler.toml [[ratelimits]]), all per minute:
 *  - per shopper (60);
 *  - per signed request address (60), so one address that leaked can't be
 *    replayed without end while it is valid (90 seconds);
 *  - check before add to cart (20 per shopper), as each one asks Shopify.
 * Without the settings (local tests), no limit.
 */
const speedLimit: MiddlewareHandler<HonoEnv> = async (c, next) => {
  const limiter = c.env.PROXY_RATE_LIMIT;
  const shop = c.get("proxy")!.shop;
  const who = shopperAddress(c.req.header("X-Forwarded-For"), c.req.header("CF-Connecting-IP")) || "store";
  if (limiter) {
    if (!(await limiter.limit({ key: `${shop}|${who}` })).success) return tooMany(c);
    const signature = (c.req.query("signature") ?? "").slice(0, 128);
    if (!(await limiter.limit({ key: `sig|${signature}` })).success) return tooMany(c);
  }
  const cart = c.env.PROXY_CART_LIMIT;
  if (cart && c.req.path.endsWith("/v1/cart/check") && !(await cart.limit({ key: `${shop}|${who}` })).success) return tooMany(c);
  return next();
};

const sizeLimit = bodyLimit({
  maxSize: PROXY_MAX_BODY_BYTES,
  onError: (c) => c.json({ error: "too_large", message: "That's too much data for one request." }, 413),
});

export const proxyRoutes = new Hono<HonoEnv>();
proxyRoutes.use("*", proxyHeaders, shapeCheck, signatureCheck, speedLimit, sizeLimit);

/** Is the door working? Says whether a customer is logged in, never who. */
proxyRoutes.get("/v1/ping", (c) => c.json({ ok: true, loggedIn: c.get("proxy")!.customerId !== null }));

/* ---------------- P8: the Builder's questions and results ---------------- */

/** Paths shoppers can use in v1; the others stay off (OUT OF SCOPE – needs Nil's approval). */
const SHOPPER_PATHS = new Set<string>(["device", "vehicle"]);
const STEP_KEYS = new Set(["path", "market", "chosen"]);
const OPTIONS_KEYS = new Set([...STEP_KEYS, "kit", "part"]);

/** JSON body with only the allowed fields, or a plain-English refusal. */
async function readBody(c: Context<HonoEnv>, allowed: Set<string>): Promise<{ body: unknown } | { error: string }> {
  if (!(c.req.header("Content-Type") ?? "").toLowerCase().startsWith("application/json")) return { error: "Send the answers as JSON." };
  const body = await c.req.json().catch(() => null);
  if (typeof body === "object" && body !== null && !Array.isArray(body)) {
    const extra = Object.keys(body).find((k) => !allowed.has(k));
    if (extra) return { error: `Unknown field: ${extra.slice(0, 40)}.` };
  }
  return { body };
}

/** The paths a shopper can start, in the published list's order. */
proxyRoutes.get("/v1/builder/paths", async (c) => {
  const shopId = shopIdOf(c);
  const [published, data] = await Promise.all([getPublishedFlow(c.env.DB, shopId), getFactsData(c.env.DB, shopId)]);
  const on = new Set<string>(data.settings.enabledPaths);
  const paths = published.flow.paths.filter((p) => on.has(p.id) && SHOPPER_PATHS.has(p.id)).map((p) => ({ id: p.id, label: p.label.en }));
  return c.json({ paths, showCounts: published.flow.settings.showCounts });
});

/**
 * One step of the questions. Body: { path, market: "US" | "CA", chosen: [{ question, option }] }.
 * Always the PUBLISHED question list (shoppers never get the draft).
 */
proxyRoutes.post("/v1/builder/step", async (c) => {
  const read = await readBody(c, STEP_KEYS);
  if ("error" in read) return c.json({ error: "bad_request", message: read.error }, 400);
  const parsed = parseStepRequest(read.body);
  if ("error" in parsed) return c.json({ error: "bad_request", message: parsed.error }, 400);
  if (!SHOPPER_PATHS.has(parsed.path)) {
    return c.json({ status: "error", code: "path_not_available", message: "That path isn't available.", screen: null });
  }
  const db = c.env.DB;
  const shopId = shopIdOf(c);
  const [published, data] = await Promise.all([getPublishedFlow(db, shopId), getFactsData(db, shopId)]);
  const facts = data.facts[parsed.market];
  const step = nextStep({ flow: published.flow, path: parsed.path, facts, chosen: parsed.chosen, enabledPaths: data.settings.enabledPaths });
  return c.json(await toShopperStep(db, shopId, step, facts, published.flow.settings.showCounts, data.settings.specialOrder === "hide"));
});

/**
 * P9 "See other options" for one part of a kit the shopper was shown.
 * Body: { path, market, chosen, kit, part }. The kit is found again from the
 * answers (it must be one of the three shown); offered only when Settings →
 * Assembled kits is "Shown to shoppers".
 */
proxyRoutes.post("/v1/builder/options", async (c) => {
  const read = await readBody(c, OPTIONS_KEYS);
  if ("error" in read) return c.json({ error: "bad_request", message: read.error }, 400);
  const parsed = parseOptionsRequest(read.body);
  if ("error" in parsed) return c.json({ error: "bad_request", message: parsed.error }, 400);
  if (!SHOPPER_PATHS.has(parsed.path)) return c.json({ status: "error", code: "path_not_available", message: "That path isn't available." });
  const db = c.env.DB;
  const shopId = shopIdOf(c);
  const [published, data] = await Promise.all([getPublishedFlow(db, shopId), getFactsData(db, shopId)]);
  if (data.settings.assembledKits !== "live") return c.json({ status: "unavailable", message: OPTIONS_UNAVAILABLE });
  const facts = data.facts[parsed.market];
  const step = nextStep({ flow: published.flow, path: parsed.path, facts, chosen: parsed.chosen, enabledPaths: data.settings.enabledPaths });
  const out = await otherOptionsFor(db, shopId, step, facts, parsed.kit, parsed.part, "shopper");
  if (out.kind === "unavailable") return c.json({ status: "unavailable", message: OPTIONS_UNAVAILABLE });
  if (out.kind === "not_results") return c.json({ status: "error", code: "not_results", message: "These answers don't end with results yet." });
  if (out.kind === "kit_not_shown") return c.json({ status: "error", code: "kit_not_shown", message: "That kit isn't one of your results." });
  return c.json(toShopperOptions(out.result));
});

/* ---------------- P10: part-number search ---------------- */

const MAX_QUERY_CHARS = 60;

/** Search by part number: up to 10 results, exact first, with a "Call us" flag. ?q=… is signed with the rest. */
proxyRoutes.get("/v1/parts/search", async (c) => {
  const q = c.req.queries("q") ?? [];
  if (q.length !== 1) return c.json({ error: "bad_request", message: "Send one part number as q." }, 400);
  if (q[0].length > MAX_QUERY_CHARS) return c.json({ error: "bad_request", message: `A part number has at most ${MAX_QUERY_CHARS} characters.` }, 400);
  return c.json(await searchParts(c.env.DB, shopIdOf(c), q[0]));
});

/* ---------------- P11: check before add to cart ---------------- */

/** How the cart check asks Shopify about variants right now. Tests replace `live`. */
export const cartDeps: { live: (env: Env, shop: ShopRow) => LiveVariants } = {
  live: (env, shop) => shopifyLiveVariants(makeAdminGql(env, shop)),
};

/**
 * Re-check a kit, a swapped kit or a single part on the server and live with
 * Shopify, just before it goes in the cart. All OK → the exact cart lines;
 * any problem → no lines at all, each problem named.
 */
proxyRoutes.post("/v1/cart/check", async (c) => {
  if (!(c.req.header("Content-Type") ?? "").toLowerCase().startsWith("application/json")) {
    return c.json({ error: "bad_request", message: "Send the request as JSON." }, 400);
  }
  const parsed = parseCartRequest(await c.req.json().catch(() => null));
  if ("error" in parsed) return c.json({ error: "bad_request", message: parsed.error }, 400);
  const domain = c.get("proxy")!.shop;
  const shop = (await getDb(c.env).query.shops.findFirst({ where: and(eq(shops.isActive, true), eq(shops.domain, domain)) })) as ShopRow | undefined;
  // Not connected (shop missing or inactive): checkCart answers "try again" before it would ask Shopify.
  const live: LiveVariants = shop ? cartDeps.live(c.env, shop) : async () => new Map();
  const result = await checkCart(c.env.DB, shop?.id ?? null, parsed, live);
  return c.json(result, !result.ok && result.retry ? 503 : 200);
});

proxyRoutes.all("*", (c) => refuse(c, 404, "not_found", "Not found."));
