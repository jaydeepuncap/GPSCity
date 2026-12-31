// 10.4 (security review S1, S4, N1, N2, N3): the request log, size limits,
// "%" in addresses, products with over 100 variants, and the display
// protection. Local database, MADE-UP products and stores.
import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { Env, HonoEnv } from "../env";
import worker from "../index";
import { API_MAX_BYTES, apiBodyLimit, embeddedFrameAncestors, safeLogger } from "../lib/http";
import type { AdminGql } from "../matching/bulk";
import { handleProductWebhook } from "../matching/product-webhooks";
import { EDIT_LIMITS } from "../products/corrections";
import { openProductsFixture, type ProductsFixture } from "../test-support/products-fixture";
import { matchingRoutes } from "./matching";
import { partRoutes } from "./parts";
import { productRoutes } from "./products";
import { readLimited, WEBHOOK_MAX_BYTES } from "./webhooks";

let f: ProductsFixture;
const fakeCtx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
const GPS = "gpscity-test.myshopify.com";

// The admin routes with the real size limit in front (sign-in stood in by a made-up staff member).
const admin = new Hono<HonoEnv>();
admin.use("/api/*", apiBodyLimit);
admin.use("*", async (c, next) => {
  c.set("staffUserId", "staff-42");
  c.set("shopId", "1");
  await next();
});
admin.route("/api/products", productRoutes);
admin.route("/api/parts", partRoutes);
admin.route("/api/matching", matchingRoutes);
const call = (path: string, init: RequestInit = {}) => admin.request(path, init, { DB: f.local.db } as unknown as Env, fakeCtx);
const post = (path: string, body: unknown) => call(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

/** The whole Worker as deployed (real middleware order). */
const env = () => ({ DB: f.local.db, SHOPIFY_API_KEY: "k", SHOPIFY_API_SECRET: "s", SHOPIFY_APP_URL: "https://app.example.test", SHOPIFY_SCOPES: "read_products", SHOPIFY_API_VERSION: "2026-10" }) as unknown as Env;
const devices = (n: number) => Array.from({ length: n }, (_, i) => ({ make: "Acme", model: `Tab ${i}`, types: ["Tablet"] }));

beforeAll(async () => {
  f = await openProductsFixture();
}, 60_000);
afterAll(async () => {
  await f?.local.close();
});

describe("S1: the request log", () => {
  test("logs the method, path, result and time, never the part after '?'", async () => {
    const lines: string[] = [];
    const app = new Hono();
    app.use("*", safeLogger((l) => lines.push(l)));
    app.get("/x", (c) => c.text("ok"));
    await app.request("/x?id_token=made.up.token&search=secret+words&shop=a.myshopify.com");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^GET \/x 200 \d+ms$/);
    expect(lines[0]).not.toMatch(/\?|token|secret/);
  });
});

