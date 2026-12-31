// R.1: one Update with one reason, all or nothing, and linking a GPS City
// product picked in Shopify's Resource Picker. Local D1 with MADE-UP data
// (products-fixture); staff user stubbed as staff-42.
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { openProductsFixture, V, type ProductsFixture } from "../test-support/products-fixture";

let f: ProductsFixture;
const update = (sku: string, body: unknown) => f.post(`/api/products/ram/${encodeURIComponent(sku)}/update`, body);
const one = async <T>(sql: string, ...binds: unknown[]) => (await f.local.db.prepare(sql).bind(...binds).first<T>())!;
const all = async <T>(sql: string, ...binds: unknown[]) => (await f.local.db.prepare(sql).bind(...binds).all<T>()).results;
const historyOf = (updateId: string) =>
  all<{ kind: string; ram_sku: string | null; variant_id: string | null; actor: string; summary: string; details_json: string }>(
    "SELECT kind, ram_sku, variant_id, actor, summary, details_json FROM product_history WHERE json_extract(details_json, '$.updateId') = ? ORDER BY rowid",
    updateId,
  );
const linkOf = (variant: string) => one<{ ram_sku: string | null; method: string | null; problems: string }>("SELECT ram_sku, method, problems FROM product_links WHERE variant_id = ?", variant);

beforeAll(async () => {
  f = await openProductsFixture();
}, 60_000);
afterAll(async () => {
  await f?.local.close();
});

