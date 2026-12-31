import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { Candidate, Reason } from "../../engine/types";
import { addStore, openLocalDb, type LocalDb } from "../test-support/local-db";
import { shopperReasons, toShopperKit } from "./shopper-view";
import { storeProducts, type StoreProduct } from "./store-products";

// Made-up data.

describe("Your store's product for a RAM part", () => {
  let local: LocalDb;
  const add = async (n: number, sku: string, { status = "ACTIVE", availability = null as string | null, image = null as string | null, variantImage = null as string | null, deleted = 0 } = {}) => {
    await local.db.batch([
      local.db.prepare("INSERT OR IGNORE INTO ram_products (sku) VALUES (?)").bind(sku),
      local.db.prepare("INSERT INTO shopify_products (shop_id, id, handle, title, status, availability, image_url) VALUES ('1', ?, ?, ?, ?, ?, ?)").bind(`p${n}`, `handle-${n}`, ` Name ${n} `, status, availability, image),
      local.db.prepare("INSERT INTO shopify_variants (shop_id, variant_id, product_id, image_url, deleted) VALUES ('1', ?, ?, ?, ?)").bind(`v${n}`, `p${n}`, variantImage, deleted),
      local.db.prepare("INSERT INTO product_links (shop_id, variant_id, ram_sku) VALUES ('1', ?, ?)").bind(`v${n}`, sku),
    ]);
  };
  beforeAll(async () => {
    local = await openLocalDb();
    await addStore(local.db);
    await add(1, "PLAIN", { image: "https://cdn.example.test/p.jpg" });
    await add(2, "OWN-PICTURE", { image: "https://cdn.example.test/p.jpg", variantImage: "https://cdn.example.test/v.jpg" });
    await add(3, "DRAFT", { status: "DRAFT" });
    await add(4, "DELETED", { deleted: 1 });
    await add(5, "TWICE");
    await add(6, "TWICE");
    await add(7, "SPECIAL", { availability: "special_order" });
    await add(8, "GONE", { availability: "discontinued" });
  }, 60_000);
  afterAll(async () => local?.close());

  test("name, address, picture and variant; the variant's own picture first", async () => {
    const found = await storeProducts(local.db, "1", ["PLAIN", "OWN-PICTURE", "PLAIN"]);
    expect(found.get("PLAIN")).toEqual({ title: "Name 1", handle: "handle-1", image: "https://cdn.example.test/p.jpg", variantId: "v1", labels: [] });
    expect(found.get("OWN-PICTURE")!.image).toBe("https://cdn.example.test/v.jpg");
  });
  test("nothing for a part that isn't on sale, is unknown, or is linked twice", async () => {
    expect([...(await storeProducts(local.db, "1", ["DRAFT", "DELETED", "TWICE", "UNKNOWN"])).keys()]).toEqual([]);
  });
  test("special order gets its label; a discontinued part can't be bought on its own", async () => {
    const found = await storeProducts(local.db, "1", ["SPECIAL", "GONE"]);
    expect(found.get("SPECIAL")).toMatchObject({ variantId: "v7", labels: ["Special order"] });
    expect(found.get("GONE")).toMatchObject({ variantId: null, handle: "handle-8" });
  });
  test("a product in several lengths: its name doesn't say which one, so none is given", async () => {
    await add(9, "SHORT");
    await local.db.prepare("INSERT INTO shopify_variants (shop_id, variant_id, product_id) VALUES ('1', 'v9-long', 'p9')").run();
    expect((await storeProducts(local.db, "1", ["SHORT"])).get("SHORT")).toMatchObject({ title: null, handle: "handle-9", variantId: "v9" });
    await local.db.prepare("UPDATE shopify_variants SET deleted = 1 WHERE variant_id = 'v9-long'").run();
    expect((await storeProducts(local.db, "1", ["SHORT"])).get("SHORT")!.title).toBe("Name 9");
  });
  test("works for more parts than one query can ask for", async () => {
    const many = Array.from({ length: 200 }, (_, i) => `NONE-${i}`);
    expect((await storeProducts(local.db, "1", [...many, "PLAIN"])).size).toBe(1);
    expect((await storeProducts(local.db, "1", [])).size).toBe(0);
  });
});

