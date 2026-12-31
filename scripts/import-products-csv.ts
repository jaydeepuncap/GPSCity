// Developer command (LOCAL ONLY): load GPS City's Matrixify product export into
// your LOCAL database instead of reading products from Shopify, then work out
// the RAM ↔ GPS City links. Lets you build and test the screens without a
// real Shopify store.
//
//   npm run import:products -- <path-to-GPS-City-products.csv> --local
//
// Load RAM's feed first (npm run import:file -- <RAM file> --local).
// Products read this way use the handle as their "ID" (prefixed csv:), so they
// never mix with real Shopify IDs. The live app reads products from Shopify.
//
// The products are saved for the store installed on your local app, so open the
// app in that store's Shopify admin once first. With several stores, name one:
// --store=<store>.myshopify.com
//
// GPS City's file is client data: keep it in Uncap-approved storage, never in this repo.

import { existsSync, readFileSync, statSync } from "node:fs";
import { getPlatformProxy } from "wrangler";
import { gpsVariantsFromCsv } from "../worker/matching/gps-csv";
import { upsertVariantRows } from "../worker/matching/bulk";
import { relinkAll } from "../worker/matching/relink";

function fail(message: string): never {
  console.error(`\n✖ ${message}\n`);
  process.exit(1);
}

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith("--"));
if (!args.includes("--local")) fail("This command only works on your local database: add --local.");
if (!file) fail("Give the path to your store's product CSV, e.g. npm run import:products -- ~/Downloads/products.csv --local");
if (!existsSync(file) || !statSync(file).isFile()) fail(`File not found: ${file}`);

const variants = gpsVariantsFromCsv(readFileSync(file, "utf8"));
console.log(`Read ${variants.length.toLocaleString("en-US")} products from the file. Loading into your LOCAL database…`);

const proxy = await getPlatformProxy<{ DB: D1Database }>();
try {
  const table = await proxy.env.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'shopify_variants'").first();
  if (!table) fail("Your local database is missing the latest product tables. Run: npm run db:migrate:local");

  const stores = (await proxy.env.DB.prepare("SELECT id, domain FROM shops ORDER BY domain").all<{ id: string; domain: string }>()).results;
  const wanted = args.find((a) => a.startsWith("--store="))?.slice("--store=".length).trim().toLowerCase();
  const matching = wanted ? stores.filter((s) => s.domain === wanted) : stores;
  if (!stores.length) fail("No store is installed on your local app yet, and products belong to a store. Open the app in your test store's Shopify admin once, then run this again.");
  if (matching.length !== 1) fail(`Say which store these products are for: --store=<address>. Installed: ${stores.map((s) => s.domain).join(", ")}`);
  const shopId = matching[0].id;

  // The IDs come from the products' addresses, so two stores can't both load the same ones.
  const others = await proxy.env.DB.prepare("SELECT count(*) AS n FROM shopify_products WHERE shop_id <> ? AND id IN (SELECT value FROM json_each(?))")
    .bind(shopId, JSON.stringify([...new Set(variants.map((v) => `csv:${v.productId}`))]))
    .first<{ n: number }>();
  if (others?.n) fail(`${others.n} of these products are already loaded for another store. A product file can be loaded for one store only; nothing was saved.`);

  const syncedAt = Date.now();
  const rows = variants.map((v) => [
    `csv:${v.variantId}`,
    `csv:${v.productId}`,
    v.handle,
    v.title,
    v.vendor,
    v.status,
    v.sku,
    v.barcode,
    v.mpn,
    v.availability,
    null, // available for sale: not in the file
    null, // price US
    null, // price CA
    null, // Shopify updatedAt
  ]);
  await upsertVariantRows(proxy.env.DB, rows, syncedAt, { shopId, actor: "cli:local" });
  const s = await relinkAll(proxy.env.DB, shopId, "cli:local");
  if (!s.liveImportId) console.log("\n⚠ No RAM import is live locally yet, so nothing could match. Run import:file first.");
  console.log(`\nRAM products in your store: ${s.gpsRamProducts}`);
  console.log(`Matched: ${s.matched} (MPN ${s.byMethod.mpn}, barcode ${s.byMethod.barcode}, manual ${s.byMethod.manual})`);
  console.log(`RAM SKUs carried: ${s.ramSkusCarried} · linked to two products: ${s.ramSkusLinkedTwice}`);
  console.log(`Unmatched: ${s.unmatched}`, s.unmatchedByAvailability);
  console.log("Problems:", s.problemCounts);
} finally {
  await proxy.dispose();
}
