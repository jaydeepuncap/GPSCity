import { createReadStream, existsSync } from "node:fs";
import { Readable } from "node:stream";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { openLocalDb, type LocalDb } from "../test-support/local-db";
import { normaliseProduct, type CleanProduct, type RawMetafield, type RawRamProduct } from "./normalise";
import { readFeed } from "./read-feed";
import { LIVE_IMPORT_KEY, startImport, type WriteSummary } from "./write";
import { realFeedCounts } from "../test-support/real-expected";

// MADE-UP products, written to a real local D1 (Cloudflare's engine on this
// computer). The last test uses RAM's real file only if RAM_FEED_FILE is set.

const ctx = (key: string, value: unknown): RawMetafield => ({ namespace: "ss_context", key, value });
const attr = (key: string, value: unknown): RawMetafield => ({ namespace: "variant_attrs", key, value });

function raw(sku: string, barcode: string, metafields: RawMetafield[], title = `Test ${sku}`): RawRamProduct {
  return { handle: sku, title, tags: [], variants: [{ sku, barcode, price: "10.00", metafields }] };
}
function clean(r: RawRamProduct): CleanProduct {
  const n = normaliseProduct(r);
  if (!n.ok) throw new Error(n.error);
  return n.product;
}

const kit = (title = "Test Kit") =>
  raw(
    "KIT-1U",
    "000000000001",
    [
      ctx("solution_type", "Complete kits"),
      ctx("mount_function", "Suction Cup"),
      ctx("vehicle", "Car & Truck>Windshield"),
      ctx("device_make_model", "Phone>Acme>Phone 11|Phone>Acme>Phone 12"),
      ctx("make_model_year", "Ford>F-150>2021|Ford>F-150>2022"),
      attr("components", { "HOLDER-1U": "1", "ARM-1U": "2", "BASE-1U": "3" }),
    ],
    title,
  );
const holder = () => raw("HOLDER-1U", "000000000002", [ctx("solution_type", "Holders"), ctx("device_make_model", "Phone>Acme>Phone 11")]);
const arm = () => raw("ARM-1U", "000000000003", [ctx("solution_type", "Components"), ctx("part_type", "Socket Arm")]);
const base = () => raw("BASE-1U", "000000000004", [ctx("solution_type", "Components"), ctx("part_type", "Base")]);

let local: LocalDb;
beforeAll(async () => {
  local = await openLocalDb();
}, 60_000);
afterAll(async () => {
  await local?.close();
});

async function runImport(products: RawRamProduct[], importId: string): Promise<WriteSummary> {
  const w = await startImport(local.db, { feedType: "shopify", source: "file", startedBy: "test", importId });
  for (const p of products) await w.add(clean(p));
  return w.finish();
}
async function makeLive(importId: string) {
  await local.db
    .prepare("INSERT INTO settings (key, value_json) VALUES (?, ?) ON CONFLICT(shop_id, key) DO UPDATE SET value_json = excluded.value_json")
    .bind(LIVE_IMPORT_KEY("shopify"), JSON.stringify(importId))
    .run();
}
const count = async (sql: string, ...binds: unknown[]) =>
  (await local.db.prepare(sql).bind(...binds).first<{ n: number }>())!.n;

