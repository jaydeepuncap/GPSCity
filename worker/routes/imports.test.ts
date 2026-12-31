import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { HonoEnv } from "../env";
import { addStore, openLocalDb, type LocalDb } from "../test-support/local-db";
import { importRoutes, isAllowedFileKey } from "./imports";

// Route tests on a real local D1 + R2, with MADE-UP feed files. The session
// check is replaced by a stub that sets the staff user, exactly as the real
// middleware does after verifying Shopify's session token.

let local: LocalDb;
let app: Hono<HonoEnv>;

function feed(n: number): string {
  const products = Array.from({ length: n }, (_, i) => ({
    handle: `P-${i}U`,
    title: `Product ${i}`,
    tags: [],
    variants: [{ sku: `P-${i}U`, barcode: String(200000000000 + i), price: "1", metafields: [{ namespace: "ss_context", key: "solution_type", value: i % 3 === 0 ? "Complete kits" : "Components" }] }],
  }));
  return JSON.stringify({ metadata: { generated_at: "2026-12-16T02:00:00-08:00", total_products: n }, products });
}

beforeAll(async () => {
  local = await openLocalDb();
  await addStore(local.db);
  app = new Hono<HonoEnv>();
  app.use("*", async (c, next) => {
    c.set("staffUserId", "staff-42");
    c.set("shopId", "1");
    await next();
  });
  app.route("/api/imports", importRoutes);
}, 60_000);
afterAll(async () => {
  await local?.close();
});

const env = () => ({ DB: local.db, RAM_FEEDS: local.feeds }) as unknown as HonoEnv["Bindings"];
const post = (body: unknown) =>
  app.request("/api/imports/run", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }, env());

describe("import routes", () => {
  let firstId = "";

  test("runs an import from a file in storage; it goes live and records who started it", async () => {
    await local.feeds.put("feeds/shopify/manual/test-feed.json", feed(30));
    const res = await post({ feedType: "shopify", fileKey: "feeds/shopify/manual/test-feed.json" });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { importId: string; status: string; productsTotal: number; blocking: string[] };
    expect(json).toMatchObject({ status: "live", productsTotal: 30, blocking: [] });
    firstId = json.importId;
    const row = await local.db.prepare("SELECT started_by, file_name, file_bytes FROM feed_imports WHERE id = ?").bind(firstId).first();
    expect(row).toMatchObject({ started_by: "staff-42", file_name: "test-feed.json" });
  });

  test("a bad file is rejected with plain-English reasons; the first import stays live", async () => {
    await local.feeds.put("feeds/shopify/manual/cut.json", feed(30).slice(0, 500));
    const res = await post({ feedType: "shopify", fileKey: "feeds/shopify/manual/cut.json" });
    const json = (await res.json()) as { status: string; blocking: string[] };
    expect(json.status).toBe("rejected");
    expect(json.blocking.join(" ")).toMatch(/incomplete/);
    const list = (await (await app.request("/api/imports", {}, env())).json()) as { imports: Array<{ id: string; isLive: boolean; status: string }> };
    expect(list.imports.find((i) => i.isLive)?.id).toBe(firstId);
    expect(list.imports.map((i) => i.status)).toEqual(["rejected", "live"]);
  });

  test("refuses unknown feeds, files outside the feeds folder, and path tricks", async () => {
    expect((await post({ feedType: "other", fileKey: "feeds/other/x.json" })).status).toBe(400);
    expect((await post({ feedType: "shopify", fileKey: "secrets/x.json" })).status).toBe(400);
    expect((await post({ feedType: "shopify", fileKey: "feeds/shopify/../../x.json" })).status).toBe(400);
    expect((await post({ feedType: "shopify", fileKey: "feeds/sellable/x.json" })).status).toBe(400);
    expect((await post(null)).status).toBe(400);
    expect(isAllowedFileKey("feeds/shopify/manual/20261216-RAM-Shopify-Feed.json", "shopify")).toBe(true);
  });

  test("refuses files that are not .json, with a clear message", async () => {
    const res = await post({ feedType: "shopify", fileKey: "feeds/shopify/manual/20261216-RAM-Shopify-Feed.csv" });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "bad_request", message: "fileKey must be a .json file in feeds/shopify/." });
    expect(isAllowedFileKey("feeds/shopify/manual/x.txt", "shopify")).toBe(false);
    expect(isAllowedFileKey("feeds/shopify/manual/x.xml", "shopify")).toBe(false);
    expect(isAllowedFileKey("feeds/shopify/manual/x", "shopify")).toBe(false);
    expect(isAllowedFileKey("feeds/shopify/manual/x.json.csv", "shopify")).toBe(false);
    expect(isAllowedFileKey("feeds/shopify/manual/x.JSON", "shopify")).toBe(true);
  });

  test("a missing file gives a clear 404", async () => {
    const res = await post({ feedType: "shopify", fileKey: "feeds/shopify/manual/nope.json" });
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ error: "not_found" });
  });

  test("import details show counts and reasons, and no product data", async () => {
    const res = await app.request(`/api/imports/${firstId}`, {}, env());
    expect(res.status).toBe(200);
    const json = (await res.json()) as { import: Record<string, unknown> };
    expect(json.import).toMatchObject({ id: firstId, status: "live", isLive: true, productsTotal: 30 });
    expect(json.import.counts).toMatchObject({ products: 30, kits: 10 });
    expect(JSON.stringify(json)).not.toContain("data_json");
    expect(JSON.stringify(json)).not.toContain("Product 1");
    expect((await app.request("/api/imports/does-not-exist", {}, env())).status).toBe(404);
    expect((await app.request("/api/imports/bad%20id!", {}, env())).status).toBe(404);
  });
});
