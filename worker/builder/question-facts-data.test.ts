import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { addStore, openLocalDb, type LocalDb } from "../test-support/local-db";
import { runImport } from "../import/run";
import { normaliseProduct, type CleanProduct } from "../import/normalise";
import { upsertVariantRows } from "../matching/bulk";
import { relinkAll } from "../matching/relink";
import { buildCatalog } from "../../engine/catalog";
import { buildFactsList } from "../../engine/questions/facts";
import { DEFAULT_SETTINGS, type SaleInfo } from "../../engine/types";
import { clearEngineCache } from "./engine-data";
import { FACTS_CHECK_MS, clearFactsCache, getFactsData } from "./question-facts-data";

// Local D1. MADE-UP feed only (real-data size and speed are measured separately, not in CI).

const mf = (key: string, value: unknown) => ({ namespace: key.startsWith("@") ? "variant_attrs" : "ss_context", key: key.replace("@", ""), value });
const p = (sku: string, barcode: string, metafields: unknown[], title = sku, tags: string[] = []) => ({ handle: sku, title, tags, variants: [{ sku, barcode, price: "1", metafields }] });
function feed(extraTitle = "") {
  const products = [
    p("KIT-A", "100", [mf("solution_type", "Complete kits"), mf("device_make_model", "Phone>Acme>Phone 11"), mf("vehicle", "Car & Truck>Windshield"), mf("mount_function", "Suction Cup"), mf("@components", { "HOLDER-1": "1", "ARM-1": "2", "BASE-1": "3" })], `Kit A${extraTitle}`),
    p("KIT-NOLIST", "101", [mf("solution_type", "Complete kits"), mf("vehicle", "Car & Truck>Windshield"), mf("mount_function", "Suction Cup"), mf("@components", { "HOLDER-1": "1", "ARM-1": "2", "BASE-1": "3" })]),
    p("KIT-TRUCK", "103", [mf("solution_type", "Complete kits"), mf("device", "Laptop"), mf("make_model_year", "Ford>F-150>2021|Ford>F-150>2022"), mf("mount_function", "Bolt Head Adapter"), mf("@components", { "BASE-1": "1" })]),
    p("HOLDER-1", "200", [mf("solution_type", "Holders"), mf("device_make_model", "Phone>Acme>Phone 11"), mf("@ball_and_arm", { ball_size: "B" })], "HOLDER-1", ["Phone", "Supports Device With Case"]),
    p("ARM-1", "201", [mf("solution_type", "Components"), mf("part_type", "Socket Arm"), mf("@ball_and_arm", { ball_size: "B", socket_arm_length: "Medium" })]),
    p("BASE-1", "202", [mf("solution_type", "Components"), mf("part_type", "Base"), mf("@ball_and_arm", { ball_size: "B" })]),
  ];
  return JSON.stringify({ metadata: { generated_at: "2026-12-18T02:00:00-08:00", total_products: products.length }, products });
}
const row = (n: number, mpn: string) => [
  `gid://shopify/ProductVariant/${n}`, `gid://shopify/Product/${n}`, `h-${n}`, `GPS ${mpn}`, "RAM Mount", "ACTIVE", `G${n}`, null, mpn, null, 1, "30.00", "40.00", null,
];
const T0 = 1_800_000_000_000;
const skus = (d: Awaited<ReturnType<typeof getFactsData>>) => d.facts.US.kits.map((k) => k.sku);

