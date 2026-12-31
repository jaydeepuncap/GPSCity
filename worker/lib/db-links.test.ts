// P.1: the database's own link checks (foreign keys), on a local D1 with
// MADE-UP data. D1 checks links on every statement:
// https://developers.cloudflare.com/d1/sql-api/foreign-keys/
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { addStore, openLocalDb, type LocalDb } from "../test-support/local-db";
import { runImport } from "../import/run";
import { refreshProductDeleted, upsertVariantRows } from "../matching/bulk";

function ramFeed(skus: string[]): string {
  return JSON.stringify({
    metadata: { generated_at: "2026-12-18T02:00:00-08:00", total_products: skus.length },
    products: skus.map((sku, i) => ({ handle: sku, title: sku, tags: [], variants: [{ sku, barcode: `00${i}`, price: "1", metafields: [] }] })),
  });
}
const stream = (text: string) => new Response(text).body as ReadableStream<Uint8Array>;
// One input row = one variant joined to its product (UPSERT_COLUMNS order).
const row = (variant: string, product: string, mpn: string | null) => [variant, product, `handle-${product}`, `Title ${product}`, "RAM Mount", "ACTIVE", `GPS-${variant}`, null, mpn, null, 1, null, null, null];
const V = (n: string) => `gid://shopify/ProductVariant/${n}`;
const P = (n: string) => `gid://shopify/Product/${n}`;

