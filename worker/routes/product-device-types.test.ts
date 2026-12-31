// The product page gets the device type(s) the Builder uses when a shopper picks
// only a type (e.g. "Phone"): RAM's own "device" field, or, for a kit without
// one, its holders' types (kits inside kits are opened). Local D1 with a
// MADE-UP feed; session check stubbed.
import { Hono } from "hono";
import { afterAll, beforeAll, expect, test } from "vitest";
import type { HonoEnv } from "../env";
import { runImport } from "../import/run";
import { addStore, openLocalDb, type LocalDb } from "../test-support/local-db";
import { productRoutes } from "./products";

const mf = (key: string, value: unknown) => ({ namespace: "ss_context", key, value });
const p = (sku: string, metafields: unknown[]) => ({ handle: sku, title: `Made-up ${sku}`, tags: [], variants: [{ sku, barcode: `bc-${sku}`, price: "1", metafields }] });
const kit = (sku: string, parts: string[], more: unknown[] = []) =>
  p(sku, [mf("solution_type", "Complete kits"), mf("components", Object.fromEntries(parts.map((s, i) => [s, String(i + 1)]))), ...more]);
const products = [
  kit("KIT-OWN", ["HOLD-TAB"], [mf("device", "Phone|Tablet")]),
  kit("KIT-NESTED", ["BASE-1", "SUB-KIT", "HOLD-TAB"]),
  kit("SUB-KIT", ["HOLD-PHONE"]),
  kit("KIT-NOHOLDER", ["BASE-1"]),
  kit("KIT-CORR", ["HOLD-CAM"]),
  p("HOLD-TAB", [mf("solution_type", "Holders"), mf("device", "Tablet")]),
  p("HOLD-PHONE", [mf("solution_type", "Holders"), mf("device", "Phone")]),
  p("HOLD-CAM", [mf("solution_type", "Components"), mf("part_type", "Holder"), mf("device", "Camera")]),
  // Not a holder: its type is never passed on to a kit.
  p("BASE-1", [mf("solution_type", "Components"), mf("part_type", "Base"), mf("device", "Phone")]),
  p("PART-NONE", [mf("solution_type", "Components"), mf("part_type", "Base")]),
];

let local: LocalDb;
let app: Hono<HonoEnv>;
const types = async (sku: string) => {
  const r = await app.request(`/api/products/ram/${sku}`, {}, { DB: local.db } as unknown as HonoEnv["Bindings"]);
  expect(r.status).toBe(200);
  return ((await r.json()) as any).product.deviceTypes;
};

beforeAll(async () => {
  local = await openLocalDb();
  await addStore(local.db);
  app = new Hono<HonoEnv>();
  app.use("*", (c, next) => (c.set("shopId", "1"), next())); // the store signed in
  app.route("/api/products", productRoutes);
  const feed = JSON.stringify({ metadata: { generated_at: "2026-12-18T02:00:00-08:00", total_products: products.length }, products });
  expect((await runImport(local.db, new Response(feed).body as ReadableStream<Uint8Array>, { feedType: "shopify", source: "file", startedBy: "schedule" })).status).toBe("live");
}, 60_000);
afterAll(async () => {
  await local?.close();
});

test("RAM's own device type comes first, even for a kit with a holder", async () => {
  expect(await types("KIT-OWN")).toEqual({ value: ["Phone", "Tablet"], source: "ram", from: [] });
  expect(await types("HOLD-TAB")).toEqual({ value: ["Tablet"], source: "ram", from: [] });
});

test("a kit without one takes its holders' types, opening kits inside kits", async () => {
  expect(await types("KIT-NESTED")).toEqual({ value: ["Phone", "Tablet"], source: "inherited", from: ["HOLD-PHONE", "HOLD-TAB"] });
  expect(await types("SUB-KIT")).toEqual({ value: ["Phone"], source: "inherited", from: ["HOLD-PHONE"] });
});

test("no type anywhere gives none: a part's type is only passed on by a holder", async () => {
  expect(await types("KIT-NOHOLDER")).toEqual({ value: [], source: "none", from: [] });
  expect(await types("PART-NONE")).toEqual({ value: [], source: "none", from: [] });
});

test("a staff correction to a part's types is used, as in the Builder", async () => {
  expect(await types("KIT-CORR")).toEqual({ value: ["Camera"], source: "inherited", from: ["HOLD-CAM"] });
  // Staff say HOLD-CAM is a Base, not a Holder: it no longer passes its type on.
  await local.db
    .prepare("INSERT INTO corrections (shop_id, id, sku, field, value_json, reason, created_by, created_at) VALUES ('1', 'c-1', 'HOLD-CAM', 'partTypes', '[\"Base\"]', 'made-up', 'test', 1)")
    .run();
  expect(await types("KIT-CORR")).toEqual({ value: [], source: "none", from: [] });
});
