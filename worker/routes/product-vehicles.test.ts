// The product page gets RAM's vehicle list (read-only). Local D1 with a MADE-UP
// feed; session check stubbed. Years come as ranges; a "best fit" vehicle is its
// own row; motorcycles are kept apart; a product with no vehicles gets [].
import { Hono } from "hono";
import { afterAll, beforeAll, expect, test } from "vitest";
import type { HonoEnv } from "../env";
import { runImport } from "../import/run";
import { addStore, openLocalDb, type LocalDb } from "../test-support/local-db";
import { productRoutes } from "./products";

const mf = (key: string, value: unknown) => ({ namespace: "ss_context", key, value });
const p = (sku: string, metafields: unknown[]) => ({ handle: sku, title: `Made-up ${sku}`, tags: [], variants: [{ sku, barcode: `bc-${sku}`, price: "1", metafields }] });
const products = [
  p("KIT-V", [
    mf("solution_type", "Complete kits"),
    // 2019, 2020 and 2022: two ranges (2021 is missing)
    mf("make_model_year", "Acme>Truck A>2019|Acme>Truck A>2020|Acme>Truck A>2022|Beta>Van>2018"),
    mf("year_make_model", "2019>Acme>Truck A|2020>Acme>Truck A|2022>Acme>Truck A|2018>Beta>Van"),
    mf("make_model_year_best", "Acme>Truck A>2020"),
    mf("make_model_motorcycle", "2021>Zoom>Bike 1"),
  ]),
  p("PART-NONE", [mf("solution_type", "Components"), mf("part_type", "Base")]),
];

let local: LocalDb;
let app: Hono<HonoEnv>;
const get = async (path: string) => {
  const r = await app.request(path, {}, { DB: local.db } as unknown as HonoEnv["Bindings"]);
  return { status: r.status, json: (await r.json()) as any };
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

test("a product's page data has RAM's vehicles: ranges, best fit, cars before motorcycles", async () => {
  const r = await get("/api/products/ram/KIT-V");
  expect(r.status).toBe(200);
  expect(r.json.product.vehicles).toEqual([
    { make: "Acme", model: "Truck A", yearFrom: 2019, yearTo: 2020, kind: "car_truck", best: false },
    { make: "Acme", model: "Truck A", yearFrom: 2020, yearTo: 2020, kind: "car_truck", best: true },
    { make: "Acme", model: "Truck A", yearFrom: 2022, yearTo: 2022, kind: "car_truck", best: false },
    { make: "Beta", model: "Van", yearFrom: 2018, yearTo: 2018, kind: "car_truck", best: false },
    { make: "Zoom", model: "Bike 1", yearFrom: 2021, yearTo: 2021, kind: "motorcycle", best: false },
  ]);
});

test("a product with no vehicles gets an empty list", async () => {
  const r = await get("/api/products/ram/PART-NONE");
  expect(r.status).toBe(200);
  expect(r.json.product.vehicles).toEqual([]);
});

test("the Products list counts one per vehicle model, not RAM's rows", async () => {
  // KIT-V has 5 rows (Truck A twice for a gap in years, once more as best fit) but 3 vehicles.
  const r = await get("/api/products?search=KIT-V");
  expect(r.status).toBe(200);
  expect(r.json.rows.find((x: any) => x.sku === "KIT-V")).toMatchObject({ vehicleCount: 3 });
  expect((await get("/api/products?search=PART-NONE")).json.rows.find((x: any) => x.sku === "PART-NONE")).toMatchObject({ vehicleCount: 0 });
});