describe("why this fits, in words for shoppers", () => {
  const reasons: Reason[] = [
    { rule: "sold_as_kit", text: "Your store sells this RAM kit as one product." },
    { rule: "device", text: "Lists the Acme Phone 11 (taken from its holder), marked best fit by RAM." },
    { rule: "location", text: "Mounts on Car & Truck › Dashboard (staff correction)." },
    { rule: "drilling", text: "Drilling is OK (mounting: Drill-Down)." },
    { rule: "alternative", text: "Also available with a long arm: X." },
    { rule: "standard_arm", text: "Shown with the standard (medium) arm instead of Y." },
  ];
  test("only what makes it fit, and always whether it needs drilling", () => {
    const fits = ["Lists the Acme Phone 11, marked best fit by RAM.", "Mounts on Car & Truck › Dashboard."];
    expect(shopperReasons(reasons, true)).toEqual([...fits, "No drilling needed."]);
    expect(shopperReasons(reasons, false)).toEqual([...fits, "Drilling may be needed."]);
    expect(shopperReasons(reasons, undefined)).toEqual(fits);
    expect(shopperReasons([{ rule: "device", text: "No device chosen." }], undefined)).toEqual([]);
  });
});

describe("a kit as the shopper sees it", () => {
  const product = (n: string, more: Partial<StoreProduct> = {}): [string, StoreProduct] => [n, { title: `Store ${n}`, handle: `h-${n}`, image: null, variantId: `v-${n}`, labels: [], ...more }];
  const store = new Map([product("KIT"), product("H"), product("SMALL", { labels: ["Special order"] }), product("A", { title: null })]);
  const parts: Candidate["parts"] = [
    { sku: "A", title: "RAM arm, short", roles: ["arm"] },
    { sku: "B", title: "RAM base", roles: ["base"] },
    { sku: "H", title: "RAM holder", roles: ["holder"] },
  ];
  const kit = (more: Partial<Candidate>): Candidate => ({
    sku: "KIT", title: "RAM kit", source: "sold_as_kit", parts, lines: [{ sku: "KIT", variantId: "v-KIT" }], labels: [], reasons: [],
    facts: { inStock: true, ramBestFit: false, price: null, isPoleKit: false, armLength: null }, ...more,
  });
  test("sold as one product: its own page, and what is in it, each with its own name", () => {
    const k = toShopperKit(kit({}), 0, store);
    expect(k).toMatchObject({ label: "Best Option", title: "Store KIT", handle: "h-KIT" });
    expect(k.parts.map((p) => [p.section, p.sku, p.title, p.handle, p.variantId])).toEqual([
      ["holder", "H", "Store H", "h-H", "v-H"],
      ["base", "B", "RAM base", null, null],
      ["arm", "A", "RAM arm, short", "h-A", "v-A"],
    ]);
  });
  test("parts can only be left out when the kit can be sold as its parts", () => {
    const all = new Map([...store, product("B")]);
    expect(toShopperKit(kit({}), 0, store).separate).toBe(false); // B isn't sold on its own.
    expect(toShopperKit(kit({}), 0, all).separate).toBe(true);
    const special = new Map([...all, product("B", { labels: ["Special order"] })]);
    expect(toShopperKit(kit({}), 0, special).separate).toBe(true);
    expect(toShopperKit(kit({}), 0, special, undefined, true).separate).toBe(false); // Staff hide special orders.
    const noHolder = kit({ parts: parts.slice(0, 2) });
    expect(toShopperKit(noHolder, 0, all, { noDrilling: true, devices: [], deviceTypes: ["Phone"] }).separate).toBe(false);
    expect(toShopperKit(kit({ source: "sold_as_parts", lines: [{ sku: "H", variantId: "v-H" }] }), 0, store).separate).toBe(true);
  });
  test("sold as parts, with a small kit inside: the parts are what goes in the cart", () => {
    const lines = [{ sku: "H", variantId: "v-H" }, { sku: "SMALL", variantId: "v-SMALL" }];
    const k = toShopperKit(kit({ source: "sold_as_parts", lines, assemblies: [{ sku: "SMALL", title: "RAM small kit", parts: parts.slice(0, 2) }] }), 1, store);
    expect(k).toMatchObject({ title: "RAM kit", handle: null });
    expect(k.parts.map((p) => [p.section, p.sku, p.title, p.labels.join()])).toEqual([["holder", "H", "Store H", ""], ["base", "SMALL", "Store SMALL", "Special order"]]);
  });
});
