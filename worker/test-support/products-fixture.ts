// Test helper (R.1): a local D1 with a small MADE-UP RAM feed and MADE-UP GPS
// City products, and the /api/products routes mounted with a stubbed staff
// user ("staff-42"). No real RAM, GPS City or customer data.
//
// RAM products: KIT-1 (kit, linked to V1 by MPN), KIT-2 (kit, not sold),
// HOLDER-1, ARM-1 (linked to V2, special order), BASE-1 (linked to V4 by
// barcode, discontinued), PLATE-1 (its V5 is deleted), EVIL-1 (a title that
// looks like a spreadsheet formula), BULK-000…059 (parts).
// GPS City: V3 and V7 have no RAM match (GPS City only), V6 is another brand,
// V8 is a RAM-vendor product with no RAM match yet.

import { Hono } from "hono";
import type { HonoEnv } from "../env";
import { runImport } from "../import/run";
import { upsertVariantRows } from "../matching/bulk";
import { relinkAll } from "../matching/relink";
import { productRoutes } from "../routes/products";
import { addStore, openLocalDb, type LocalDb } from "./local-db";

const mf = (key: string, value: unknown) => ({ namespace: key.startsWith("@") ? "variant_attrs" : "ss_context", key: key.replace("@", ""), value });
const p = (sku: string, title: string, metafields: unknown[]) => ({ handle: sku, title, tags: [], variants: [{ sku, barcode: `bc-${sku}`, price: "1", metafields }] });
export const FIXTURE_PRODUCTS = [
  p("KIT-1", "Phone suction kit", [mf("solution_type", "Complete kits"), mf("device_make_model", "Phone>Acme>Phone 11"), mf("vehicle", "Car & Truck>Windshield"), mf("mount_function", "Suction Cup"), mf("@components", { "HOLDER-1": "1", "ARM-1": "2", "BASE-1": "3" })]),
  p("KIT-2", "Zed kit", [mf("solution_type", "Complete kits"), mf("device_make_model", "Phone>Zed>Phone 15")]),
  p("HOLDER-1", "Phone holder", [mf("solution_type", "Holders"), mf("device_make_model", "Phone>Acme>Phone 11"), mf("@ball_and_arm", { ball_size: "B" })]),
  p("ARM-1", "Socket arm", [mf("solution_type", "Components"), mf("part_type", "Socket Arm"), mf("@ball_and_arm", { ball_size: "B" })]),
  p("BASE-1", "Suction base", [mf("solution_type", "Components"), mf("part_type", "Base"), mf("@ball_and_arm", { ball_size: "B" }), mf("hole_pattern", "AMPS 4-Hole")]),
  p("PLATE-1", "Round plate", [mf("solution_type", "Components"), mf("part_type", "Ball|Adapter Plate|Base"), mf("hole_pattern", "AMPS 4-Hole"), mf("mount_function", "Drill-Down")]),
  p("EVIL-1", '=1+2 "quoted" plate', [mf("solution_type", "Components"), mf("part_type", "Base")]),
  ...Array.from({ length: 60 }, (_, i) => p(`BULK-${String(i).padStart(3, "0")}`, `Bulk part ${i}`, [mf("solution_type", "Components"), mf("part_type", "Base")])),
];

export const V = (n: number) => `gid://shopify/ProductVariant/${n}`;
// variant, product, handle, title, vendor, status, GPS SKU, barcode, MPN, availability, afs, priceUs, priceCa, updatedAt
const row = (n: number, title: string, sku: string, barcode: string | null, mpn: string | null, availability: string | null, vendor = "RAM Mount") =>
  [V(n), `gid://shopify/Product/${n}`, `h-${n}`, title, vendor, "ACTIVE", sku, barcode, mpn, availability, 1, null, null, null];

export interface ProductsFixture {
  local: LocalDb;
  get(path: string): Promise<{ status: number; json: any; text: string; headers: Headers }>;
  post(path: string, body: unknown): Promise<{ status: number; json: any }>;
}

export async function openProductsFixture(): Promise<ProductsFixture> {
  const local = await openLocalDb();
  await addStore(local.db);
  const app = new Hono<HonoEnv>();
  app.use("*", async (c, next) => {
    c.set("staffUserId", "staff-42");
    c.set("shopId", "1");
    await next();
  });
  app.route("/api/products", productRoutes);
  const env = { DB: local.db } as unknown as HonoEnv["Bindings"];

  const feed = JSON.stringify({ metadata: { generated_at: "2026-12-18T02:00:00-08:00", total_products: FIXTURE_PRODUCTS.length }, products: FIXTURE_PRODUCTS });
  const imported = await runImport(local.db, new Response(feed).body as ReadableStream<Uint8Array>, { feedType: "shopify", source: "file", startedBy: "schedule" });
  if (imported.status !== "live") throw new Error(`fixture import: ${imported.status}`);
  await upsertVariantRows(
    local.db,
    [
      row(1, "RAM suction kit", "GC-100", null, "KIT-1", null),
      row(2, "RAM socket arm", "GC-200", null, "ARM-1", "special_order"),
      row(3, "Old swing arm", "GC-300", null, "NOPE-1", null),
      row(4, "RAM base", "GC-400", "bc-BASE-1", null, "discontinued"),
      row(5, "RAM plate", "GC-500", null, "PLATE-1", null),
      row(6, "Other brand stand", "GC-600", null, "OTHER-6", null, "Other Brand"),
      row(7, "RAM spare kit", "GC-700", null, "SPARE-7", null),
      row(8, "RAM new kit", "GC-800", null, "SPARE-8", null),
    ],
    Date.now(),
    { shopId: "1", actor: "schedule" },
  );
  await local.db.prepare("UPDATE shopify_variants SET deleted = 1 WHERE variant_id = ?").bind(V(5)).run();
  await relinkAll(local.db, "1", "system");

  return {
    local,
    async get(path) {
      const r = await app.request(path, {}, env);
      const text = await r.text();
      let json: any = null;
      try {
        json = JSON.parse(text);
      } catch {
        /* CSV */
      }
      return { status: r.status, json, text, headers: r.headers };
    },
    async post(path, body) {
      const r = await app.request(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }, env);
      const text = await r.text();
      let json: any = null;
      try {
        json = JSON.parse(text);
      } catch {
        json = { raw: text };
      }
      return { status: r.status, json };
    },
  };
}
