// P.3: the Products screen's data (list, search, filter counts, paging,
// details, history). Local D1 with a MADE-UP feed; session check stubbed (staff-42).
import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { HonoEnv } from "../env";
import { addStore, openLocalDb, type LocalDb } from "../test-support/local-db";
import { runImport } from "../import/run";
import { upsertVariantRows } from "../matching/bulk";
import { relinkAll } from "../matching/relink";
import { productRoutes } from "./products";

const mf = (key: string, value: unknown) => ({ namespace: key.startsWith("@") ? "variant_attrs" : "ss_context", key: key.replace("@", ""), value });
const p = (sku: string, title: string, metafields: unknown[]) => ({ handle: sku, title, tags: [], variants: [{ sku, barcode: `bc-${sku}`, price: "1", metafields }] });
const products = [
  p("KIT-1", "Phone suction kit", [mf("solution_type", "Complete kits"), mf("device_make_model", "Phone>Acme>Phone 11"), mf("vehicle", "Car & Truck>Windshield"), mf("mount_function", "Suction Cup"), mf("@components", { "HOLDER-1": "1", "ARM-1": "2", "BASE-1": "3" })]),
  p("KIT-2", "Zed kit", [mf("solution_type", "Complete kits"), mf("device_make_model", "Phone>Zed>Phone 15")]),
  p("HOLDER-1", "Phone holder", [mf("solution_type", "Holders"), mf("device_make_model", "Phone>Acme>Phone 11"), mf("@ball_and_arm", { ball_size: "B" })]),
  p("ARM-1", "Socket arm", [mf("solution_type", "Components"), mf("part_type", "Socket Arm"), mf("@ball_and_arm", { ball_size: "B" })]),
  p("BASE-1", "Suction base 100%_x", [mf("solution_type", "Components"), mf("part_type", "Base"), mf("@ball_and_arm", { ball_size: "B" }), mf("hole_pattern", "AMPS 4-Hole")]),
  p("PLATE-1", "Round plate", [mf("solution_type", "Components"), mf("part_type", "Ball|Adapter Plate|Base"), mf("hole_pattern", "AMPS 4-Hole"), mf("mount_function", "Drill-Down")]),
  ...Array.from({ length: 60 }, (_, i) => p(`BULK-${String(i).padStart(3, "0")}`, `Bulk part ${i}`, [mf("solution_type", "Components"), mf("part_type", "Base")])),
];
const V = (n: number) => `gid://shopify/ProductVariant/${n}`;
// variant, product, handle, title, vendor, status, GPS SKU, barcode, MPN, availability, afs, priceUs, priceCa, updatedAt
const row = (n: number, title: string, sku: string, barcode: string | null, mpn: string | null, availability: string | null) => [V(n), `gid://shopify/Product/${n}`, `h-${n}`, title, "RAM Mount", "ACTIVE", sku, barcode, mpn, availability, 1, null, null, null];

let local: LocalDb;
let app: Hono<HonoEnv>;
const get = async (path: string) => {
  const r = await app.request(path, {}, { DB: local.db } as unknown as HonoEnv["Bindings"]);
  return { status: r.status, json: (await r.json()) as any };
};
const skus = (j: any) => j.rows.map((r: any) => r.sku ?? r.variantId);

beforeAll(async () => {
  local = await openLocalDb();
  await addStore(local.db);
  app = new Hono<HonoEnv>();
  app.use("*", (c, next) => (c.set("shopId", "1"), next())); // the store signed in
  app.route("/api/products", productRoutes);
  const feed = JSON.stringify({ metadata: { generated_at: "2026-12-18T02:00:00-08:00", total_products: products.length }, products });
  expect((await runImport(local.db, new Response(feed).body as ReadableStream<Uint8Array>, { feedType: "shopify", source: "file", startedBy: "schedule" })).status).toBe("live");
  await upsertVariantRows(
    local.db,
    [
      row(1, "RAM suction kit", "GC-100", null, "KIT-1", null),
      row(2, "RAM socket arm", "GC-200", null, "ARM-1", "special_order"),
      row(3, "Old swing arm", "GC-300", null, "NOPE-1", null),
      row(4, "RAM base", "GC-400", "bc-BASE-1", null, "discontinued"),
      row(5, "RAM plate", "GC-500", null, "PLATE-1", null),
    ],
    Date.now(),
    { shopId: "1", actor: "schedule" },
  );
  await local.db.prepare("UPDATE shopify_variants SET deleted = 1 WHERE variant_id = ?").bind(V(5)).run();
  await relinkAll(local.db, "1", "system");
}, 60_000);
afterAll(async () => {
  await local?.close();
});

