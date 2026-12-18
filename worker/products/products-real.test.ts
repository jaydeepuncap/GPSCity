// P.3 on the REAL files (local only: RAM_FEED_FILE + GPS_PRODUCTS_FILE).
// Client files never go in this repo, so in CI these skip. Timings are printed
// (local machine; Cloudflare's own timings will differ somewhat).
import { createReadStream, existsSync, readFileSync } from "node:fs";
import { Readable } from "node:stream";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { openLocalDb, type LocalDb } from "../test-support/local-db";
import { runImport } from "../import/run";
import { upsertVariantRows } from "../matching/bulk";
import { gpsVariantsFromCsv } from "../matching/gps-csv";
import { relinkAll } from "../matching/relink";
import { listProducts } from "./list";
import { ramProductDetail } from "./detail";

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
    const r = await runImport(local.db, Readable.toWeb(createReadStream(ramFile!)) as ReadableStream<Uint8Array>, { feedType: "shopify", source: "file", startedBy: "test" });
    expect(r.status).toBe("live");
    const v = gpsVariantsFromCsv(readFileSync(gpsFile!, "utf8"));
    await upsertVariantRows(
      local.db,
      v.map((x) => [`csv:${x.variantId}`, `csv:${x.productId}`, x.handle, x.title, x.vendor, x.status, x.sku, x.barcode, x.mpn, x.availability, null, null, null, null]),
      Date.now(),
      { actor: "test" },
    );
    await relinkAll(local.db, "test");
  }, 300_000);
  afterAll(async () => {
    await local?.close();
  });

  test("counts: 5,117 RAM products + 571 GPS City-only; kits, parts, sold + not sold add up", async () => {
    await timed("first page, cold", () => listProducts(local.db, {}));
    const r = await timed("first page + all counts", () => listProducts(local.db, {}));
    console.log("[products] counts:", JSON.stringify(r.counts));
    console.log("[products] page 1, first 5:", JSON.stringify(r.rows.slice(0, 5).map((x) => [x.sku, x.typeLabel, x.availability, x.linked[0]?.method ?? null])));
    expect(r.counts.all).toBe(5688);
    expect(r.counts.kits).toBe(1893);
    expect(r.counts.parts).toBe(3224);
    expect(r.counts.gps_only).toBe(571);
    expect(r.counts.sold + r.counts.not_sold).toBe(5117);
    expect(r.totals).toEqual({ ramProducts: 5117, gpsOnly: 571 });
    expect(r.rows).toHaveLength(50);
    const last = await timed("last page", () => listProducts(local.db, { page: Math.ceil(5688 / 50) }));
    expect(last.rows.length).toBe(5688 - 50 * (Math.ceil(5688 / 50) - 1));
    expect(last.rows.every((x) => x.kind === "gps")).toBe(true);
  }, 120_000);

  test("searching an exact SKU puts it first", async () => {
    const r = await timed('search "RAM-202U"', () => listProducts(local.db, { search: "RAM-202U" }));
    expect(r.rows[0].sku).toBe("RAM-202U");
  }, 120_000);

  test('searching "iPhone 15" returns only products that list it (device, title or GPS City product)', async () => {
    const r = await timed('search "iPhone 15"', () => listProducts(local.db, { search: "iPhone 15" }));
    console.log("[products] iPhone 15 counts:", JSON.stringify(r.counts));
    console.log("[products] iPhone 15 first 5:", JSON.stringify(r.rows.slice(0, 5).map((x) => [x.sku, x.title, x.deviceCount])));
    expect(r.counts.all).toBeGreaterThan(0);
    const live = await local.db.prepare("SELECT value_json FROM settings WHERE key = 'live_import:shopify'").first<{ value_json: string }>();
    for (const row of r.rows) {
      const why = await local.db
        .prepare(
          `SELECT
             EXISTS (SELECT 1 FROM import_products i JOIN ram_version_devices d ON d.hash = i.hash WHERE i.import_id = ?1 AND i.sku = ?2 AND (d.make || ' ' || d.model) LIKE '%iPhone 15%') AS device,
             EXISTS (SELECT 1 FROM import_products i JOIN ram_product_versions v ON v.hash = i.hash WHERE i.import_id = ?1 AND i.sku = ?2 AND v.title LIKE '%iPhone 15%') AS title`,
        )
        .bind(JSON.parse(live!.value_json), row.sku)
        .first<{ device: number; title: number }>();
      const gps = row.linked.some((l) => `${l.title} ${l.gpsSku} ${l.mpn} ${l.barcode}`.toLowerCase().includes("iphone 15"));
      expect(why!.device === 1 || why!.title === 1 || gps, `${row.sku} shouldn't be in the results`).toBe(true);
    }
    await timed('search "iPhone 15", kits only, page 2', () => listProducts(local.db, { search: "iPhone 15", filter: "kits", page: 2 }));
  }, 120_000);

  test("details for a part and a big kit", async () => {
    const plate = await timed("details RAM-202U", () => ramProductDetail(local.db, "RAM-202U"));
    console.log("[products] RAM-202U:", JSON.stringify({ usedInCount: plate!.usedInCount, gpsCity: plate!.gpsCity.map((g) => [g.title, g.method]), history: plate!.history.lines.map((l) => l.summary) }));
    expect(plate!.usedInCount).toBeGreaterThan(0);
    const kit = await timed("details RAM-B-166-UN10U", () => ramProductDetail(local.db, "RAM-B-166-UN10U"));
    expect(kit!.parts).toHaveLength(3);
  }, 120_000);
});
