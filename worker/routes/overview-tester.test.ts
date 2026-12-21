import { createReadStream, existsSync } from "node:fs";
import { Readable } from "node:stream";
import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { HonoEnv } from "../env";
import { openLocalDb, type LocalDb } from "../test-support/local-db";
import { runImport } from "../import/run";
import { upsertVariantRows } from "../matching/bulk";
import { clearEngineCache, runBuilder } from "../builder/engine-data";
import { importRoutes } from "./imports";
import { overviewRoutes } from "./overview";
import { parseAnswers, testerRoutes } from "./tester";

// Local D1 + R2 with MADE-UP data; the last block counts choices from RAM's real
// file (local only). The session check is stubbed as in the other route tests.

const mf = (key: string, value: unknown) => ({ namespace: key.startsWith("@") ? "variant_attrs" : "ss_context", key: key.replace("@", ""), value });
const p = (sku: string, barcode: string, metafields: unknown[]) => ({ handle: sku, title: sku, tags: [], variants: [{ sku, barcode, price: "1", metafields }] });
function feed(n = 1) {
  const products = [
    p("KIT-A", "100", [mf("solution_type", "Complete kits"), mf("device", "Phone"), mf("device_make_model", "Phone>Acme>Phone 11|Phone>Acme>Phone 12"), mf("vehicle", "Car & Truck>Windshield"), mf("mount_function", "Suction Cup"), mf("make_model_year", "Ford>F-150>2021|Ford>F-150>2022")]),
    p("HOLDER-1", "200", [mf("solution_type", "Holders"), mf("device", "Phone"), mf("device_make_model", "Phone>Acme>Phone 11")]),
    ...Array.from({ length: n - 1 }, (_, i) => p(`EXTRA-${i}`, `9${i}`, [])),
  ];
  return JSON.stringify({ metadata: { generated_at: "2026-12-18T02:00:00-08:00", total_products: products.length }, products });
}

function appFor(local: LocalDb) {
  const app = new Hono<HonoEnv>();
  app.use("*", async (c, next) => {
    c.set("staffUserId", "staff-42");
    await next();
  });
  app.route("/api/overview", overviewRoutes);
  app.route("/api/tester", testerRoutes);
  app.route("/api/imports", importRoutes);
  const env = { DB: local.db, RAM_FEEDS: local.feeds } as unknown as HonoEnv["Bindings"];
  return {
    get: async (path: string) => {
      const r = await app.request(path, {}, env);
      return { status: r.status, json: (await r.json()) as any };
    },
    post: async (path: string, body: unknown) => {
      const r = await app.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }, env);
      return { status: r.status, json: (await r.json()) as any };
    },
  };
}