describe("Products list", () => {
  test("RAM rows + store-only rows, counts per filter, totals, sorted by SKU with store-only last", async () => {
    const r = await get("/api/products");
    expect(r.status).toBe(200);
    // P.6 (approved by Nil): the "Link problems" count was added; 0 in this made-up data.
    expect(r.json.counts).toEqual({ all: 67, kits: 2, parts: 64, sold: 3, not_sold: 63, gps_only: 1, problems: 0, corrected: 0, hidden: 0 });
    expect(r.json.totals).toEqual({ ramProducts: 66, gpsOnly: 1 });
    expect(r.json).toMatchObject({ total: 67, page: 1, pageSize: 10, filter: "all", search: "" });
    expect(r.json.rows).toHaveLength(10);
    expect(skus(r.json).slice(0, 3)).toEqual(["ARM-1", "BASE-1", "BULK-000"]);
    expect(r.json.ramDataFrom).toMatchObject({ fileGeneratedAt: "2026-12-18T02:00:00-08:00" });
    // 10 a page (approved change): 67 made-up products make 7 pages.
    const p2 = await get("/api/products?page=2");
    expect(skus(p2.json)).toEqual(Array.from({ length: 10 }, (_, i) => `BULK-${String(8 + i).padStart(3, "0")}`));
    const p7 = await get("/api/products?page=7");
    expect(skus(p7.json)).toEqual(["BULK-058", "BULK-059", "HOLDER-1", "KIT-1", "KIT-2", "PLATE-1", V(3)]);
    expect((await get("/api/products?page=8")).json.rows).toEqual([]);
  });

  test("each row shows the values in use and the store product, with the right badge", async () => {
    const rows = [...(await get("/api/products?filter=kits")).json.rows, ...(await get("/api/products?search=-1")).json.rows];
    const by = (sku: string) => rows.find((r: any) => r.sku === sku);
    expect(by("KIT-1")).toMatchObject({
      kind: "ram",
      typeLabel: "Complete kit",
      isKit: true,
      mountMethods: ["Suction Cup"],
      drilling: "not_needed",
      locations: [{ area: "Car & Truck", spot: "Windshield" }],
      deviceCount: 1,
      availability: "sold",
      linked: [{ variantId: V(1), numericId: "1", gpsSku: "GC-100", mpn: "KIT-1", method: "mpn", title: "RAM suction kit" }],
    });
    expect(by("ARM-1")).toMatchObject({ typeLabel: "Arm", ballSize: "B", availability: "special_order" });
    expect(by("BASE-1")).toMatchObject({ typeLabel: "Base", holePatterns: ["AMPS 4-Hole"], availability: "discontinued", linked: [{ method: "barcode", gpsSku: "GC-400" }] });
    expect(by("PLATE-1")).toMatchObject({ typeLabel: "Plate / Base", drilling: "required", availability: "not_sold", linked: [] });
    expect(by("HOLDER-1")).toMatchObject({ typeLabel: "Holder", availability: "not_sold" });
    const gps = (await get("/api/products?filter=gps_only")).json.rows;
    expect(gps).toEqual([expect.objectContaining({ kind: "gps", sku: null, variantId: V(3), typeLabel: "Your store only", availability: "no_ram_match", linked: [expect.objectContaining({ gpsSku: "GC-300", mpn: "NOPE-1", method: null })] })]);
  });

  test("filters", async () => {
    expect(skus((await get("/api/products?filter=kits")).json)).toEqual(["KIT-1", "KIT-2"]);
    expect(skus((await get("/api/products?filter=sold")).json)).toEqual(["ARM-1", "BASE-1", "KIT-1"]);
    expect((await get("/api/products?filter=not_sold")).json.total).toBe(63);
    expect((await get("/api/products?filter=parts")).json.total).toBe(64);
    expect((await get("/api/products?filter=nope")).status).toBe(400);
  });

  test("one search box: RAM SKU, title, RAM barcode, store SKU, MPN, GPS barcode, device; % and _ are plain text", async () => {
    const s = async (q: string, filter = "all") => skus((await get(`/api/products?filter=${filter}&search=${encodeURIComponent(q)}`)).json);
    expect(await s("kit-1")).toEqual(["KIT-1"]); // RAM SKU (any case)
    expect(await s("suction")).toEqual(["BASE-1", "KIT-1"]); // RAM title
    expect(await s("bc-PLATE")).toEqual(["PLATE-1"]); // RAM barcode
    expect(await s("GC-100")).toEqual(["KIT-1"]); // GPS City SKU of the linked product
    expect(await s("GC-300")).toEqual([V(3)]); // GPS City-only product
    expect(await s("NOPE")).toEqual([V(3)]); // MPN
    expect(await s("Zed Phone 15")).toEqual(["KIT-2"]); // device make + model
    expect(await s("acme phone 11")).toEqual(["HOLDER-1", "KIT-1"]);
    expect(await s("100%_")).toEqual(["BASE-1"]); // literal, not wildcards
    expect(await s("%")).toEqual(["BASE-1"]); // its title really contains "%"
    expect(await s("%%")).toEqual([]); // no title contains "%%": wildcards would match everything
  });

  test("an exact SKU comes first; counts follow the search", async () => {
    const r = await get("/api/products?search=KIT-2");
    expect(skus(r.json)[0]).toBe("KIT-2");
    const k = await get("/api/products?search=kit");
    expect(k.json.counts).toMatchObject({ all: 2, kits: 2, parts: 0, sold: 1, not_sold: 1, gps_only: 0 });
  });

  test("corrected and hidden: staff fixes show as in use; hides say where", async () => {
    await local.db.prepare("INSERT INTO corrections (shop_id, id, sku, field, value_json, reason, created_by) VALUES ('1', 'c1', 'ARM-1', 'ballSize', '\"C\"', 'test', 'staff-1')").run();
    await local.db.prepare("INSERT INTO pins_hides (shop_id, id, kit_sku, action, reason, created_by) VALUES ('1', 'h1', 'KIT-2', 'hide', 'x', 'staff-1')").run();
    await local.db.prepare("INSERT INTO pins_hides (shop_id, id, kit_sku, action, device_make, device_model, reason, created_by) VALUES ('1', 'h2', 'KIT-1', 'hide', 'Acme', 'Phone 11', 'x', 'staff-1')").run();
    const r = await get("/api/products");
    expect(r.json.counts).toMatchObject({ corrected: 1, hidden: 2 });
    expect((await get("/api/products?filter=corrected")).json.rows).toEqual([expect.objectContaining({ sku: "ARM-1", ballSize: "C", corrected: true })]);
    const hidden = (await get("/api/products?filter=hidden")).json.rows;
    expect(hidden.map((x: any) => [x.sku, x.hidden])).toEqual([
      ["KIT-1", { everywhere: false, devices: 1 }],
      ["KIT-2", { everywhere: true, devices: 0 }],
    ]);
  });
});

