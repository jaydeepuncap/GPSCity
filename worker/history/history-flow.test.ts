// P.2: every kind of change writes exactly the right history line(s), at the
// moment it happens, and nothing is written when nothing changed.
// Local D1 with MADE-UP data. The session check is stubbed (staff-42).
import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { HonoEnv } from "../env";
import { addStore, openLocalDb, type LocalDb } from "../test-support/local-db";
import { runImport } from "../import/run";
import { rollBack } from "../import/switch";
import { upsertVariantRows, type AdminGql } from "../matching/bulk";
import { relinkAll } from "../matching/relink";
import { handleProductWebhook } from "../matching/product-webhooks";
import { clearEngineCache } from "../builder/engine-data";
import { partRoutes } from "../routes/parts";
import { matchingRoutes } from "../routes/matching";
import { rulesRoutes } from "../routes/rules";
import { historyStatements } from "./record";

const mf = (key: string, value: unknown) => ({ namespace: "ss_context", key, value });
/** 100 made-up products P-000…P-099 (P-000 is a kit), with per-SKU changes, SKUs left out, and extra SKUs. */
function feed(opts: { titles?: Record<string, string>; devices?: Record<string, string>; skip?: string[]; extra?: string[]; count?: number } = {}) {
  const skus = [...Array.from({ length: opts.count ?? 100 }, (_, i) => `P-${String(i).padStart(3, "0")}`), ...(opts.extra ?? [])].filter((s) => !opts.skip?.includes(s));
  const products = skus.map((sku) => ({
    handle: sku,
    title: opts.titles?.[sku] ?? `Part ${sku}`,
    tags: [],
    variants: [
      {
        sku,
        barcode: `bc-${sku}`,
        price: "1",
        metafields: [
          mf("solution_type", sku === "P-000" ? "Complete kits" : "Components"),
          mf("device_make_model", opts.devices?.[sku] ?? (sku === "P-001" || sku === "P-000" ? "Phone>Acme>Phone 11" : "")),
        ],
      },
    ],
  }));
  return new Response(JSON.stringify({ metadata: { generated_at: "2026-12-18T02:00:00-08:00", total_products: products.length }, products })).body as ReadableStream<Uint8Array>;
}
const run = (body: ReadableStream<Uint8Array>) => runImport(local.db, body, { feedType: "shopify", source: "file", startedBy: "schedule" });
const V = (n: number) => `gid://shopify/ProductVariant/${n}`;
const row = (n: number, mpn: string | null, over: { afs?: number; price?: string } = {}) => [V(n), `gid://shopify/Product/${n}`, `h-${n}`, `Product ${n}`, "RAM Mount", "ACTIVE", `G${n}`, `b${n}`, mpn, null, over.afs ?? 1, over.price ?? "9.99", null, null];

let local: LocalDb;
let app: Hono<HonoEnv>;
let mark = 0;
/** History lines written since the last call. */
async function newLines() {
  const r = await local.db
    .prepare("SELECT rowid, kind, ram_sku, variant_id, actor, summary FROM product_history WHERE rowid > ? ORDER BY rowid")
    .bind(mark)
    .all<{ rowid: number; kind: string; ram_sku: string | null; variant_id: string | null; actor: string; summary: string }>();
  if (r.results.length) mark = r.results[r.results.length - 1].rowid;
  return r.results.map(({ rowid: _r, ...x }) => x);
}
const call = async (method: string, path: string, body?: unknown) => {
  const r = await app.request(
    path,
    { method, headers: body === undefined ? {} : { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) },
    { DB: local.db } as unknown as HonoEnv["Bindings"],
  );
  return { status: r.status, json: (await r.json()) as any };
};

beforeAll(async () => {
  local = await openLocalDb();
  await addStore(local.db);
  clearEngineCache();
  app = new Hono<HonoEnv>();
  app.use("*", async (c, next) => {
    c.set("staffUserId", "staff-42");
    c.set("shopId", "1");
    await next();
  });
  app.route("/api/parts", partRoutes);
  app.route("/api/matching", matchingRoutes);
  app.route("/api/rules", rulesRoutes);
}, 60_000);
afterAll(async () => {
  await local?.close();
  clearEngineCache();
});