describe("S4: size limits", () => {
  test("an admin request over 128 KB gets a plain message, before the sign-in check (whole Worker)", async () => {
    const big = JSON.stringify({ reason: "x", fields: { devices: devices(3000) } });
    expect(big.length).toBeGreaterThan(API_MAX_BYTES);
    const r = await worker.fetch(new Request("https://app.example.test/api/products/ram/KIT-1/update", { method: "POST", headers: { "Content-Type": "application/json" }, body: big }), env(), fakeCtx);
    expect(r.status).toBe(413);
    expect(await r.json()).toEqual({ error: "too_large", message: "That's too much data for one request." });
    // A normal-size request without sign-in still reaches the sign-in check.
    const small = await worker.fetch(new Request("https://app.example.test/api/products/ram/KIT-1/update", { method: "POST", body: "{}" }), env(), fakeCtx);
    expect(small.status).toBe(401);
  });

  test("an edit at the 1,000-device limit fits in one request and saves", async () => {
    const r = await post("/api/products/ram/KIT-1/update", { reason: "R.4 limit check", fields: { devices: devices(EDIT_LIMITS.devices) } });
    expect(r.status).toBe(200);
    expect(r.json ? ((await r.json()) as { changes: string[] }).changes : null).toEqual(["devices: changed"]);
  });

  test("lists and texts over the limits are refused with a plain message, on both edit addresses", async () => {
    const cases: Array<[unknown, string]> = [
      [{ devices: devices(EDIT_LIMITS.devices + 1) }, "Too many devices: at most 1,000."],
      [{ devices: [{ make: "Acme", model: "x".repeat(151) }] }, "A device name is too long (brand at most 100 characters, model at most 150)."],
      [{ holePatterns: Array.from({ length: 51 }, (_, i) => `P${i}`) }, "Too many entries: at most 50."],
      [{ partTypes: ["x".repeat(101)] }, "An entry is too long (at most 100 characters)."],
      [{ locations: Array.from({ length: 101 }, (_, i) => ({ area: `Area ${i}`, spot: null })) }, "Too many places: at most 100."],
      [{ ballSize: "x".repeat(101) }, "That value is too long (at most 100 characters)."],
    ];
    for (const [fields, message] of cases) {
      const r = await post("/api/products/ram/ARM-1/update", { reason: "x", fields });
      expect([r.status, ((await r.json()) as { message: string }).message]).toEqual([400, message]);
      const [field, value] = Object.entries(fields as object)[0];
      const old = await post("/api/parts/ARM-1/corrections", { field, value, reason: "x" });
      expect([old.status, ((await old.json()) as { message: string }).message]).toEqual([400, message]);
    }
    expect(await f.local.db.prepare("SELECT count(*) AS n FROM corrections WHERE sku = 'ARM-1'").first()).toEqual({ n: 0 });
  });

  test("a notification over 1 MB is read no further than 1 MB", async () => {
    const huge = "x".repeat(WEBHOOK_MAX_BYTES + 1);
    expect(await readLimited(new Request("https://x.test", { method: "POST", body: huge }), WEBHOOK_MAX_BYTES)).toBeNull();
    // Declared too big: refused before reading anything.
    const declared = new Request("https://x.test", { method: "POST", body: "{}", headers: { "Content-Length": String(WEBHOOK_MAX_BYTES + 1) } });
    expect(await readLimited(declared, WEBHOOK_MAX_BYTES)).toBeNull();
    // A stream with no declared length is counted while reading.
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        for (let i = 0; i < 20; i++) c.enqueue(new Uint8Array(100 * 1024));
        c.close();
      },
    });
    expect(await readLimited(new Request("https://x.test", { method: "POST", body: stream, duplex: "half" } as RequestInit), WEBHOOK_MAX_BYTES)).toBeNull();
    expect(await readLimited(new Request("https://x.test", { method: "POST", body: '{"id":1}' }), WEBHOOK_MAX_BYTES)).toBe('{"id":1}');
  });

  test("an oversized notification is acknowledged and ignored; a normal one is still signature-checked (whole Worker)", async () => {
    const before = await f.local.db.prepare("SELECT count(*) AS n FROM webhook_events").first();
    const big = await worker.fetch(new Request("https://app.example.test/webhooks", { method: "POST", body: "x".repeat(WEBHOOK_MAX_BYTES + 10), headers: { "X-Shopify-Topic": "products/update" } }), env(), fakeCtx);
    expect([big.status, await big.text()]).toEqual([200, "OK"]);
    expect(await f.local.db.prepare("SELECT count(*) AS n FROM webhook_events").first()).toEqual(before);
    const unsigned = await worker.fetch(new Request("https://app.example.test/webhooks", { method: "POST", body: "{}", headers: { "X-Shopify-Topic": "products/update" } }), env(), fakeCtx);
    expect(unsigned.status).toBe(401);
  });
});

describe("N2: '%' in an address", () => {
  test("gives 'not found', never the error page, on every address that takes a SKU or product", async () => {
    for (const path of ["/api/products/ram/%25", "/api/products/ram/50%25off", "/api/products/ram/%25/history", "/api/products/gps/%25", "/api/parts/%25", "/api/products/ram/A%2541"]) {
      const r = await call(path);
      expect([path, r.status]).toEqual([path, 404]);
    }
    for (const path of ["/api/products/ram/%25/update", "/api/parts/%25/corrections"]) {
      const r = await post(path, { reason: "x", showInBuilder: false, field: "ballSize", value: "B" });
      expect([path, r.status]).toEqual([path, 404]);
    }
    const undo = await call("/api/matching/manual-link/%25", { method: "DELETE" });
    expect(undo.status).not.toBe(500);
  });
});

