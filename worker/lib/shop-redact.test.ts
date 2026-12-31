// P.6: Shopify's "delete shop data" request (shop/redact, sent 48 hours after
// uninstall) removes every record the Products work (P.1–P.5) added for the shop,
// and keeps RAM's own data (RAM's feed is not the shop's data).
// https://shopify.dev/docs/apps/build/compliance/privacy-law-compliance
// MADE-UP data on a local database.
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { openLocalDb, type LocalDb } from "../test-support/local-db";
import { runImport } from "../import/run";
import { upsertVariantRows } from "../matching/bulk";
import { relinkAll } from "../matching/relink";
import { getDb } from "./db";
import type { ShopRow } from "./schema";
import { handleWebhook } from "./webhook-handlers";

const mf = (key: string, value: unknown) => ({ namespace: "ss_context", key, value });
const p = (sku: string, metafields: unknown[]) => ({ handle: sku, title: `Title ${sku}`, tags: [], variants: [{ sku, barcode: `bc-${sku}`, price: "1", metafields }] });
const V = (n: number) => `gid://shopify/ProductVariant/${n}`;
const row = (n: number, mpn: string | null) => [V(n), `gid://shopify/Product/${n}`, `h-${n}`, `GPS ${n}`, "RAM Mount", "ACTIVE", `G${n}`, `b${n}`, mpn, null, 1, "10", "13", null];

let local: LocalDb;
const count = async (table: string) => (await local.db.prepare(`SELECT count(*) AS n FROM ${table}`).first<{ n: number }>())!.n;

beforeAll(async () => {
  local = await openLocalDb();
  const products = [p("KIT-1", [mf("solution_type", "Complete kits")]), p("PART-1", [mf("solution_type", "Components")])];
  const feed = JSON.stringify({ metadata: { generated_at: "2026-12-18T02:00:00-08:00", total_products: products.length }, products });
  await runImport(local.db, new Response(feed).body as ReadableStream<Uint8Array>, { feedType: "shopify", source: "file", startedBy: "test" });
  await upsertVariantRows(local.db, [row(1, "KIT-1"), row(2, "NOPE-1"), row(3, null)], Date.now(), { shopId: "1", actor: "schedule" });
  await local.db.prepare("INSERT INTO manual_links (shop_id, variant_id, ram_sku, reason, created_by) VALUES ('1', ?, 'PART-1', 'same part', 'staff-1')").bind(V(3)).run();
  await relinkAll(local.db, "1", "staff-1");
  await local.db.prepare("INSERT INTO pins_hides (shop_id, id, kit_sku, action, reason, created_by) VALUES ('1', 'h1', 'PART-1', 'hide', 'x', 'staff-1')").run();
  await local.db.prepare("INSERT INTO product_syncs (shop_id, id, kind, status, started_by, started_at) VALUES ('1', 's1', 'bulk', 'completed', 'staff-1', 1)").run();
  // A staff member's import that was cut off, from before imports were logged at the start.
  await local.db.prepare("INSERT INTO feed_imports (id, feed_type, source, status, started_by) VALUES ('cut-off', 'sellable', 'file', 'running', 'staff-9')").run();
  await local.db.prepare("INSERT INTO shops (id, domain, access_token) VALUES ('1', 'gpscity-dev.myshopify.com', 'REVOKED')").run();
}, 60_000);
afterAll(async () => {
  await local?.close();
});

describe("shop/redact and the Products data", () => {
  test("before: the shop's product data, links, hides and history are there", async () => {
    expect(await count("shopify_products")).toBe(3);
    expect(await count("shopify_variants")).toBe(3);
    expect(await count("product_links")).toBe(3);
    expect(await count("manual_links")).toBe(1);
    expect(await count("pins_hides")).toBe(1);
    expect(await count("product_syncs")).toBe(1);
    expect(await count("product_history WHERE variant_id IS NOT NULL")).toBeGreaterThan(0);
  });

  test("after: all of it is deleted, with no orphan history; RAM's own data stays", async () => {
    const shop = (await getDb({ DB: local.db }).query.shops.findFirst()) as ShopRow;
    await handleWebhook(getDb({ DB: local.db }), "SHOP_REDACT", shop);
    for (const t of ["shops", "shopify_products", "shopify_variants", "product_links", "manual_links", "pins_hides", "product_syncs", "product_history"]) {
      expect([t, await count(t)]).toEqual([t, 0]);
    }
    expect(await count("feed_imports WHERE started_by LIKE 'staff-%'")).toBe(0);
    // RAM's feed data isn't the shop's data.
    expect(await count("ram_products")).toBe(2);
    expect(await count("ram_product_versions")).toBe(2);
    expect(await count("import_products")).toBe(2);
    const fk = await local.db.prepare("PRAGMA foreign_key_check").all();
    expect(fk.results).toEqual([]);
  });
});