describe("database links (local D1, made-up data)", () => {
  let local: LocalDb;
  const n = async (sql: string, ...binds: unknown[]) => (await local.db.prepare(sql).bind(...binds).first<{ n: number }>())!.n;
  const refused = (sql: string, ...binds: unknown[]) => expect(local.db.prepare(sql).bind(...binds).run()).rejects.toThrow(/FOREIGN KEY constraint failed/);

  beforeAll(async () => {
    local = await openLocalDb();
    await addStore(local.db);
    const r = await runImport(local.db, stream(ramFeed(["RAM-A-1U", "RAM-B-1U"])), { feedType: "shopify", source: "file", startedBy: "schedule" });
    expect(r.status).toBe("live");
    await upsertVariantRows(local.db, [row(V("11"), P("1"), "RAM-A-1U"), row(V("12"), P("1"), "RAM-A-1U"), row(V("21"), P("2"), "RAM-B-1U"), row("csv:h3", "csv:h3", null)], Date.now(), { shopId: "1", actor: "system" });
  }, 60_000);
  afterAll(async () => {
    await local?.close();
  });

  test("every RAM SKU gets one permanent row, kept when RAM drops it", async () => {
    expect(await n("SELECT count(*) n FROM ram_products")).toBe(2);
    const r = await runImport(local.db, stream(ramFeed(["RAM-A-1U", "RAM-C-1U"])), { feedType: "shopify", source: "file", startedBy: "schedule" });
    expect(r.status).toBe("live");
    const skus = (await local.db.prepare("SELECT sku FROM ram_products ORDER BY sku").all<{ sku: string }>()).results.map((x) => x.sku);
    expect(skus).toEqual(["RAM-A-1U", "RAM-B-1U", "RAM-C-1U"]);
  });

  test("a Shopify product with two variants is ONE product row and two variant rows", async () => {
    expect(await n("SELECT count(*) n FROM shopify_products")).toBe(3);
    expect(await n("SELECT count(*) n FROM shopify_variants")).toBe(4);
    expect(await n("SELECT count(*) n FROM shopify_variants WHERE product_id = ?", P("1"))).toBe(2);
    const ids = (await local.db.prepare("SELECT id, numeric_id FROM shopify_products ORDER BY id").all()).results;
    expect(ids).toEqual([
      { id: "csv:h3", numeric_id: null },
      { id: P("1"), numeric_id: "1" },
      { id: P("2"), numeric_id: "2" },
    ]);
  });

  test("the database refuses links to things that don't exist", async () => {
    await refused("INSERT INTO shopify_variants (shop_id, variant_id, product_id) VALUES ('1', ?, ?)", V("99"), P("404"));
    await refused("INSERT INTO product_links (shop_id, variant_id, ram_sku) VALUES ('1', ?, ?)", V("404"), null);
    await refused("UPDATE product_links SET ram_sku = 'NOPE-1U' WHERE variant_id = ?", V("11"));
    await refused("INSERT INTO manual_links (shop_id, variant_id, ram_sku, created_by) VALUES ('1', ?, ?, 'staff-1')", V("404"), null);
    await refused("INSERT INTO manual_links (shop_id, variant_id, ram_sku, created_by) VALUES ('1', ?, ?, 'staff-1')", V("11"), "NOPE-1U");
    await refused("INSERT INTO corrections (shop_id, id, sku, field, value_json, created_by) VALUES ('1', 'c1', 'NOPE-1U', 'ballSize', '\"C\"', 'staff-1')");
    const live = await local.db.prepare("SELECT id FROM feed_imports WHERE status = 'live'").first<{ id: string }>();
    const hash = await local.db.prepare("SELECT hash FROM ram_product_versions LIMIT 1").first<{ hash: string }>();
    await refused("INSERT INTO import_products (import_id, sku, hash) VALUES (?, 'NOPE-1U', ?)", live!.id, hash!.hash);
    await refused("INSERT INTO product_history (shop_id, id, kind, ram_sku, actor, summary) VALUES ('1', 'h1', 'pinned', 'NOPE-1U', 'staff-1', 'x')");
    await refused("INSERT INTO product_history (shop_id, id, kind, variant_id, actor, summary) VALUES ('1', 'h2', 'shopify_changed', ?, 'system', 'x')", V("404"));
    // …and accepts them when they do exist.
    await local.db.prepare("INSERT INTO manual_links (shop_id, variant_id, ram_sku, reason, created_by) VALUES ('1', ?, 'RAM-B-1U', 'test', 'staff-1')").bind(V("21")).run();
    await local.db.prepare("INSERT INTO product_history (shop_id, id, kind, ram_sku, variant_id, actor, summary) VALUES ('1', 'h3', 'manual_link', 'RAM-B-1U', ?, 'staff-1', 'x')").bind(V("21")).run();
  });

  test("a product counts as deleted only when every variant is deleted", async () => {
    await local.db.prepare("UPDATE shopify_variants SET deleted = 1 WHERE variant_id = ?").bind(V("11")).run();
    await refreshProductDeleted(local.db, "1", P("1"));
    expect(await n("SELECT deleted n FROM shopify_products WHERE id = ?", P("1"))).toBe(0);
    await local.db.prepare("UPDATE shopify_variants SET deleted = 1 WHERE variant_id = ?").bind(V("12")).run();
    await refreshProductDeleted(local.db, "1");
    expect(await n("SELECT deleted n FROM shopify_products WHERE id = ?", P("1"))).toBe(1);
    // Seen again in Shopify: back to not deleted.
    await upsertVariantRows(local.db, [row(V("12"), P("1"), "RAM-A-1U")], Date.now(), { shopId: "1", actor: "system" });
    expect(await n("SELECT deleted n FROM shopify_products WHERE id = ?", P("1"))).toBe(0);
  });

  test("removing a store product removes its variants, links and history, never RAM's data", async () => {
    const ramBefore = await n("SELECT count(*) n FROM ram_products");
    await local.db.prepare("DELETE FROM shopify_products WHERE id = ?").bind(P("2")).run();
    expect(await n("SELECT count(*) n FROM shopify_variants WHERE product_id = ?", P("2"))).toBe(0);
    expect(await n("SELECT count(*) n FROM product_links WHERE variant_id = ?", V("21"))).toBe(0);
    expect(await n("SELECT count(*) n FROM manual_links WHERE variant_id = ?", V("21"))).toBe(0);
    expect(await n("SELECT count(*) n FROM product_history WHERE id = 'h3'")).toBe(0);
    expect(await n("SELECT count(*) n FROM ram_products")).toBe(ramBefore);
  });

  test("tidying away an old import keeps its history row (the import link is cleared)", async () => {
    const old = await local.db.prepare("SELECT id FROM feed_imports WHERE status = 'archived'").first<{ id: string }>();
    await local.db.prepare("INSERT INTO product_history (shop_id, id, kind, ram_sku, import_id, actor, summary) VALUES ('1', 'h4', 'ram_added', 'RAM-B-1U', ?, 'schedule', 'x')").bind(old!.id).run();
    await local.db.prepare("DELETE FROM feed_imports WHERE id = ?").bind(old!.id).run();
    expect(await local.db.prepare("SELECT ram_sku, import_id FROM product_history WHERE id = 'h4'").first()).toEqual({ ram_sku: "RAM-B-1U", import_id: null });
    expect(await n("SELECT count(*) n FROM ram_products WHERE sku = 'RAM-B-1U'")).toBe(1);
  });
});
