// R.1: CSV export of every product matching the search and filters.
// Local D1 with MADE-UP data (products-fixture).
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { openProductsFixture, type ProductsFixture } from "../test-support/products-fixture";
import { EXPORT_COLUMNS, csvCell, exportProducts } from "./export";

let f: ProductsFixture;
const lines = (text: string) => text.replace(/^\uFEFF/, "").trimEnd().split("\r\n");

beforeAll(async () => {
  f = await openProductsFixture();
}, 60_000);
afterAll(async () => {
  await f?.local.close();
});

describe("CSV cells", () => {
  test("every cell is quoted; quotes are doubled; formula starts get a '", () => {
    expect(csvCell("plain")).toBe('"plain"');
    expect(csvCell('1" ball')).toBe('"1"" ball"');
    expect(csvCell("=SUM(A1:A9)")).toBe(`"'=SUM(A1:A9)"`);
    expect(csvCell("+1")).toBe(`"'+1"`);
    expect(csvCell("-1")).toBe(`"'-1"`);
    expect(csvCell("@cmd")).toBe(`"'@cmd"`);
    expect(csvCell("\tx")).toBe(`"'\tx"`);
    expect(csvCell(null)).toBe('""');
    expect(csvCell(12)).toBe('"12"');
  });
});

describe("export", () => {
  test("no filters: a header and one line per product (all pages), as a CSV download", async () => {
    const r = await f.get("/api/products/export");
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(r.headers.get("content-disposition")).toMatch(/^attachment; filename="ram-products-\d{4}-\d{2}-\d{2}\.csv"$/);
    expect(r.headers.get("x-row-count")).toBe("70");
    // The UTF-8 mark is in the file (reading the reply as text drops it, so check the file itself).
    expect((await exportProducts(f.local.db, "1", {})).csv.startsWith("\uFEFF")).toBe(true);
    const ls = lines(r.text);
    expect(ls[0]).toBe(EXPORT_COLUMNS.map((c) => `"${c}"`).join(","));
    expect(ls).toHaveLength(71); // 70 products: more than one 50-row page
    const list = await f.get("/api/products");
    expect(list.json.total).toBe(70);
  });

  test("the same filters as the list give the same products", async () => {
    const q = "?gps=sold,special_order,discontinued&search=a";
    const list = await f.get(`/api/products${q}`);
    const csv = await f.get(`/api/products/export${q}`);
    const csvSkus = lines(csv.text).slice(1).map((l) => l.split(",")[0].replace(/"/g, ""));
    expect(csvSkus).toEqual(list.json.rows.map((r: any) => r.sku));
    expect(csvSkus).toEqual(["ARM-1", "BASE-1", "KIT-1"]);
  });

  test("a product line has the values in use, the store product and the flags", async () => {
    await f.local.db.prepare("INSERT INTO corrections (shop_id, id, sku, field, value_json, reason, created_by) VALUES ('1', 'c1', 'ARM-1', 'ballSize', '\"C\"', 'test', 'staff-1')").run();
    await f.local.db.prepare("INSERT INTO pins_hides (shop_id, id, kit_sku, action, reason, created_by) VALUES ('1', 'h1', 'ARM-1', 'hide', 'x', 'staff-1')").run();
    const ls = lines((await f.get("/api/products/export?search=GC-")).text);
    const kit = ls.find((l) => l.startsWith('"KIT-1"'));
    expect(kit).toBe('"KIT-1","Phone suction kit","Complete kit","","","Suction Cup","No","Car & Truck > Windshield","1","RAM suction kit","GC-100","By MPN","Sold","","",""');
    const arm = ls.find((l) => l.startsWith('"ARM-1"'));
    expect(arm).toBe('"ARM-1","Socket arm","Arm","C ball","","","Unknown","","0","RAM socket arm","GC-200","By MPN","Special order","","Yes","Everywhere"');
    const gpsOnly = ls.find((l) => l.includes("GC-300"));
    expect(gpsOnly).toBe('"","Old swing arm","Your store only","","","","","","","Old swing arm","GC-300","","No RAM match","","",""');
    await f.local.db.prepare("DELETE FROM corrections WHERE id = 'c1'").run();
    await f.local.db.prepare("DELETE FROM pins_hides WHERE id = 'h1'").run();
  });

  test("a title that looks like a formula is made safe", async () => {
    const ls = lines((await f.get("/api/products/export?search=EVIL")).text);
    expect(ls[1].startsWith(`"EVIL-1","'=1+2 ""quoted"" plate"`)).toBe(true);
  });

  test("bad filters are refused", async () => {
    expect((await f.get("/api/products/export?gps=everything")).status).toBe(400);
    expect((await f.get("/api/products/export?filter=nope")).status).toBe(400);
  });
});