describe("Overview, Kit tester and file list routes (made-up data)", () => {
  let local: LocalDb;
  let api: ReturnType<typeof appFor>;
  beforeAll(async () => {
    local = await openLocalDb();
    clearEngineCache();
    api = appFor(local);
  }, 60_000);
  afterAll(async () => {
    await local?.close();
    clearEngineCache();
  });

  test("Overview with nothing imported: empty states and plain-English attention items", async () => {
    const r = await api.get("/api/overview");
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ liveImport: null, lastImport: null, matching: null, lastProductRead: null });
    expect(r.json.attention.map((a: any) => a.text)).toEqual([
      "RAM's product data hasn't been imported yet, so the Builder has nothing to show.",
      "GPS City's products haven't been read from Shopify yet, so nothing can be matched.",
      "Whether products are sold in Canada isn't known yet (open decision), so the Builder doesn't check the market.",
    ]);
    expect((await api.get("/api/tester/choices")).json).toEqual({ liveImportId: null, devices: [], deviceTypes: [], vehicles: [], locations: [] });
  });

  test("after an import: the live import and its counts; a rejected import is flagged while yesterday's data stays live", async () => {
    await upsertVariantRows(local.db, [["gid://shopify/ProductVariant/1", "gid://shopify/Product/1", "h1", "Kit A", "RAM Mount", "ACTIVE", "G1", null, "KIT-A", null, 1, "20", "25", null]], Date.now());
    await runImport(local.db, new Response(feed(40)).body as ReadableStream<Uint8Array>, { feedType: "shopify", source: "file", startedBy: "test" });
    let r = await api.get("/api/overview");
    expect(r.json.liveImport).toMatchObject({ status: "live", productsTotal: 41, counts: { products: 41, kits: 1 } });
    expect(r.json.matching).toMatchObject({ gpsRamProducts: 1, matched: 1 });

    await runImport(local.db, new Response(feed(5)).body as ReadableStream<Uint8Array>, { feedType: "shopify", source: "file", startedBy: "test" });
    r = await api.get("/api/overview");
    expect(r.json.liveImport.productsTotal).toBe(41);
    expect(r.json.lastImport.status).toBe("rejected");
    expect(r.json.attention[0]).toEqual({
      level: "critical",
      text: "The last import was rejected: Products dropped from 41 to 6 (−85.4%), more than the 5% allowed. Yesterday's data is still live.",
      screen: "imports",
    });
  });

  test("tester choices come from the live import, with counts", async () => {
    const r = await api.get("/api/tester/choices");
    expect(r.json.devices).toEqual([
      { make: "Acme", model: "Phone 11", types: ["Phone"], products: 2, kits: 1 },
      { make: "Acme", model: "Phone 12", types: ["Phone"], products: 1, kits: 1 },
    ]);
    expect(r.json.deviceTypes).toEqual([{ type: "Phone", products: 2, kits: 1 }]);
    expect(r.json.vehicles).toEqual([{ make: "Ford", model: "F-150", yearFrom: 2021, yearTo: 2022, products: 1 }]);
    expect(r.json.locations).toEqual([{ area: "Car & Truck", spot: "Windshield", products: 1, kits: 1 }]);
  });

  test("a tester run gives the same result as runBuilder, plus the answers it used", async () => {
    const answers = { path: "device", device: { make: "Acme", model: "Phone 11" }, location: { area: "Car & Truck", spot: "Windshield" }, drillingOk: false, market: "US" };
    const r = await api.post("/api/tester/run", answers);
    expect(r.status).toBe(200);
    const direct = await runBuilder(local.db, answers as never, "tester");
    expect(r.json.options.map((o: any) => o.sku)).toEqual(direct.options.map((o) => o.sku));
    expect(r.json.options[0]).toMatchObject({ label: "Best Option", sku: "KIT-A", source: "sold_as_kit" });
    expect(r.json.answers).toEqual(answers);
    expect(typeof r.json.tookMs).toBe("number");
  });

  test("bad tester input is refused in plain English", async () => {
    expect((await api.post("/api/tester/run", { path: "device", market: "US" })).json.message).toBe("The Device path needs a device or a device type.");
    expect((await api.post("/api/tester/run", { path: "boat", market: "US" })).status).toBe(400);
    expect((await api.post("/api/tester/run", { path: "vehicle", market: "US", vehicle: { year: 22, make: "Ford", model: "F-150" } })).json.message).toBe(
      "vehicle needs a year (1900–2100), a brand and a model.",
    );
    expect((await api.post("/api/tester/run", { path: "device", market: "UK", device: { make: "A", model: "B" } })).json.message).toBe("market must be US or CA.");
    expect(parseAnswers({ path: "device", market: "US", device: { make: "x".repeat(101), model: "y" } })).toEqual({ error: "device needs a brand (make) and a model." });
    expect(parseAnswers({ path: "device", market: "US", deviceType: "Laptop", drillingOk: "yes" })).toEqual({ error: "drillingOk must be true, false or left out." });
  });

  test("RAM files in storage: newest first, only files inside the feeds folder", async () => {
    await local.feeds.put("feeds/shopify/manual/20261216-RAM-Shopify-Feed.json", "{}");
    await new Promise((r) => setTimeout(r, 20));
    await local.feeds.put("feeds/shopify/manual/20261217-RAM-Shopify-Feed.json", "{}{}");
    await local.feeds.put("other/secret.json", "x");
    await local.feeds.put("feeds/unknown/x.json", "x");
    const r = await api.get("/api/imports/files");
    expect(r.status).toBe(200);
    expect(r.json.files.map((f: any) => f.name)).toEqual(["20261217-RAM-Shopify-Feed.json", "20261216-RAM-Shopify-Feed.json"]);
    expect(r.json.files[0]).toMatchObject({ key: "feeds/shopify/manual/20261217-RAM-Shopify-Feed.json", feedType: "shopify", bytes: 4 });
  });

  test("RAM files in storage: only .json files are listed (any letter case)", async () => {
    await local.feeds.put("feeds/shopify/manual/20261218-RAM-Shopify-Feed.csv", "a,b");
    await local.feeds.put("feeds/shopify/manual/20261218-notes.txt", "x");
    await local.feeds.put("feeds/shopify/manual/20261218-RAM-Shopify-Feed.xml", "<x/>");
    await local.feeds.put("feeds/shopify/manual/20261218-no-ending", "x");
    await local.feeds.put("feeds/shopify/manual/20261218-RAM-Shopify-Feed.JSON", "{}");
    const r = await api.get("/api/imports/files");
    expect(r.status).toBe(200);
    const names: string[] = r.json.files.map((f: any) => f.name);
    expect(names).toContain("20261218-RAM-Shopify-Feed.JSON");
    expect(names.every((n) => n.toLowerCase().endsWith(".json"))).toBe(true);
  });
});

// ---- Real file: the choice lists (local only) ----
const ramFile = process.env.RAM_FEED_FILE;
describe.skipIf(!ramFile || !existsSync(ramFile))("tester choices from RAM's real file (RAM_FEED_FILE)", () => {
  test(
    "1,374 devices from 103 brands; vehicles and locations listed",
    async () => {
      const local = await openLocalDb();
      clearEngineCache();
      try {
        await runImport(local.db, Readable.toWeb(createReadStream(ramFile!)) as ReadableStream<Uint8Array>, { feedType: "shopify", source: "file", startedBy: "test" });
        const r = await appFor(local).get("/api/tester/choices");
        const brands = new Set(r.json.devices.map((d: any) => d.make));
        const vehicleBrands = new Set(r.json.vehicles.map((v: any) => v.make));
        console.log(
          `[choices] devices ${r.json.devices.length} from ${brands.size} brands; device types ${r.json.deviceTypes.length}; ` +
            `vehicles ${r.json.vehicles.length} from ${vehicleBrands.size} brands; locations ${r.json.locations.length}`,
        );
        expect(r.json.devices).toHaveLength(1374);
        expect(brands.size).toBe(103);
      } finally {
        await local.close();
        clearEngineCache();
      }
    },
    600_000,
  );
});