describe("Pictures in the Products list (made-up links)", () => {
  test("each linked store product carries its picture: the variant's own, else the product's main picture, else none", async () => {
    const pic = async () => ((await get("/api/products?search=KIT-1")).json.rows as Array<{ sku: string; linked: Array<{ imageUrl: string | null }> }>).find((r) => r.sku === "KIT-1")!.linked[0].imageUrl;
    expect(await pic()).toBeNull();
    await local.db.prepare("UPDATE shopify_products SET image_url = 'https://cdn.example.test/main.jpg' WHERE id = 'gid://shopify/Product/1'").run();
    expect(await pic()).toBe("https://cdn.example.test/main.jpg");
    await local.db.prepare("UPDATE shopify_variants SET image_url = 'https://cdn.example.test/variant.jpg' WHERE variant_id = ?").bind(V(1)).run();
    expect(await pic()).toBe("https://cdn.example.test/variant.jpg");
    await local.db.prepare("UPDATE shopify_variants SET image_url = NULL WHERE variant_id = ?").bind(V(1)).run();
    await local.db.prepare("UPDATE shopify_products SET image_url = NULL WHERE id = 'gid://shopify/Product/1'").run();
  });
});

describe("RAM's own pictures (made-up links), for products GPS City doesn't have", () => {
  const live = async () => (await local.db.prepare("SELECT value_json AS v FROM settings WHERE key = 'live_import:shopify'").first<{ v: string }>())!.v;
  const setPic = async (sku: string, url: string | null) => local.db.prepare("UPDATE import_products SET image_url = ? WHERE import_id = ? AND sku = ?").bind(url, JSON.parse(await live()), sku).run();
  test("list: a Not sold row carries RAM's picture; a row your store sells doesn't (its GPS City picture is shown instead)", async () => {
    await setPic("KIT-2", "https://images.example.test/kit-2.jpg");
    await setPic("KIT-1", "https://images.example.test/kit-1.jpg");
    const rows = (await get("/api/products?filter=kits")).json.rows as Array<{ sku: string; linked: unknown[]; ramImageUrl: string | null }>;
    const by = (sku: string) => rows.find((r) => r.sku === sku)!;
    expect(by("KIT-2").linked).toEqual([]);
    expect(by("KIT-2").ramImageUrl).toBe("https://images.example.test/kit-2.jpg");
    expect(by("KIT-1").linked.length).toBeGreaterThan(0);
    expect(by("KIT-1").ramImageUrl).toBeNull();
    await setPic("KIT-2", null);
    expect(((await get("/api/products?filter=kits")).json.rows as Array<{ sku: string; ramImageUrl: string | null }>).find((r) => r.sku === "KIT-2")!.ramImageUrl).toBeNull();
    await setPic("KIT-1", null);
  });
  test("product page: RAM's picture only when GPS City has no product for it", async () => {
    await setPic("KIT-2", "https://images.example.test/kit-2.jpg");
    await setPic("KIT-1", "https://images.example.test/kit-1.jpg");
    expect((await get("/api/products/ram/KIT-2")).json.product.ramImageUrl).toBe("https://images.example.test/kit-2.jpg");
    expect((await get("/api/products/ram/KIT-1")).json.product.ramImageUrl).toBeNull();
    await setPic("KIT-2", null);
    expect((await get("/api/products/ram/KIT-2")).json.product.ramImageUrl).toBeNull();
    await setPic("KIT-1", null);
  });
});

