import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { HonoEnv } from "../env";
import { addStore, openLocalDb, type LocalDb } from "../test-support/local-db";
import { runImport } from "../import/run";
import { getLiveImportId } from "../import/write";
import { upsertVariantRows } from "../matching/bulk";
import { importRoutes } from "./imports";

// "What changed" and roll back, on a local D1 with MADE-UP feeds.

const product = (sku: string, title = sku) => ({ handle: sku, title, tags: [], variants: [{ sku, barcode: `bc-${sku}`, price: "1", metafields: [] }] });
const feed = (products: unknown[]) => JSON.stringify({ metadata: { generated_at: "2026-12-18T02:00:00-08:00", total_products: products.length }, products });
const stream = (t: string) => new Response(t).body as ReadableStream<Uint8Array>;

let local: LocalDb;
let app: Hono<HonoEnv>;
const env = () => ({ DB: local.db, RAM_FEEDS: local.feeds }) as unknown as HonoEnv["Bindings"];
const get = async (p: string) => {
  const r = await app.request(p, {}, env());
  return { status: r.status, json: (await r.json()) as any };
};
const post = async (p: string) => {
  const r = await app.request(p, { method: "POST" }, env());
  return { status: r.status, json: (await r.json()) as any };
};

const base = Array.from({ length: 40 }, (_, i) => product(`P-${String(i).padStart(2, "0")}U`));
let night1 = "";
let night2 = "";
let rejected = "";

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

  await upsertVariantRows(local.db, [["gid://shopify/ProductVariant/1", "gid://shopify/Product/1", "h1", "x", "RAM Mount", "ACTIVE", "G1", null, "P-00U", null, 1, null, null, null]], Date.now(), { shopId: "1", actor: "system" });
  night1 = (await runImport(local.db, stream(feed(base)), { feedType: "shopify", source: "file", startedBy: "schedule" })).importId;
  // Night 2: P-00U renamed (changed), P-39U removed, NEW-1U added.
  const n2 = [product("P-00U", "Renamed"), ...base.slice(1, 39), product("NEW-1U", "Brand new")];
  night2 = (await runImport(local.db, stream(feed(n2)), { feedType: "shopify", source: "file", startedBy: "schedule" })).importId;
  rejected = (await runImport(local.db, stream(feed(base.slice(0, 5))), { feedType: "shopify", source: "file", startedBy: "schedule" })).importId;
  await local.db.prepare("INSERT INTO corrections (shop_id, id, sku, field, value_json, created_by) VALUES ('1', 'c1', 'P-01U', 'ballSize', '\"C\"', 'staff-1')").run();
}, 60_000);
afterAll(async () => {
  await local?.close();
});

describe("what changed", () => {
  test("lists SKUs added, changed and removed compared with the import before it, with titles", async () => {
    const r = await get(`/api/imports/${night2}/changes`);
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({
      comparedWith: night1,
      counts: { added: 1, changed: 1, removed: 1 },
      added: [{ sku: "NEW-1U", title: "Brand new" }],
      changed: [{ sku: "P-00U", title: "Renamed" }],
      removed: [{ sku: "P-39U", title: "P-39U" }],
    });
  });

  test("the first import: everything is new", async () => {
    const r = await get(`/api/imports/${night1}/changes`);
    expect(r.json).toMatchObject({ comparedWith: null, counts: { added: 40, changed: 0, removed: 0 }, note: "This is the first import, so everything in it is new." });
  });

  test("a rejected import is compared with the last good one", async () => {
    expect((await get(`/api/imports/${rejected}/changes`)).json).toMatchObject({ comparedWith: night2, counts: { removed: 35 } });
  });

  test("unknown ids give 404", async () => {
    expect((await get("/api/imports/nope/changes")).status).toBe(404);
    expect((await get("/api/imports/bad%20id/changes")).status).toBe(404);
  });
});

describe("roll back", () => {
  test("makes the earlier import live again, audits it with the staff user, relinks, and keeps corrections (test H)", async () => {
    expect(await getLiveImportId(local.db, "shopify")).toBe(night2);
    const r = await post(`/api/imports/${night1}/rollback`);
    expect(r.status).toBe(200);
    expect(r.json.liveImportId).toBe(night1);
    expect(r.json.matching).toMatchObject({ liveImportId: night1, matched: 1 });
    expect(await getLiveImportId(local.db, "shopify")).toBe(night1);
    const statuses = await local.db.prepare("SELECT id, status FROM feed_imports").all<{ id: string; status: string }>();
    const by = Object.fromEntries(statuses.results.map((x) => [x.id, x.status]));
    expect([by[night1], by[night2], by[rejected]]).toEqual(["live", "rolled_back", "rejected"]);
    expect(await local.db.prepare("SELECT actor FROM audit_log WHERE action = 'import.rollback' AND target = ?").bind(night1).first()).toEqual({ actor: "staff-42" });
    expect(await local.db.prepare("SELECT count(*) n FROM corrections").first()).toEqual({ n: 1 });
  });

  test("rolling forward again to the newer import also works", async () => {
    expect((await post(`/api/imports/${night2}/rollback`)).status).toBe(200);
    expect(await getLiveImportId(local.db, "shopify")).toBe(night2);
  });

  test("a rejected import can't be made live; unknown ids give 404", async () => {
    const r = await post(`/api/imports/${rejected}/rollback`);
    expect(r).toEqual({ status: 400, json: { error: "bad_request", message: "Only an import that was live before can be restored." } });
    expect((await post("/api/imports/does-not-exist/rollback")).status).toBe(404);
  });
});
