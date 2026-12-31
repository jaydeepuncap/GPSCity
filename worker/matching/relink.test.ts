import { existsSync, readFileSync, createReadStream } from "node:fs";
import { Readable } from "node:stream";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { addStore, openLocalDb, type LocalDb } from "../test-support/local-db";
import { runImport } from "../import/run";
import { upsertVariantRows } from "./bulk";
import { gpsVariantsFromCsv } from "./gps-csv";
import { realExpected } from "../test-support/real-expected";
import { MATCHING_SUMMARY_KEY, relinkAll } from "./relink";

// Local D1 with MADE-UP data; the last block uses the real files (local only).

function ramFeed(products: Array<[string, string]>): string {
  return JSON.stringify({
    metadata: { generated_at: "2026-12-16T02:00:00-08:00", total_products: products.length },
    products: products.map(([sku, barcode]) => ({ handle: sku, title: sku, tags: [], variants: [{ sku, barcode, price: "1", metafields: [] }] })),
  });
}
const stream = (text: string) => new Response(text).body as ReadableStream<Uint8Array>;
const row = (n: number, mpn: string | null, barcode: string | null, vendor = "RAM Mount") => [
  `gid://shopify/ProductVariant/${n}`,
  `gid://shopify/Product/${n}`,
  `handle-${n}`,
  `Product ${n}`,
  vendor,
  "ACTIVE",
  `GPSSKU${n}`,
  barcode,
  mpn,
  null,
  1,
  null,
  null,
  null,
];
const links = async (db: D1Database) =>
  (await db.prepare("SELECT variant_id, ram_sku, method, problems FROM product_links ORDER BY variant_id").all()).results;

describe("relinkAll (local D1, made-up data)", () => {
  let local: LocalDb;
  beforeAll(async () => {
    local = await openLocalDb();
    await addStore(local.db);
  }, 60_000);
  afterAll(async () => {
    await local?.close();
  });

  test("an import going live links store products automatically", async () => {
    await upsertVariantRows(local.db, [row(1, "RAM-A-1U", "111"), row(2, "RAM-B-1", "222"), row(3, "OLD-1", null), row(4, "RAM-A-1U", "999"), row(5, "RAM-A-1U", "111", "Garmin")], Date.now(), { shopId: "1", actor: "system" });
    const r = await runImport(local.db, stream(ramFeed([["RAM-A-1U", "111"], ["RAM-B-1U", "222"], ["RAM-C-1U", "333"]])), { feedType: "shopify", source: "file", startedBy: "test" });
    expect(r.status).toBe("live");
    expect(r.matching?.get("1")).toMatchObject({ gpsRamProducts: 4, matched: 3, ramSkusCarried: 2, ramSkusLinkedTwice: 1, ramSkusNotCarried: 1 });
    expect(await links(local.db)).toEqual([
      { variant_id: "gid://shopify/ProductVariant/1", ram_sku: "RAM-A-1U", method: "mpn", problems: "duplicate_mpn|ram_sku_linked_twice" },
      { variant_id: "gid://shopify/ProductVariant/2", ram_sku: "RAM-B-1U", method: "barcode", problems: "" },
      { variant_id: "gid://shopify/ProductVariant/3", ram_sku: null, method: null, problems: "no_barcode|no_match" },
      { variant_id: "gid://shopify/ProductVariant/4", ram_sku: "RAM-A-1U", method: "mpn", problems: "duplicate_mpn|ram_sku_linked_twice" },
    ]);
  });

  test("a staff manual link wins and the summary is saved for the Overview screen", async () => {
    await local.db.prepare("INSERT INTO manual_links (shop_id, variant_id, ram_sku, reason, created_by) VALUES ('1', ?, ?, ?, ?)").bind("gid://shopify/ProductVariant/4", "RAM-C-1U", "test", "staff-1").run();
    const s = await relinkAll(local.db, "1");
    expect(s).toMatchObject({ matched: 3, byMethod: { manual: 1, mpn: 1, barcode: 1 }, ramSkusCarried: 3, ramSkusLinkedTwice: 0 });
    const stored = await local.db.prepare("SELECT value_json FROM settings WHERE key = ?").bind(MATCHING_SUMMARY_KEY).first<{ value_json: string }>();
    expect(JSON.parse(stored!.value_json)).toMatchObject({ matched: 3, ramSkusCarried: 3 });
  });

  test("a deleted Shopify product is no longer linked; relinking replaces old results", async () => {
    await local.db.prepare("UPDATE shopify_variants SET deleted = 1 WHERE variant_id = 'gid://shopify/ProductVariant/3'").run();
    const s = await relinkAll(local.db, "1");
    expect(s.gpsRamProducts).toBe(3);
    expect((await links(local.db)).map((l) => l.variant_id)).not.toContain("gid://shopify/ProductVariant/3");
  });
});

// ---- Real files (local only) ----
const gpsFile = process.env.GPS_PRODUCTS_FILE;
const ramFile = process.env.RAM_FEED_FILE;
describe.skipIf(!gpsFile || !existsSync(gpsFile) || !ramFile || !existsSync(ramFile))("real files through the database (GPS_PRODUCTS_FILE + RAM_FEED_FILE)", () => {
  let local: LocalDb;
  beforeAll(async () => {
    local = await openLocalDb();
    await addStore(local.db);
  }, 60_000);
  afterAll(async () => {
    await local?.close();
  });

  test(
    "acceptance count of RAM SKUs carried, from the database (answers in the private file)",
    async () => {
      const variants = gpsVariantsFromCsv(readFileSync(gpsFile!, "utf8"));
      await upsertVariantRows(
        local.db,
        variants.map((v) => [`csv:${v.variantId}`, `csv:${v.productId}`, v.handle, v.title, v.vendor, v.status, v.sku, v.barcode, v.mpn, v.availability, null, null, null, null]),
        Date.now(),
        { shopId: "1", actor: "system" },
      );
      const body = Readable.toWeb(createReadStream(ramFile!)) as ReadableStream<Uint8Array>;
      const r = await runImport(local.db, body, { feedType: "shopify", source: "file", startedBy: "test" });
      expect(r.status).toBe("live");
      console.log("[real relink]", JSON.stringify(r.matching?.get("1")));
      const m = (k: string) => realExpected(`matching.${k}`);
      expect(r.matching?.get("1")).toMatchObject({ gpsRamProducts: m("gpsRamProducts"), matched: m("matched"), ramSkusCarried: m("ramSkusCarried"), ramSkusLinkedTwice: m("ramSkusLinkedTwice"), unmatched: m("unmatched") });
      const n = await local.db.prepare("SELECT count(DISTINCT ram_sku) n FROM product_links WHERE ram_sku IS NOT NULL").first<{ n: number }>();
      expect(n?.n).toBe(m("ramSkusCarried"));
    },
    600_000,
  );
});
