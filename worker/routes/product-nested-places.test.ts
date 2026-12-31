// A kit with no places of its own takes them from its parts, at EVERY level
// (kits inside kits), as the Builder does. The product page and the Products
// list must show the same places, and use staff corrections on those parts.
// Local D1 with a MADE-UP feed; session check stubbed.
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
  // KIT-OUTER → SUB-KIT → BASE-1 (the only part with places)
  kit("KIT-OUTER", ["SUB-KIT", "HOLD-1"]),
  kit("SUB-KIT", ["BASE-1", "ARM-1"]),
  kit("KIT-OWN", ["SUB-KIT"], [mf("vehicle", "Car & Truck>Dashboard")]),
  p("BASE-1", [mf("solution_type", "Components"), mf("part_type", "Base"), mf("vehicle", "Boat>Flat Surface|Kayak>Flat Surface")]),
  p("ARM-1", [mf("solution_type", "Components"), mf("part_type", "Socket Arm")]),
  p("HOLD-1", [mf("solution_type", "Holders")]),
];

let local: LocalDb;
let app: Hono<HonoEnv>;
const get = async (path: string) => {
  const r = await app.request(path, {}, { DB: local.db } as unknown as HonoEnv["Bindings"]);
  expect(r.status).toBe(200);
  return (await r.json()) as any;
};
const names = (ls: Array<{ area: string; spot: string | null }>) => ls.map((l) => (l.spot ? `${l.area} > ${l.spot}` : l.area)).sort();
const pagePlaces = async (sku: string) => {
  const f = (await get(`/api/products/ram/${sku}`)).product.fields.find((x: any) => x.field === "locations");
  return { places: names(f.inUse), source: f.source };
};
const listPlaces = async (sku: string) => names((await get(`/api/products?search=${sku}`)).rows.find((r: any) => r.sku === sku).locations);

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

test("a kit takes places from a part inside a kit inside it (product page)", async () => {
  expect(await pagePlaces("KIT-OUTER")).toEqual({ places: ["Boat > Flat Surface", "Kayak > Flat Surface"], source: "inherited" });
  expect(await pagePlaces("SUB-KIT")).toEqual({ places: ["Boat > Flat Surface", "Kayak > Flat Surface"], source: "inherited" });
});

test("the Products list shows the same places", async () => {
  expect(await listPlaces("KIT-OUTER")).toEqual(["Boat > Flat Surface", "Kayak > Flat Surface"]);
});

test("a kit with its own places keeps them", async () => {
  expect(await pagePlaces("KIT-OWN")).toEqual({ places: ["Car & Truck > Dashboard"], source: "ram" });
  expect(await listPlaces("KIT-OWN")).toEqual(["Car & Truck > Dashboard"]);
});

test("a staff correction on the part deep inside shows through on both screens", async () => {
  await local.db
    .prepare("INSERT INTO corrections (shop_id, id, sku, field, value_json, reason, created_by, created_at) VALUES ('1', 'c-1', 'BASE-1', 'locations', ?, 'made-up', 'test', 1)")
    .bind(JSON.stringify([{ area: "Boat", spot: "Console" }]))
    .run();
  expect(await pagePlaces("KIT-OUTER")).toEqual({ places: ["Boat > Console"], source: "inherited" });
  expect(await listPlaces("KIT-OUTER")).toEqual(["Boat > Console"]);
});
