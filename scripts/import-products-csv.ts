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
if (!file) fail("Give the path to GPS City's product CSV, e.g. npm run import:products -- ~/Downloads/products.csv --local");
if (!existsSync(file) || !statSync(file).isFile()) fail(`File not found: ${file}`);

const variants = gpsVariantsFromCsv(readFileSync(file, "utf8"));
console.log(`Read ${variants.length.toLocaleString("en-US")} products from the file. Loading into your LOCAL database…`);

const proxy = await getPlatformProxy<{ DB: D1Database }>();
try {
  const table = await proxy.env.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'shopify_variants'").first();
  if (!table) fail("Your local database is missing the latest product tables. Run: npm run db:migrate:local");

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
  await upsertVariantRows(proxy.env.DB, rows, syncedAt, { actor: "cli:local" });
  const s = await relinkAll(proxy.env.DB, "cli:local");
  if (!s.liveImportId) console.log("\n⚠ No RAM import is live locally yet, so nothing could match. Run import:file first.");
  console.log(`\nGPS City RAM products: ${s.gpsRamProducts}`);
  console.log(`Matched: ${s.matched} (MPN ${s.byMethod.mpn}, barcode ${s.byMethod.barcode}, manual ${s.byMethod.manual})`);
  console.log(`RAM SKUs carried: ${s.ramSkusCarried} · linked to two products: ${s.ramSkusLinkedTwice}`);
  console.log(`Unmatched: ${s.unmatched}`, s.unmatchedByAvailability);
  console.log("Problems:", s.problemCounts);
} finally {
  await proxy.dispose();
}