describe("bad input changes nothing", () => {
  test("refused with a plain message", async () => {
    const cases: Array<[string, unknown, number, RegExp]> = [
      ["ARM-1", { fields: { ballSize: "C" } }, 400, /reason/],
      ["ARM-1", { reason: "  ", fields: { ballSize: "C" } }, 400, /reason/],
      ["ARM-1", { reason: "x", fields: { price: 1 } }, 400, /fields can only be/],
      ["ARM-1", { reason: "x", fields: { drilling: "maybe" } }, 400, /isn't valid/],
      ["ARM-1", { reason: "x", showInBuilder: "no" }, 400, /true or false/],
      ["ARM-1", { reason: "x", link: { variantId: "123" } }, 400, /link must be/],
      ["ARM-1", { reason: "x", link: { variantId: V(7), remove: true } }, 400, /link must be/],
      ["ARM-1", "not json", 400, /JSON/],
      ["NOPE-1", { reason: "x", showInBuilder: false }, 404, /isn't in RAM's live data/],
      ["ARM-1", { reason: "x" }, 400, /Nothing changed/],
      ["ARM-1", { reason: "x", fields: { ballSize: "b" } }, 400, /Nothing changed/], // B is already in use
      ["ARM-1", { reason: "x", fields: { ballSize: null }, showInBuilder: true }, 400, /Nothing changed/], // no edit, not hidden
    ];
    for (const [sku, body, status, message] of cases) {
      const r = await update(sku, body);
      expect([sku, body, r.status]).toEqual([sku, body, status]);
      expect(r.json.message).toMatch(message);
    }
    expect((await one<{ n: number }>("SELECT count(*) AS n FROM corrections")).n).toBe(0);
    expect((await one<{ n: number }>("SELECT count(*) AS n FROM pins_hides")).n).toBe(0);
    expect((await one<{ n: number }>("SELECT count(*) AS n FROM manual_links")).n).toBe(0);
  });
});

describe("'before' is the value the product page shows (R.3)", () => {
  test("sending the page's value back unchanged saves nothing; a real change is logged from that value", async () => {
    const detail = await f.get("/api/products/ram/KIT-1");
    expect(detail.json.product.fields.find((x: any) => x.field === "holePatterns")).toMatchObject({ ram: [], inUse: [], source: "ram" });
    const same = await update("KIT-1", { reason: "x", fields: { holePatterns: [] } });
    expect([same.status, same.json.message]).toEqual([400, expect.stringMatching(/Nothing changed/)]);
    expect((await one<{ n: number }>("SELECT count(*) AS n FROM corrections WHERE sku = 'KIT-1'")).n).toBe(0);

    const r = await update("KIT-1", { reason: "Box says VESA", fields: { holePatterns: ["VESA 75x75"] } });
    expect(r.status).toBe(200);
    expect((await historyOf(r.json.updateId)).map((l) => l.summary)).toEqual(["Staff changed the hole pattern: none → VESA 75x75"]);
    // Back to RAM's value, so the other tests see KIT-1 as before.
    expect((await update("KIT-1", { reason: "undo", fields: { holePatterns: null } })).status).toBe(200);
    expect((await one<{ n: number }>("SELECT count(*) AS n FROM corrections WHERE sku = 'KIT-1' AND undone_at IS NULL")).n).toBe(0);
  });
});

describe("one Update, one reason", () => {
  test("several changes at once: one history line each, all with the reason and the same update id", async () => {
    const r = await update("ARM-1", { reason: "Checked the box photo", fields: { ballSize: "c", holePatterns: ["AMPS 4-Hole", " AMPS 4-Hole "] }, showInBuilder: false });
    expect(r.status).toBe(200);
    expect(r.json.changes).toEqual(["ballSize: changed", "holePatterns: changed", "hidden"]);
    expect(r.json.product.fields.find((x: any) => x.field === "ballSize")).toMatchObject({ ram: "B", inUse: "C", source: "correction" });
    const lines = await historyOf(r.json.updateId);
    expect(lines.map((l) => [l.kind, l.summary, l.actor])).toEqual([
      ["correction_added", "Staff changed the ball size: B → C", "staff-42"],
      ["correction_added", "Staff changed the hole pattern: none → AMPS 4-Hole", "staff-42"],
      ["hidden", "Staff hid this part, and every kit that uses it", "staff-42"],
    ]);
    expect(lines.every((l) => JSON.parse(l.details_json).reason === "Checked the box photo")).toBe(true);
    expect(await all("SELECT field, value_json, reason FROM corrections WHERE sku = 'ARM-1' AND undone_at IS NULL ORDER BY field")).toEqual([
      { field: "ballSize", value_json: '"C"', reason: "Checked the box photo" },
      { field: "holePatterns", value_json: '["AMPS 4-Hole"]', reason: "Checked the box photo" },
    ]);
    expect(await all("SELECT kit_sku, action, device_make, reason FROM pins_hides")).toEqual([{ kit_sku: "ARM-1", action: "hide", device_make: null, reason: "Checked the box photo" }]);
    const audit = await one<{ actor: string; details_json: string }>("SELECT actor, details_json FROM audit_log WHERE action = 'products.update' ORDER BY at DESC LIMIT 1");
    expect(audit.actor).toBe("staff-42");
  });

  test("back to RAM's value and show again; a hide for one device is left alone", async () => {
    await f.local.db.prepare("INSERT INTO pins_hides (shop_id, id, kit_sku, action, device_make, device_model, reason, created_by) VALUES ('1', 'd1', 'ARM-1', 'hide', 'Acme', 'Phone 11', 'x', 'staff-1')").run();
    const r = await update("ARM-1", { reason: "RAM was right", fields: { ballSize: null }, showInBuilder: true });
    expect(r.status).toBe(200);
    expect(r.json.changes).toEqual(["ballSize: back to RAM's value", "shown"]);
    expect((await historyOf(r.json.updateId)).map((l) => l.summary)).toEqual(["Staff undid the edit to the ball size", "Staff unhid this part"]);
    expect(await all("SELECT field FROM corrections WHERE sku = 'ARM-1' AND undone_at IS NULL")).toEqual([{ field: "holePatterns" }]);
    expect(await all("SELECT id FROM pins_hides")).toEqual([{ id: "d1" }]);
    await f.local.db.prepare("DELETE FROM pins_hides WHERE id = 'd1'").run();
  });

  test("all or nothing: if one step fails, nothing is saved", async () => {
    await f.local.db.prepare("CREATE TRIGGER no_hides BEFORE INSERT ON pins_hides BEGIN SELECT RAISE(ABORT, 'test: hides refused'); END").run();
    const before = await one<{ n: number }>("SELECT count(*) AS n FROM product_history");
    const r = await update("KIT-2", { reason: "should not stick", fields: { ballSize: "D" }, showInBuilder: false });
    expect(r.status).toBe(500);
    expect(await all("SELECT id FROM corrections WHERE sku = 'KIT-2'")).toEqual([]);
    expect((await one<{ n: number }>("SELECT count(*) AS n FROM product_history")).n).toBe(before.n);
    await f.local.db.prepare("DROP TRIGGER no_hides").run();
  });
});

describe("Store product from Shopify's picker", () => {
  test("link a RAM product that your store doesn't sell yet", async () => {
    expect(await linkOf(V(7))).toMatchObject({ ram_sku: null });
    const r = await update("KIT-2", { reason: "Same kit, sold under our own name", link: { variantId: V(7) } });
    expect(r.status).toBe(200);
    expect(r.json.changes).toEqual(["linked"]);
    expect(await linkOf(V(7))).toMatchObject({ ram_sku: "KIT-2", method: "manual" });
    expect(r.json.product.gpsCity).toEqual([expect.objectContaining({ variantId: V(7) })]);
    expect((await historyOf(r.json.updateId)).map((l) => [l.kind, l.ram_sku, l.variant_id, l.summary])).toEqual([
      ["manual_link", "KIT-2", V(7), "Staff linked this product to KIT-2"],
    ]);
    const list = await f.get("/api/products?type=gps_only");
    expect(list.json.rows.map((x: any) => x.variantId)).not.toContain(V(7));
  });

  test("replace a link: the old store product becomes 'no RAM match', so the SKU stays linked once", async () => {
    expect(await linkOf(V(1))).toMatchObject({ ram_sku: "KIT-1", method: "mpn" });
    const r = await update("KIT-1", { reason: "New listing", link: { variantId: V(8) } });
    expect(r.status).toBe(200);
    expect(r.json.changes).toEqual(["linked", "unlinked"]);
    expect(await linkOf(V(8))).toMatchObject({ ram_sku: "KIT-1", method: "manual" });
    expect(await linkOf(V(1))).toMatchObject({ ram_sku: null });
    const kit1 = await all<{ variant_id: string; problems: string }>("SELECT variant_id, problems FROM product_links WHERE ram_sku = 'KIT-1'");
    // Linked once, with no "linked twice" problem (V8's "no_barcode" is information only: it has no barcode).
    expect(kit1.map((x) => x.variant_id)).toEqual([V(8)]);
    expect(kit1[0].problems.split("|")).not.toContain("ram_sku_linked_twice");
    expect((await historyOf(r.json.updateId)).map((l) => [l.variant_id, l.summary])).toEqual([
      [V(8), "Staff linked this product to KIT-1"],
      [V(1), "Staff removed this product's link to KIT-1: no RAM match now"],
    ]);
    const gpsOnly = (await f.get("/api/products?type=gps_only")).json.rows.map((x: any) => x.variantId);
    expect(gpsOnly).toContain(V(1));
  });

  test("picking the product that is already linked changes nothing", async () => {
    const r = await update("KIT-1", { reason: "x", link: { variantId: V(8) } });
    expect(r.status).toBe(400);
    expect(r.json.message).toMatch(/Nothing changed/);
  });

  test("refused: another brand, an unknown product, a deleted product", async () => {
    const other = await update("KIT-2", { reason: "x", link: { variantId: V(6) } });
    expect(other.status).toBe(400);
    expect(other.json.message).toBe("That product's vendor is “Other Brand”. Only products from a RAM vendor (RAM Mount) can be linked.");
    const unknown = await update("KIT-2", { reason: "x", link: { variantId: V(999) } });
    expect(unknown.json.message).toMatch(/doesn't know that store product/);
    const deleted = await update("KIT-2", { reason: "x", link: { variantId: V(5) } });
    expect(deleted.json.message).toMatch(/doesn't know that store product/);
    expect(await linkOf(V(7))).toMatchObject({ ram_sku: "KIT-2" }); // unchanged
  });

  test("the vendor list comes from Settings", async () => {
    await f.local.db.prepare("INSERT INTO settings (shop_id, key, value_json, updated_by, updated_at) VALUES ('1', 'ram_vendors', '[\"RAM Mount\",\"Other Brand\"]', 'staff-1', 0)").run();
    const r = await update("PLATE-1", { reason: "Stand listed under the other brand", link: { variantId: V(6) } });
    expect(r.status).toBe(200);
    await f.local.db.prepare("DELETE FROM settings WHERE key = 'ram_vendors'").run();
  });

  test("remove the link: the store product becomes 'no RAM match'", async () => {
    const r = await update("KIT-2", { reason: "Wrong product", link: { remove: true } });
    expect(r.status).toBe(200);
    expect(r.json.changes).toEqual(["unlinked"]);
    expect(await linkOf(V(7))).toMatchObject({ ram_sku: null, method: "manual" });
    expect(r.json.product.gpsCity).toEqual([]);
    const again = await update("KIT-2", { reason: "x", link: { remove: true } });
    expect(again.json.message).toMatch(/Nothing changed/);
  });
});