describe("history from RAM updates", () => {
  let night3 = "";

  test("the first update: one 'added' line per product", async () => {
    expect((await run(feed())).status).toBe("live");
    const lines = await newLines();
    expect(lines).toHaveLength(100);
    expect(lines[0]).toEqual({ kind: "ram_added", ram_sku: "P-000", variant_id: null, actor: "schedule", summary: "Added by a RAM update" });
  });

  test("the same file again writes nothing", async () => {
    expect((await run(feed())).status).toBe("live");
    expect(await newLines()).toEqual([]);
  });

  test("changed, removed and added products: exactly one line each", async () => {
    const r = await run(feed({ titles: { "P-001": "Part P-001 v2" }, devices: { "P-001": "Phone>Acme>Phone 11|Phone>Acme>Phone 12" }, skip: ["P-099"], extra: ["NEW-1"] }));
    expect(r.status).toBe("live");
    night3 = r.importId;
    expect(await newLines()).toEqual([
      { kind: "ram_added", ram_sku: "NEW-1", variant_id: null, actor: "schedule", summary: "Added by a RAM update" },
      { kind: "ram_removed", ram_sku: "P-099", variant_id: null, actor: "schedule", summary: "No longer in RAM's file" },
      { kind: "ram_changed", ram_sku: "P-001", variant_id: null, actor: "schedule", summary: "RAM changed: title, devices (1 → 2)" },
    ]);
  });

  test("a REJECTED update writes nothing", async () => {
    expect((await run(feed({ count: 50 }))).status).toBe("rejected");
    expect(await newLines()).toEqual([]);
  });

  test("a product that comes back says so; a roll back is credited to staff", async () => {
    expect((await run(feed({ titles: { "P-001": "Part P-001 v2" }, devices: { "P-001": "Phone>Acme>Phone 11|Phone>Acme>Phone 12" }, extra: ["NEW-1"] }))).status).toBe("live");
    expect(await newLines()).toEqual([{ kind: "ram_back", ram_sku: "P-099", variant_id: null, actor: "schedule", summary: "Back in RAM's file" }]);
    await rollBack(local.db, night3, { actor: "staff-1", shopId: "1" });
    expect(await newLines()).toEqual([
      { kind: "ram_removed", ram_sku: "P-099", variant_id: null, actor: "staff-1", summary: "Not in RAM's data after staff rolled back to an earlier update" },
    ]);
  });
});

describe("history from Shopify and from matching", () => {
  test("first read, then first match (or no match)", async () => {
    await upsertVariantRows(local.db, [row(1, "P-001"), row(2, "NOPE")], Date.now(), { shopId: "1", actor: "schedule" });
    expect(await newLines()).toEqual([
      { kind: "shopify_added", ram_sku: null, variant_id: V(1), actor: "schedule", summary: "First read from Shopify" },
      { kind: "shopify_added", ram_sku: null, variant_id: V(2), actor: "schedule", summary: "First read from Shopify" },
    ]);
    await relinkAll(local.db, "1", "system");
    expect(await newLines()).toEqual([
      { kind: "link_changed", ram_sku: "P-001", variant_id: V(1), actor: "system", summary: "Now linked to P-001 (by MPN)" },
      { kind: "link_changed", ram_sku: null, variant_id: V(2), actor: "system", summary: "No RAM match found" },
    ]);
  });

  test("reading the same products again, or a stock/price-only change, writes nothing", async () => {
    await upsertVariantRows(local.db, [row(1, "P-001", { afs: 0, price: "12.49" }), row(2, "NOPE")], Date.now(), { shopId: "1", actor: "schedule" });
    await relinkAll(local.db, "1", "system");
    expect(await newLines()).toEqual([]);
  });

  test("an MPN changed in Shopify: one Shopify line, then one link line", async () => {
    await upsertVariantRows(local.db, [row(2, "P-002")], Date.now(), { shopId: "1", actor: "webhook" });
    expect(await newLines()).toEqual([{ kind: "shopify_changed", ram_sku: null, variant_id: V(2), actor: "webhook", summary: "Changed in Shopify: MPN (NOPE → P-002)" }]);
    await relinkAll(local.db, "1", "webhook");
    expect(await newLines()).toEqual([{ kind: "link_changed", ram_sku: "P-002", variant_id: V(2), actor: "webhook", summary: "Now linked to P-002 (by MPN)" }]);
  });

  test("deleted in Shopify, then back", async () => {
    const gql: AdminGql = async <T>() => ({ product: null }) as T;
    expect(await handleProductWebhook(local.db, gql, "1", "PRODUCTS_DELETE", { id: 2 })).toMatchObject({ action: "deleted" });
    expect(await newLines()).toEqual([{ kind: "shopify_deleted", ram_sku: null, variant_id: V(2), actor: "webhook", summary: "Deleted in Shopify" }]);
    await upsertVariantRows(local.db, [row(2, "P-002")], Date.now(), { shopId: "1", actor: "schedule" });
    expect(await newLines()).toEqual([{ kind: "shopify_back", ram_sku: null, variant_id: V(2), actor: "schedule", summary: "Back in Shopify" }]);
  });
});

