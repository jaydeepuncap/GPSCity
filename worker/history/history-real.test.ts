// P.2 on the REAL files (local only: RAM_FEED_FILE, and GPS_PRODUCTS_FILE for
// the matching part). Client files never go in this repo, so in CI these skip.
import { existsSync, readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { openLocalDb, type LocalDb } from "../test-support/local-db";
import { runImport } from "../import/run";
import { upsertVariantRows } from "../matching/bulk";
import { gpsVariantsFromCsv } from "../matching/gps-csv";
import { relinkAll } from "../matching/relink";

const ramFile = process.env.RAM_FEED_FILE;
const gpsFile = process.env.GPS_PRODUCTS_FILE;

describe.skipIf(!ramFile || !existsSync(ramFile))("product history on the real RAM file", () => {
  let local: LocalDb;
  let feed: { metadata: unknown; products: Array<{ title: string; variants: Array<{ sku: string }> }> };
  const run = (data: unknown) =>
    runImport(local.db, new Response(JSON.stringify(data)).body as ReadableStream<Uint8Array>, { feedType: "shopify", source: "file", startedBy: "schedule" });
  const count = async (where = "1 = 1") => (await local.db.prepare(`SELECT count(*) n FROM product_history WHERE ${where}`).first<{ n: number }>())!.n;
  const withTitles = (change: (sku: string, title: string) => string) => ({
    ...feed,
    products: feed.products.map((p) => ({ ...p, title: change(p.variants[0].sku, p.title) })),
  });

  beforeAll(async () => {
    local = await openLocalDb();
    feed = JSON.parse(readFileSync(ramFile!, "utf8"));
  }, 60_000);
  afterAll(async () => {
    await local?.close();
  });

  test("first import: 5,117 'added' lines; the same file again: none", async () => {
    expect((await run(feed)).status).toBe("live");
    expect(await count()).toBe(5117);
    expect(await count("kind = 'ram_added'")).toBe(5117);
    expect((await run(feed)).status).toBe("live");
    expect(await count()).toBe(5117);
  }, 300_000);

  test("one title changed in a copy of the file: exactly one line", async () => {
    expect((await run(withTitles((sku, t) => (sku === "RAM-202U" ? `${t} (new)` : t)))).status).toBe("live");
    expect(await count()).toBe(5118);
    expect(await local.db.prepare("SELECT kind, ram_sku, summary FROM product_history WHERE kind = 'ram_changed'").all()).toMatchObject({
      results: [{ kind: "ram_changed", ram_sku: "RAM-202U", summary: "RAM changed: title" }],
    });
  }, 300_000);

  test("a very large change (every title) still goes live with one line per product", async () => {
    const t0 = Date.now();
    expect((await run(withTitles((_s, t) => `${t} (2027)`))).status).toBe("live");
    console.log(`[history] every title changed: import incl. history took ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    expect(await count("kind = 'ram_changed'")).toBe(1 + 5117);
  }, 300_000);

  test.skipIf(!gpsFile || !existsSync(gpsFile))("GPS City's products: one first-read and one match line each; matching again writes none", async () => {
    const variants = gpsVariantsFromCsv(readFileSync(gpsFile!, "utf8"));
    const rows = variants.map((v) => [`csv:${v.variantId}`, `csv:${v.productId}`, v.handle, v.title, v.vendor, v.status, v.sku, v.barcode, v.mpn, v.availability, null, null, null, null]);
    await upsertVariantRows(local.db, rows, Date.now(), { actor: "cli:local" });
    expect(await count("kind = 'shopify_added'")).toBe(rows.length);
    const s = await relinkAll(local.db, "cli:local");
    expect(await count("kind = 'link_changed'")).toBe(s.gpsRamProducts);
    expect(await count("kind = 'link_changed' AND summary = 'No RAM match found'")).toBe(s.unmatched);
    const before = await count();
    await relinkAll(local.db, "cli:local");
    expect(await count()).toBe(before);
  }, 300_000);
});
