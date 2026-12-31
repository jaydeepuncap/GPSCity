import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { HonoEnv } from "../env";
import { addStore, openLocalDb, type LocalDb } from "../test-support/local-db";
import { runImport } from "../import/run";
import { upsertVariantRows, type AdminGql } from "../matching/bulk";
import { createMatchingRoutes } from "./matching";

// Route tests on a real local D1 with MADE-UP products and a simulated
// Shopify. The session check is replaced by a stub that sets the staff user,
// as the real middleware does after verifying Shopify's session token.

let local: LocalDb;
let app: Hono<HonoEnv>;
const V = (n: number) => `gid://shopify/ProductVariant/${n}`;

const fakeShopify: AdminGql = async <T>(query: string) => {
  if (query.includes("bulkOperationRunQuery")) {
    return { bulkOperationRunQuery: { bulkOperation: { id: "gid://shopify/BulkOperation/9", status: "CREATED" }, userErrors: [] } } as T;
  }
  return { bulkOperation: { id: "gid://shopify/BulkOperation/9", status: "RUNNING", errorCode: null, objectCount: "0", url: null, partialDataUrl: null } } as T;
};

beforeAll(async () => {
  local = await openLocalDb();
  await addStore(local.db);
  const feed = JSON.stringify({
    metadata: { generated_at: "2026-12-16T02:00:00-08:00", total_products: 3 },
    products: [
      ["RAM-A-1U", "111"],
      ["RAM-B-1U", "222"],
      ["RAM-C-1U", "333"],
    ].map(([sku, barcode]) => ({ handle: sku, title: sku, tags: [], variants: [{ sku, barcode, price: "1", metafields: [] }] })),
  });
  const row = (n: number, title: string, mpn: string | null, barcode: string | null) => [V(n), `gid://shopify/Product/${n}`, `handle-${n}`, title, "RAM Mount", "ACTIVE", `GPS${n}`, barcode, mpn, null, 1, null, null, null];
  await upsertVariantRows(local.db, [row(1, "Phone mount", "RAM-A-1U", "111"), row(2, "Old arm", "OLD-ARM", null), row(3, "Tablet holder", "RAM-B-1", "222"), row(4, "100% suction_cup", "OLD-2", null)], Date.now(), { shopId: "1", actor: "system" });
  await runImport(local.db, new Response(feed).body as ReadableStream<Uint8Array>, { feedType: "shopify", source: "file", startedBy: "test" });

  app = new Hono<HonoEnv>();
  app.use("*", async (c, next) => {
    c.set("staffUserId", "staff-42");
    c.set("shopId", "1");
    await next();
  });
  app.route("/api/matching", createMatchingRoutes({ gqlFor: () => fakeShopify }));
}, 60_000);
afterAll(async () => {
  await local?.close();
});

const env = () => ({ DB: local.db }) as unknown as HonoEnv["Bindings"];
const get = async (path: string) => {
  const res = await app.request(path, {}, env());
  return { status: res.status, json: (await res.json()) as any };
};
const send = async (method: string, path: string, body?: unknown) => {
  const res = await app.request(path, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }, env());
  return { status: res.status, json: (await res.json()) as any };
};