describe("Product details and history", () => {
  test("the store product carries its image link (null when it has none)", async () => {
    expect((await get("/api/products/ram/KIT-1")).json.product.gpsCity[0].imageUrl).toBeNull();
    await local.db.prepare("UPDATE shopify_products SET image_url = ? WHERE id = 'gid://shopify/Product/1'").bind("https://cdn.example.test/made-up.jpg").run();
    expect((await get("/api/products/ram/KIT-1")).json.product.gpsCity[0].imageUrl).toBe("https://cdn.example.test/made-up.jpg");
    await local.db.prepare("UPDATE shopify_products SET image_url = NULL WHERE id = 'gid://shopify/Product/1'").run();
  });

  test("the linked variant's own picture comes first; the product's main picture is the fallback", async () => {
    const pic = async () => (await get("/api/products/ram/KIT-1")).json.product.gpsCity[0].imageUrl;
    await local.db.prepare("UPDATE shopify_products SET image_url = 'https://cdn.example.test/main.jpg' WHERE id = 'gid://shopify/Product/1'").run();
    expect(await pic()).toBe("https://cdn.example.test/main.jpg");
    await local.db.prepare("UPDATE shopify_variants SET image_url = 'https://cdn.example.test/variant.jpg' WHERE variant_id = ?").bind(V(1)).run();
    expect(await pic()).toBe("https://cdn.example.test/variant.jpg");
    await local.db.prepare("UPDATE shopify_variants SET image_url = NULL WHERE variant_id = ?").bind(V(1)).run();
    await local.db.prepare("UPDATE shopify_products SET image_url = NULL WHERE id = 'gid://shopify/Product/1'").run();
  });

  test("a RAM product: Part data detail + kits using it + store product + history incl. the linked product's lines", async () => {
    const kit = (await get("/api/products/ram/KIT-1")).json.product;
    expect(kit).toMatchObject({ sku: "KIT-1", isKit: true, usedInCount: 0, gpsCity: [{ variantId: V(1), numericId: "1", gpsSku: "GC-100", method: "mpn", manual: null }] });
    // R.4: Basic information shows RAM's barcode, since when the SKU is in RAM's data, and the last RAM update.
    expect(kit.barcode).toBe("bc-KIT-1");
    expect(typeof kit.firstSeenAt).toBe("number");
    expect(typeof kit.ramDataAt).toBe("number");
    expect(kit.ramDataAt).toBeGreaterThanOrEqual(kit.firstSeenAt - 60_000);
    expect(kit.parts.map((x: any) => x.sku).sort()).toEqual(["ARM-1", "BASE-1", "HOLDER-1"]);
    expect(kit.pinsHides).toEqual([expect.objectContaining({ action: "hide", device: { make: "Acme", model: "Phone 11" } })]);
    expect(kit.history.lines.map((l: any) => l.summary)).toEqual(["Now linked to KIT-1 (by MPN)", "First read from Shopify", "Added by a RAM update"]);
    expect(kit.history.next).toBeNull();
    const arm = (await get("/api/products/ram/ARM-1")).json.product;
    expect(arm.usedInCount).toBe(1);
    expect(arm.fields.find((f: any) => f.field === "ballSize")).toMatchObject({ ram: "B", inUse: "C", source: "correction" });
    expect(arm.corrections).toEqual([expect.objectContaining({ id: "c1", reason: "test", active: true })]);
  });

  test("a store-only product; a linked one isn't served as store-only", async () => {
    const g = await get(`/api/products/gps/${encodeURIComponent(V(3))}`);
    expect(g.json.product).toMatchObject({ variantId: V(3), gpsSku: "GC-300", mpn: "NOPE-1", method: null });
    expect(g.json.history.lines.map((l: any) => l.summary)).toEqual(["No RAM match found", "First read from Shopify"]);
    expect((await get(`/api/products/gps/${encodeURIComponent(V(1))}`)).status).toBe(404);
  });

  test("history comes 50 at a time, newest first, with no line twice", async () => {
    const stmt = local.db.prepare("INSERT INTO product_history (shop_id, id, at, kind, ram_sku, actor, summary) VALUES ('1', ?, ?, 'pinned', 'KIT-2', 'staff-1', ?)");
    await local.db.batch(Array.from({ length: 55 }, (_, i) => stmt.bind(`x${i}`, 1_000 + i, `line ${i}`)));
    const first = (await get("/api/products/ram/KIT-2")).json.product.history;
    expect(first.lines).toHaveLength(50);
    expect(first.lines[0].summary).toBe("Added by a RAM update"); // newest (written at import time)
    expect(first.next).toMatch(/^\d+:\d+$/);
    const second = (await get(`/api/products/history?ramSku=KIT-2&before=${first.next}`)).json;
    expect(second.lines.map((l: any) => l.summary)).toEqual(["line 5", "line 4", "line 3", "line 2", "line 1", "line 0"]);
    expect(second.next).toBeNull();
    const ids = new Set([...first.lines, ...second.lines].map((l: any) => l.id));
    expect(ids.size).toBe(56);
  });

  test("not found and bad input", async () => {
    expect((await get("/api/products/ram/NOPE-1")).status).toBe(404);
    expect((await get("/api/products/gps/garbage")).status).toBe(404);
    expect((await get("/api/products/history?ramSku=KIT-2&before=yesterday")).status).toBe(400);
    expect((await get("/api/products/history")).status).toBe(400);
  });
});