describe("N3: display protection", () => {
  test("names the store in ?shop= only when it has the app installed; otherwise Shopify's admin alone", async () => {
    await f.local.db.prepare("UPDATE shops SET domain = ? WHERE id = '1'").bind(GPS).run();
    expect(embeddedFrameAncestors(GPS)).toBe(`frame-ancestors https://${GPS} https://admin.shopify.com;`);
    expect(embeddedFrameAncestors(null)).toBe("frame-ancestors https://admin.shopify.com;");
    const assets = { fetch: async () => new Response("<html><head></head></html>", { headers: { "Content-Type": "text/html" } }) };
    const page = async (query: string) =>
      (await worker.fetch(new Request(`https://app.example.test/products${query}`), { ...env(), ASSETS: assets } as unknown as Env, fakeCtx)).headers.get("Content-Security-Policy");
    expect(await page(`?shop=${GPS}`)).toBe(`frame-ancestors https://${GPS} https://admin.shopify.com;`);
    for (const q of ["", "?shop=evil-store.myshopify.com", "?shop=evil.example.com", "?shop=*.myshopify.com", `?shop=${GPS}%20https://evil.example.com`]) {
      expect([q, await page(q)]).toEqual([q, "frame-ancestors https://admin.shopify.com;"]);
    }
  });
});

describe("N1: products with over 100 variants", () => {
  const product = (ids: number[], page: { hasNextPage: boolean; endCursor: string | null }) => ({
    id: "gid://shopify/Product/900",
    handle: "big",
    title: "Big RAM product",
    vendor: "RAM Mount",
    status: "ACTIVE",
    mpn: null,
    availability: null,
    variants: {
      pageInfo: page,
      nodes: ids.map((n) => ({ id: `gid://shopify/ProductVariant/9${n}`, sku: `S${n}`, barcode: null, availableForSale: true, updatedAt: null, priceUs: null, priceCa: null })),
    },
  });
  /** Pretend Shopify: `total` variants, 100 a page; `failOn` = the page that errors. */
  const shopify = (total: number, failOn?: number) => {
    const calls: Array<string | null> = [];
    const gql: AdminGql = async <T>(_q: string, v?: Record<string, unknown>) => {
      const after = (v?.after as string | null) ?? null;
      calls.push(after);
      const start = after ? Number(after) : 0;
      if (failOn !== undefined && calls.length === failOn) throw new Error("Shopify is busy");
      const ids = Array.from({ length: Math.min(100, total - start) }, (_, i) => start + i);
      const next = start + 100 < total;
      return { product: product(ids, { hasNextPage: next, endCursor: next ? String(start + 100) : null }) } as T;
    };
    return { gql, calls };
  };
  const live = async () => (await f.local.db.prepare("SELECT count(*) AS n FROM shopify_variants WHERE product_id = 'gid://shopify/Product/900' AND deleted = 0").first<{ n: number }>())!.n;
  const body = { id: 900, vendor: "RAM Mount" };

  test("all 250 variants are read (3 pages) and kept", async () => {
    const s = shopify(250);
    expect((await handleProductWebhook(f.local.db, s.gql, "1", "PRODUCTS_UPDATE", body)).action).toBe("saved");
    expect(s.calls).toEqual([null, "100", "200"]);
    expect(await live()).toBe(250);
  });

  test("if reading stops halfway, nothing is written and nothing is marked removed", async () => {
    const s = shopify(250, 2);
    await expect(handleProductWebhook(f.local.db, s.gql, "1", "PRODUCTS_UPDATE", body)).rejects.toThrow("Shopify is busy");
    expect(await live()).toBe(250);
  });

  test("a variant really removed in Shopify is marked removed after a complete read", async () => {
    await handleProductWebhook(f.local.db, shopify(249).gql, "1", "PRODUCTS_UPDATE", body);
    expect(await live()).toBe(249);
  });
});
