// R.1: combined filters on the Products list. Same group = any of the choices
// (OR); different groups = all of them (AND). Each choice's count is worked out
// with the OTHER groups applied. Local D1 with MADE-UP data (products-fixture).
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { openProductsFixture, V, type ProductsFixture } from "../test-support/products-fixture";

let f: ProductsFixture;
const skus = (j: any) => j.rows.map((r: any) => r.sku ?? r.variantId);

beforeAll(async () => {
  f = await openProductsFixture();
}, 60_000);
afterAll(async () => {
  await f?.local.close();
});

describe("combined filters", () => {
  test("no choices: everything, and the counts for every choice", async () => {
    const r = await f.get("/api/products");
    expect(r.status).toBe(200);
    expect(r.json.total).toBe(70); // 67 RAM products + 3 GPS City only (V3, V7, V8; V6 is another brand)
    expect(r.json.groups).toEqual({ type: [], gps: [], attention: [] });
    expect(r.json.choiceCounts).toEqual({
      type: { kits: 2, parts: 65, gps_only: 3 },
      gps: { sold: 1, special_order: 1, discontinued: 1, not_sold: 64 },
      attention: { problems: 0, corrected: 0, hidden: 0 },
    });
  });

  test("GPS City group: each availability on its own; two choices = either", async () => {
    expect(skus((await f.get("/api/products?gps=sold")).json)).toEqual(["KIT-1"]);
    expect(skus((await f.get("/api/products?gps=special_order")).json)).toEqual(["ARM-1"]);
    expect(skus((await f.get("/api/products?gps=discontinued")).json)).toEqual(["BASE-1"]);
    expect(skus((await f.get("/api/products?gps=sold,special_order")).json)).toEqual(["ARM-1", "KIT-1"]);
    expect((await f.get("/api/products?gps=not_sold")).json.total).toBe(64);
  });

  test("two groups must both match; counts use the other groups", async () => {
    const r = await f.get("/api/products?type=kits&gps=sold,not_sold");
    expect(skus(r.json)).toEqual(["KIT-1", "KIT-2"]);
    expect(r.json.total).toBe(2);
    // Type counts ignore the type choice but keep gps=sold,not_sold: GPS City-only rows have no availability.
    expect(r.json.choiceCounts.type).toEqual({ kits: 2, parts: 63, gps_only: 0 });
    // GPS City counts keep type=kits.
    expect(r.json.choiceCounts.gps).toEqual({ sold: 1, special_order: 0, discontinued: 0, not_sold: 1 });
    expect(skus((await f.get("/api/products?type=parts&gps=sold")).json)).toEqual([]);
  });

  test("Type group: Your store only, or kits OR Your store only", async () => {
    // GPS City-only rows come last, by title: "Old swing arm", "RAM new kit", "RAM spare kit".
    expect(skus((await f.get("/api/products?type=gps_only")).json)).toEqual([V(3), V(8), V(7)]);
    expect(skus((await f.get("/api/products?type=kits,gps_only")).json)).toEqual(["KIT-1", "KIT-2", V(3), V(8), V(7)]);
  });

  test("Attention group, with the search", async () => {
    await f.local.db.prepare("INSERT INTO corrections (shop_id, id, sku, field, value_json, reason, created_by) VALUES ('1', 'c1', 'ARM-1', 'ballSize', '\"C\"', 'test', 'staff-1')").run();
    await f.local.db.prepare("INSERT INTO pins_hides (shop_id, id, kit_sku, action, reason, created_by) VALUES ('1', 'h1', 'KIT-2', 'hide', 'x', 'staff-1')").run();
    expect(skus((await f.get("/api/products?attention=corrected,hidden")).json)).toEqual(["ARM-1", "KIT-2"]);
    expect(skus((await f.get("/api/products?attention=hidden&type=parts")).json)).toEqual([]);
    const s = await f.get("/api/products?search=kit&attention=hidden");
    expect(skus(s.json)).toEqual(["KIT-2"]);
    expect(s.json.choiceCounts.attention).toEqual({ problems: 0, corrected: 0, hidden: 1 });
    expect(s.json.choiceCounts.type).toEqual({ kits: 1, parts: 0, gps_only: 0 });
    await f.local.db.prepare("DELETE FROM corrections WHERE id = 'c1'").run();
    await f.local.db.prepare("DELETE FROM pins_hides WHERE id = 'h1'").run();
  });

  test("the old single filter still works, alone or with groups", async () => {
    expect(skus((await f.get("/api/products?filter=kits")).json)).toEqual(["KIT-1", "KIT-2"]);
    expect((await f.get("/api/products?filter=sold")).json.total).toBe(3); // any GPS City link, as before
    expect(skus((await f.get("/api/products?filter=sold&gps=discontinued")).json)).toEqual(["BASE-1"]);
  });

  // P1: a RAM product linked only to Shopify products that aren't Active is not sold.
  test("draft or archived in Shopify: 'Not Active in Shopify', counted as not sold everywhere", async () => {
    const setStatus = (sku: string, status: string) =>
      f.local.db
        .prepare("UPDATE shopify_products SET status = ? WHERE id IN (SELECT v.product_id FROM product_links l JOIN shopify_variants v ON v.variant_id = l.variant_id WHERE l.ram_sku = ?)")
        .bind(status, sku)
        .run();
    await setStatus("KIT-1", "DRAFT");
    await setStatus("BASE-1", "ARCHIVED"); // its "discontinued" flag no longer counts either
    const all = await f.get("/api/products");
    expect(all.json.choiceCounts.gps).toEqual({ sold: 0, special_order: 1, discontinued: 0, not_sold: 66 });
    expect(skus((await f.get("/api/products?gps=sold,discontinued")).json)).toEqual([]);
    const notSold = await f.get("/api/products?gps=not_sold&type=kits");
    expect(skus(notSold.json)).toEqual(["KIT-1", "KIT-2"]);
    expect(notSold.json.rows.map((r: any) => r.availability)).toEqual(["not_active", "not_sold"]);
    expect((await f.get("/api/products?filter=sold")).json.total).toBe(1); // only ARM-1 (special order) is still sold
    const csv = (await f.get("/api/products/export?type=kits")).text;
    expect(csv.split("\n").find((l) => l.startsWith('"KIT-1"'))).toContain('"Not Active in Shopify"');

    await setStatus("KIT-1", "ACTIVE");
    await setStatus("BASE-1", "ACTIVE");
    expect((await f.get("/api/products")).json.choiceCounts.gps).toEqual({ sold: 1, special_order: 1, discontinued: 1, not_sold: 64 });
  });

  test("bad choices are refused, not ignored", async () => {
    expect((await f.get("/api/products?type=kitz")).status).toBe(400);
    expect((await f.get("/api/products?gps=sold;DROP")).status).toBe(400);
    expect((await f.get("/api/products?attention=__proto__")).status).toBe(400);
    expect((await f.get("/api/products?type=kits,kits")).json.groups.type).toEqual(["kits"]);
  });
});