describe("import writer (local D1)", () => {
  test("first import saves every product, its parts, devices, vehicle ranges and locations", async () => {
    const s = await runImport([kit(), holder(), arm(), base()], "imp-1");
    expect(s).toMatchObject({ productsTotal: 4, newVersions: 4, added: 4, changed: 0, removed: 0, problems: [] });
    expect(s.counts).toMatchObject({ products: 4, kits: 1, kitsWithParts: 1, partReferences: 3, brokenPartReferences: 0, devices: 2, vehicleProducts: 1 });
    expect(await count("SELECT count(*) n FROM import_products WHERE import_id = 'imp-1'")).toBe(4);
    expect(await count("SELECT count(*) n FROM ram_version_parts")).toBe(3);
    expect(await count("SELECT count(*) n FROM ram_version_devices")).toBe(3); // kit: 2, holder: 1
    expect(await count("SELECT count(*) n FROM ram_version_vehicles WHERE year_from = 2021 AND year_to = 2022")).toBe(1);
    expect(await count("SELECT count(*) n FROM ram_version_locations WHERE area = 'Car & Truck' AND spot = 'Windshield'")).toBe(1);
    const row = await local.db.prepare("SELECT status, products_total FROM feed_imports WHERE id = 'imp-1'").first();
    expect(row).toEqual({ status: "validating", products_total: 4 });
    await makeLive("imp-1");
  });

  test("next import with ONE changed product writes ONE new version; removed product is counted", async () => {
    const before = await count("SELECT count(*) n FROM ram_product_versions");
    const s = await runImport([kit("Test Kit (renamed)"), holder(), arm()], "imp-2"); // base removed
    expect(s).toMatchObject({ productsTotal: 3, newVersions: 1, added: 0, changed: 1, removed: 1 });
    expect(s.counts.brokenPartReferences).toBe(1); // the kit still lists BASE-1U, which is gone
    expect(await count("SELECT count(*) n FROM ram_product_versions")).toBe(before + 1);
    // Unchanged products point at the SAME stored version as the live import.
    expect(await count("SELECT count(*) n FROM import_products a JOIN import_products b ON a.sku = b.sku AND a.hash = b.hash WHERE a.import_id = 'imp-1' AND b.import_id = 'imp-2'")).toBe(2);
  });

  test("a duplicate SKU is flagged and kept once; a shared barcode is flagged", async () => {
    const dupe = raw("ARM-1U", "000000000099", []);
    const sameBarcode = raw("OTHER-1U", "000000000002", []);
    const s = await runImport([kit(), holder(), arm(), dupe, sameBarcode], "imp-3");
    expect(s.productsTotal).toBe(4);
    expect([s.duplicateSkus, s.duplicateBarcodes]).toEqual([1, 1]);
    expect(s.problems).toEqual(["SKU ARM-1U appears more than once; only the first was kept.", "Barcode 000000000002 is used by both HOLDER-1U and OTHER-1U."]);
  });

  test("a product with hundreds of devices is split into statements of at most 100 values", async () => {
    const many = Array.from({ length: 450 }, (_, i) => `Phone>Acme>Model ${i}`).join("|");
    const s = await runImport([raw("BIG-1U", "000000000050", [ctx("device_make_model", many)])], "imp-4");
    expect(s.newVersions).toBe(1);
    expect(await count("SELECT count(*) n FROM ram_version_devices d JOIN import_products i ON i.hash = d.hash WHERE i.import_id = 'imp-4'")).toBe(450);
  });
});

// ---- Real RAM file (local only) ----
const realFile = process.env.RAM_FEED_FILE;
describe.skipIf(!realFile || !existsSync(realFile))("RAM's real feed file into local D1 (RAM_FEED_FILE)", () => {
  test(
    "full first import, then an unchanged re-import writes no new versions",
    async () => {
      async function importReal(id: string) {
        const w = await startImport(local.db, { feedType: "discontinued", source: "file", startedBy: "test", importId: id });
        const body = Readable.toWeb(createReadStream(realFile!, { highWaterMark: 64 * 1024 })) as ReadableStream<Uint8Array>;
        const started = Date.now();
        const read = await readFeed(body, async (r) => {
          const n = normaliseProduct(r);
          if (n.ok) await w.add(n.product);
        });
        const s = await w.finish(read.problems);
        return { s, seconds: (Date.now() - started) / 1000 };
      }
      const first = await importReal("real-1");
      console.log(`[real feed → local D1] first import: ${first.s.newVersions} new versions in ${first.seconds.toFixed(1)} s`);
      expect(first.s.problems).toEqual([]);
      expect(first.s.counts).toMatchObject(realFeedCounts());
      console.log(`[real feed → local D1] broken part references: ${first.s.counts.brokenPartReferences}`);
      const rows = await local.db
        .prepare(
          `SELECT (SELECT count(*) FROM ram_version_devices d JOIN import_products i ON i.hash = d.hash WHERE i.import_id = 'real-1') dev,
                  (SELECT count(*) FROM ram_version_vehicles v JOIN import_products i ON i.hash = v.hash WHERE i.import_id = 'real-1') veh`,
        )
        .first<{ dev: number; veh: number }>();
      console.log(`[real feed → local D1] device rows ${rows?.dev}, vehicle range rows ${rows?.veh}`);

      await local.db.prepare("INSERT OR REPLACE INTO settings (key, value_json) VALUES (?, ?)").bind(LIVE_IMPORT_KEY("discontinued"), '"real-1"').run();
      const second = await importReal("real-2");
      console.log(`[real feed → local D1] unchanged re-import: ${second.s.newVersions} new versions in ${second.seconds.toFixed(1)} s`);
      expect(second.s).toMatchObject({ newVersions: 0, added: 0, changed: 0, removed: 0 });
    },
    600_000,
  );
});
