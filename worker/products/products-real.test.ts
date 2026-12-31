// P.3 on the REAL files (local only: RAM_FEED_FILE + GPS_PRODUCTS_FILE).
// Client files never go in this repo, so in CI these skip. Timings are printed
// (local machine; Cloudflare's own timings will differ somewhat).
import { createReadStream, existsSync, readFileSync } from "node:fs";
import { Readable } from "node:stream";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { addStore, openLocalDb, type LocalDb } from "../test-support/local-db";
import { runImport } from "../import/run";
import { upsertVariantRows } from "../matching/bulk";
import { gpsVariantsFromCsv } from "../matching/gps-csv";
import { relinkAll } from "../matching/relink";
import { listProducts } from "./list";
import { ramProductDetail } from "./detail";
import { realExpected } from "../test-support/real-expected";

const ramFile = process.env.RAM_FEED_FILE;
const gpsFile = process.env.GPS_PRODUCTS_FILE;

describe.skipIf(!ramFile || !existsSync(ramFile) || !gpsFile || !existsSync(gpsFile))("Products data on the real files", () => {
  let local: LocalDb;
  const timed = async <T>(label: string, f: () => Promise<T>): Promise<T> => {
    const t0 = performance.now();
    const r = await f();
    console.log(`[products] ${label}: ${Math.round(performance.now() - t0)} ms`);
    return r;
  };

  beforeAll(async () => {
    local = await openLocalDb();
    await addStore(local.db);
    const r = await runImport(local.db, Readable.toWeb(createReadStream(ramFile!)) as ReadableStream<Uint8Array>, { feedType: "shopify", source: "file", startedBy: "test" });
    expect(r.status).toBe("live");
    const v = gpsVariantsFromCsv(readFileSync(gpsFile!, "utf8"));
    await upsertVariantRows(
      local.db,
      v.map((x) => [`csv:${x.variantId}`, `csv:${x.productId}`, x.handle, x.title, x.vendor, x.status, x.sku, x.barcode, x.mpn, x.availability, null, null, null, null]),
      Date.now(),
      { shopId: "1", actor: "test" },
    );
    await relinkAll(local.db, "1", "test");
  }, 300_000);
  afterAll(async () => {
    await local?.close();
  });

  test("counts: RAM products + store-only; kits, parts, sold + not sold add up (answers in the private file)", async () => {
    const all = realExpected("products.all");
    const ramProducts = realExpected("feed.products");
    const gpsOnly = realExpected("products.gpsOnly");
    await timed("first page, cold", () => listProducts(local.db, "1", {}));
    const r = await timed("first page + all counts", () => listProducts(local.db, "1", {}));
    console.log("[products] counts:", JSON.stringify(r.counts));
    console.log("[products] page 1, first 5:", JSON.stringify(r.rows.slice(0, 5).map((x) => [x.sku, x.typeLabel, x.availability, x.linked[0]?.method ?? null])));
    expect(r.counts.all).toBe(all);
    expect(r.counts.kits).toBe(realExpected("feed.kits"));
    expect(r.counts.parts).toBe(realExpected("products.parts"));
    expect(r.counts.gps_only).toBe(gpsOnly);
    expect(r.counts.sold + r.counts.not_sold).toBe(ramProducts);
    expect(r.totals).toEqual({ ramProducts, gpsOnly });
    expect(r.rows).toHaveLength(10);
    const last = await timed("last page", () => listProducts(local.db, "1", { page: Math.ceil(all / 10) }));
    expect(last.rows.length).toBe(all - 10 * (Math.ceil(all / 10) - 1));
    expect(last.rows.every((x) => x.kind === "gps")).toBe(true);
  }, 120_000);

  test("searching an exact SKU puts it first", async () => {
    const sku = realExpected<string>("examples.partUsedInKits");
    const r = await timed("search an exact SKU", () => listProducts(local.db, "1", { search: sku }));
    expect(r.rows[0].sku).toBe(sku);
  }, 120_000);

  test("searching a device returns only products that list it (device, title or store product)", async () => {
    const device = realExpected<string>("examples.deviceSearch");
    const r = await timed("search a device", () => listProducts(local.db, "1", { search: device }));
    console.log("[products] device search counts:", JSON.stringify(r.counts));
    console.log("[products] device search first 5:", JSON.stringify(r.rows.slice(0, 5).map((x) => [x.sku, x.title, x.deviceCount])));
    expect(r.counts.all).toBeGreaterThan(0);
    const live = await local.db.prepare("SELECT value_json FROM settings WHERE key = 'live_import:shopify'").first<{ value_json: string }>();
    for (const row of r.rows) {
      const why = await local.db
        .prepare(
          `SELECT
             EXISTS (SELECT 1 FROM import_products i JOIN ram_version_devices d ON d.hash = i.hash WHERE i.import_id = ?1 AND i.sku = ?2 AND (d.make || ' ' || d.model) LIKE ?3) AS device,
             EXISTS (SELECT 1 FROM import_products i JOIN ram_product_versions v ON v.hash = i.hash WHERE i.import_id = ?1 AND i.sku = ?2 AND v.title LIKE ?3) AS title`,
        )
        .bind(JSON.parse(live!.value_json), row.sku, `%${device}%`)
        .first<{ device: number; title: number }>();
      const gps = row.linked.some((l) => `${l.title} ${l.gpsSku} ${l.mpn} ${l.barcode}`.toLowerCase().includes(device.toLowerCase()));
      expect(why!.device === 1 || why!.title === 1 || gps, `${row.sku} shouldn't be in the results`).toBe(true);
    }
    await timed("search a device, kits only, page 2", () => listProducts(local.db, "1", { search: device, filter: "kits", page: 2 }));
  }, 120_000);

  test("details for a part and a big kit", async () => {
    const plateSku = realExpected<string>("examples.partUsedInKits");
    const plate = await timed("details of a part", () => ramProductDetail(local.db, "1", plateSku));
    console.log(`[products] ${plateSku}:`, JSON.stringify({ usedInCount: plate!.usedInCount, gpsCity: plate!.gpsCity.map((g) => [g.title, g.method]), history: plate!.history.lines.map((l) => l.summary) }));
    expect(plate!.usedInCount).toBeGreaterThan(0);
    const big = realExpected<{ sku: string; partCount: number }>("examples.kitWithParts");
    const kit = await timed("details of a kit", () => ramProductDetail(local.db, "1", big.sku));
    expect(kit!.parts).toHaveLength(big.partCount);
  }, 120_000);
});