describe("history from staff actions", () => {
  test("a staff edit shows before → after; undoing it is a line too", async () => {
    const add = await call("POST", "/api/parts/P-001/corrections", { field: "drilling", value: "required", reason: "needs drilling" });
    expect(add.status).toBe(200);
    expect(await newLines()).toEqual([
      { kind: "correction_added", ram_sku: "P-001", variant_id: null, actor: "staff-42", summary: "Staff changed the mounting (drilling): not known → drilling needed" },
    ]);
    expect((await call("DELETE", `/api/parts/P-001/corrections/${add.json.correctionId}`)).status).toBe(200);
    expect(await newLines()).toEqual([{ kind: "correction_undone", ram_sku: "P-001", variant_id: null, actor: "staff-42", summary: "Staff undid the edit to the mounting (drilling)" }]);
  });

  test("a refused edit writes nothing", async () => {
    expect((await call("POST", "/api/parts/P-001/corrections", { field: "ballSize", value: "Z", reason: "x" })).status).toBe(400);
    expect(await newLines()).toEqual([]);
  });

  test("a manual link and its removal, each followed by the resulting link change", async () => {
    expect((await call("POST", "/api/matching/manual-link", { variantId: V(1), ramSku: "P-003", reason: "same part" })).status).toBe(200);
    expect(await newLines()).toEqual([
      { kind: "manual_link", ram_sku: "P-003", variant_id: V(1), actor: "staff-42", summary: "Staff linked this product to P-003" },
      { kind: "link_changed", ram_sku: "P-003", variant_id: V(1), actor: "staff-42", summary: "Link changed: P-001 → P-003 (chosen by staff)" },
    ]);
    expect((await call("DELETE", `/api/matching/manual-link/${encodeURIComponent(V(1))}`)).status).toBe(200);
    expect(await newLines()).toEqual([
      { kind: "manual_link_removed", ram_sku: "P-003", variant_id: V(1), actor: "staff-42", summary: "Staff removed the manual link" },
      { kind: "link_changed", ram_sku: "P-001", variant_id: V(1), actor: "staff-42", summary: "Link changed: P-003 → P-001 (by MPN)" },
    ]);
  });

  test("hide (for one device) and unhide; pin", async () => {
    const hide = await call("POST", "/api/rules/pins", { kitSku: "P-000", action: "hide", device: { make: "Acme", model: "Phone 11" }, reason: "wrong fit" });
    expect(hide.status).toBe(200);
    expect(await newLines()).toEqual([{ kind: "hidden", ram_sku: "P-000", variant_id: null, actor: "staff-42", summary: "Staff hid this kit for Acme Phone 11" }]);
    expect((await call("DELETE", `/api/rules/pins/${hide.json.id}`)).status).toBe(200);
    expect(await newLines()).toEqual([{ kind: "unhidden", ram_sku: "P-000", variant_id: null, actor: "staff-42", summary: "Staff unhid this kit for Acme Phone 11" }]);
    expect((await call("POST", "/api/rules/pins", { kitSku: "P-000", action: "pin", position: 1, reason: "best seller" })).status).toBe(200);
    expect(await newLines()).toEqual([{ kind: "pinned", ram_sku: "P-000", variant_id: null, actor: "staff-42", summary: "Staff pinned this kit at position 1" }]);
  });
});

describe("all-or-nothing", () => {
  test("if a history line can't be saved, the change it belongs to isn't saved either", async () => {
    const before = await local.db.prepare("SELECT count(*) n FROM manual_links").first<{ n: number }>();
    await expect(
      local.db.batch([
        local.db.prepare("INSERT INTO manual_links (shop_id, variant_id, ram_sku, reason, created_by) VALUES ('1', ?, 'P-004', 'x', 'staff-1')").bind(V(2)),
        ...historyStatements(local.db, "1", [{ at: Date.now(), kind: "manual_link", ramSku: "NOT-A-RAM-SKU", variantId: V(2), actor: "staff-1", summary: "x" }]),
      ]),
    ).rejects.toThrow(/FOREIGN KEY/);
    expect(await local.db.prepare("SELECT count(*) n FROM manual_links").first<{ n: number }>()).toEqual(before);
    expect(await newLines()).toEqual([]);
  });
});