describe("matching routes", () => {
  test("summary shows the counts saved after the import", async () => {
    const r = await get("/api/matching/summary");
    expect(r.status).toBe(200);
    expect(r.json.summary).toMatchObject({ gpsRamProducts: 4, matched: 2, unmatched: 2, ramSkusCarried: 2 });
    expect(r.json.lastProductRead).toBeNull();
  });

  test("lists: all, matched, unmatched, problems; unmatched first", async () => {
    const all = await get("/api/matching/products");
    expect(all.json.total).toBe(4);
    expect(all.json.products.slice(0, 2).map((p: any) => p.ramSku)).toEqual([null, null]);
    expect((await get("/api/matching/products?view=matched")).json.products.map((p: any) => p.ramSku).sort()).toEqual(["RAM-A-1U", "RAM-B-1U"]);
    expect((await get("/api/matching/products?view=unmatched")).json.total).toBe(2);
    const problems = (await get("/api/matching/products?view=problems")).json;
    expect(problems.products.map((p: any) => p.problems)).toContainEqual(["no_barcode", "no_match"]);
    expect((await get("/api/matching/products?view=everything")).status).toBe(400);
  });

  test("search looks at title, handle, SKU, MPN, barcode and RAM SKU; % and _ are treated as plain text", async () => {
    expect((await get("/api/matching/products?search=tablet")).json.products.map((p: any) => p.variantId)).toEqual([V(3)]);
    expect((await get("/api/matching/products?search=RAM-A")).json.total).toBe(1);
    expect((await get("/api/matching/products?search=100%25")).json.products.map((p: any) => p.variantId)).toEqual([V(4)]);
    expect((await get("/api/matching/products?search=_")).json.products.map((p: any) => p.variantId)).toEqual([V(4)]);
  });

  test("a manual link beats MPN, is audited with the staff user, and the summary updates", async () => {
    const r = await send("POST", "/api/matching/manual-link", { variantId: V(2), ramSku: "RAM-C-1U", reason: "Old part number, same arm" });
    expect(r.status).toBe(200);
    expect(r.json.link).toEqual({ ramSku: "RAM-C-1U", method: "manual", problems: ["no_barcode"] });
    expect(r.json.summary).toMatchObject({ matched: 3, ramSkusCarried: 3 });
    const a = await local.db.prepare("SELECT actor, action, target FROM audit_log WHERE action = 'matching.manual_link'").first();
    expect(a).toEqual({ actor: "staff-42", action: "matching.manual_link", target: V(2) });
    const listed = (await get("/api/matching/products?search=Old%20arm")).json.products[0];
    expect(listed.manual).toMatchObject({ reason: "Old part number, same arm", by: "staff-42" });
  });

  test("a manual 'no RAM match' is allowed", async () => {
    const r = await send("POST", "/api/matching/manual-link", { variantId: V(4), ramSku: null, reason: "Not a RAM part" });
    expect(r.status).toBe(200);
    expect(r.json.link).toMatchObject({ ramSku: null, method: "manual" });
  });

  test("refuses a SKU RAM doesn't have, unknown products, bad input and a missing reason", async () => {
    expect((await send("POST", "/api/matching/manual-link", { variantId: V(2), ramSku: "RAM-ZZZ-9U", reason: "x" })).json.message).toBe(
      "RAM-ZZZ-9U isn't in RAM's live data, so it can't be linked.",
    );
    expect((await send("POST", "/api/matching/manual-link", { variantId: V(99), ramSku: "RAM-A-1U", reason: "x" })).status).toBe(404);
    expect((await send("POST", "/api/matching/manual-link", { variantId: "1 OR 1=1", ramSku: "RAM-A-1U", reason: "x" })).status).toBe(400);
    expect((await send("POST", "/api/matching/manual-link", { variantId: V(2), ramSku: "RAM-A-1U'; --", reason: "x" })).status).toBe(400);
    expect((await send("POST", "/api/matching/manual-link", { variantId: V(2), ramSku: "RAM-A-1U", reason: "  " })).status).toBe(400);
    expect((await send("POST", "/api/matching/manual-link", null)).status).toBe(400);
  });

  test("undo removes the manual link, is audited, and the MPN/barcode result comes back", async () => {
    const r = await send("DELETE", `/api/matching/manual-link/${encodeURIComponent(V(2))}`);
    expect(r.status).toBe(200);
    expect(r.json.summary).toMatchObject({ matched: 2 });
    expect(await local.db.prepare("SELECT count(*) n FROM audit_log WHERE action = 'matching.manual_link_removed'").first()).toEqual({ n: 1 });
    expect((await send("DELETE", `/api/matching/manual-link/${encodeURIComponent(V(2))}`)).status).toBe(404);
  });

  test("read products from Shopify: starts once, refuses a second at the same time, and reports progress", async () => {
    const r = await send("POST", "/api/matching/sync");
    expect(r.json).toMatchObject({ status: "running", pricesIncluded: true });
    expect((await send("POST", "/api/matching/sync")).status).toBe(409);
    expect((await get(`/api/matching/sync/${r.json.syncId}`)).json).toEqual({ status: "running" });
    expect((await get("/api/matching/sync/nope")).status).toBe(404);
    expect((await get("/api/matching/summary")).json.lastProductRead).toMatchObject({ status: "running", startedBy: "staff-42" });
  });

  test("lists never leak RAM's raw product data", async () => {
    const body = JSON.stringify((await get("/api/matching/products")).json);
    expect(body).not.toContain("data_json");
    expect(body).not.toContain("metafields");
  });
});