describe("the kit facts list from the database (made-up data)", () => {
  let local: LocalDb;
  beforeAll(async () => {
    local = await openLocalDb();
    await addStore(local.db);
    await upsertVariantRows(local.db, [row(1, "KIT-A"), row(2, "HOLDER-1"), row(3, "ARM-1"), row(4, "BASE-1"), row(5, "KIT-TRUCK")], Date.now(), { shopId: "1", actor: "system" });
    const r = await runImport(local.db, new Response(feed()).body as ReadableStream<Uint8Array>, { feedType: "shopify", source: "file", startedBy: "test" });
    expect(r.status).toBe("live");
  }, 60_000);
  afterAll(async () => {
    await local?.close();
  });
  beforeEach(() => {
    clearFactsCache();
    clearEngineCache();
  });

  test("is the same as the facts list built directly from the full data", async () => {
    const viaDb = await getFactsData(local.db, "1", T0);
    const products: CleanProduct[] = JSON.parse(feed()).products.map((x: never) => (normaliseProduct(x) as { product: CleanProduct }).product);
    const sale = (n: number): SaleInfo => ({ variantIds: [`gid://shopify/ProductVariant/${n}`], availability: null, availableForSale: true, price: { US: 30, CA: 40 } });
    const sales = new Map<string, SaleInfo>([["KIT-A", sale(1)], ["HOLDER-1", sale(2)], ["ARM-1", sale(3)], ["BASE-1", sale(4)], ["KIT-TRUCK", sale(5)]]);
    const direct = buildFactsList(buildCatalog(products), sales, DEFAULT_SETTINGS, [], "US");
    expect(viaDb.facts.US).toEqual(direct);
    // KIT-NOLIST borrows its holder's device list (decision D1), and KIT-TRUCK keeps its vehicles.
    expect(viaDb.facts.US.kits.find((k) => k.sku === "KIT-NOLIST")).toMatchObject({ devicesFrom: "inherited", devices: [{ make: "Acme", model: "Phone 11" }] });
    expect(viaDb.facts.US.kits.find((k) => k.sku === "KIT-TRUCK")!.vehicles).toMatchObject([{ make: "Ford", model: "F-150", yearFrom: 2021, yearTo: 2022 }]);
    // RAM's "Supports Device With Case" label reaches the kits through their holder.
    expect(viaDb.facts.US.kits.map((k) => [k.sku, k.supportsCase])).toEqual([["KIT-A", true], ["KIT-NOLIST", true], ["KIT-TRUCK", false]]);
    expect(viaDb.facts.CA.market).toBe("CA");
  });

  test("is kept in memory, and not rebuilt when nothing changed", async () => {
    const first = await getFactsData(local.db, "1", T0);
    expect(await getFactsData(local.db, "1", T0 + FACTS_CHECK_MS - 1)).toBe(first);
    const later = await getFactsData(local.db, "1", T0 + FACTS_CHECK_MS);
    expect(later.builtAt).toBe(T0);
    expect(later.fingerprint).toBe(first.fingerprint);
  });

  test("is rebuilt within 30 seconds of a staff hide, and again when it's removed", async () => {
    expect(skus(await getFactsData(local.db, "1", T0))).toContain("KIT-A");
    await local.db.prepare("INSERT INTO pins_hides (shop_id, id, kit_sku, action, created_by) VALUES ('1', 'h1', 'KIT-A', 'hide', 'staff-1')").run();
    expect(skus(await getFactsData(local.db, "1", T0 + 1))).toContain("KIT-A"); // still the copy in memory
    expect(skus(await getFactsData(local.db, "1", T0 + FACTS_CHECK_MS))).not.toContain("KIT-A");
    await local.db.prepare("DELETE FROM pins_hides").run();
    expect(skus(await getFactsData(local.db, "1", T0 + 2 * FACTS_CHECK_MS))).toContain("KIT-A");
  });

  test("follows staff corrections and what your store sells", async () => {
    await getFactsData(local.db, "1", T0);
    await local.db.prepare("INSERT INTO corrections (shop_id, id, sku, field, value_json, created_by) VALUES ('1', 'c1', 'KIT-A', 'drilling', '\"required\"', 'staff-1')").run();
    expect((await getFactsData(local.db, "1", T0 + FACTS_CHECK_MS)).facts.US.kits.find((k) => k.sku === "KIT-A")!.noDrilling).toBe(false);
    await local.db.prepare("UPDATE corrections SET undone_at = 1, undone_by = 'staff-1' WHERE id = 'c1'").run();

    await local.db.prepare("UPDATE shopify_variants SET deleted = 1 WHERE variant_id = 'gid://shopify/ProductVariant/5'").run();
    await relinkAll(local.db, "1");
    const d = await getFactsData(local.db, "1", T0 + 2 * FACTS_CHECK_MS);
    expect(d.facts.US.kits.find((k) => k.sku === "KIT-A")!.noDrilling).toBe(true);
    // KIT-TRUCK is no longer sold as a kit, but its only part is: it's now sold as parts.
    expect(d.facts.US.kits.find((k) => k.sku === "KIT-TRUCK")!.source).toBe("sold_as_parts");
    await local.db.prepare("UPDATE shopify_variants SET deleted = 0").run();
    await relinkAll(local.db, "1");
  });

  test("follows a new RAM import", async () => {
    await getFactsData(local.db, "1", T0);
    await runImport(local.db, new Response(feed(" v2")).body as ReadableStream<Uint8Array>, { feedType: "shopify", source: "file", startedBy: "test" });
    const d = await getFactsData(local.db, "1", T0 + FACTS_CHECK_MS);
    expect(d.facts.US.kits.find((k) => k.sku === "KIT-A")!.title).toBe("Kit A v2");
  });
});

describe("before any RAM import", () => {
  test("gives empty lists with a plain note", async () => {
    const local = await openLocalDb();
    await addStore(local.db);
    try {
      clearFactsCache();
      const d = await getFactsData(local.db, "1", T0);
      expect(d.liveImportId).toBeNull();
      expect(d.facts.US).toEqual({ market: "US", kits: [], components: [], deviceHides: [], notes: ["RAM's product data hasn't been imported yet."] });
    } finally {
      await local.close();
    }
  }, 60_000);
});
