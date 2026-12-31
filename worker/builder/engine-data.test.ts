import { createReadStream, existsSync, readFileSync } from "node:fs";
import { Readable } from "node:stream";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { addStore, openLocalDb, type LocalDb } from "../test-support/local-db";
import { runImport } from "../import/run";
import { normaliseProduct, type CleanProduct } from "../import/normalise";
import { readFeed } from "../import/read-feed";
import { upsertVariantRows } from "../matching/bulk";
import { relinkAll } from "../matching/relink";
import { gpsVariantsFromCsv } from "../matching/gps-csv";
import { buildCatalog } from "../../engine/catalog";
import { runEngine } from "../../engine/run";
import type { Answers, SaleInfo } from "../../engine/types";
import { realAcceptance, realExpected } from "../test-support/real-expected";
import { clearEngineCache, loadSales, mergeRanking, mergeRules, mergeSettings, notActiveStatus, runBuilder } from "./engine-data";
import { clearFactsCache, getFactsData } from "./question-facts-data";

// Local D1. MADE-UP feed first; acceptance A–G and K on the real files at the end.

const mf = (key: string, value: unknown) => ({ namespace: key.startsWith("@") ? "variant_attrs" : "ss_context", key: key.replace("@", ""), value });
const p = (sku: string, barcode: string, metafields: unknown[], title = sku) => ({ handle: sku, title, tags: [], variants: [{ sku, barcode, price: "1", metafields }] });
function feed(extraTitle = "") {
  const products = [
    p("KIT-A", "100", [mf("solution_type", "Complete kits"), mf("device_make_model", "Phone>Acme>Phone 11"), mf("vehicle", "Car & Truck>Windshield"), mf("mount_function", "Suction Cup"), mf("@components", { "HOLDER-1": "1", "ARM-1": "2", "BASE-1": "3" })], `Kit A${extraTitle}`),
    p("KIT-NOLIST", "101", [mf("solution_type", "Complete kits"), mf("vehicle", "Car & Truck>Windshield"), mf("mount_function", "Suction Cup"), mf("@components", { "HOLDER-1": "1", "ARM-1": "2", "BASE-1": "3" })]),
    p("KIT-OTHER", "102", [mf("solution_type", "Complete kits"), mf("device_make_model", "Phone>Acme>Phone 99"), mf("vehicle", "Car & Truck>Windshield"), mf("mount_function", "Suction Cup"), mf("@components", { "HOLDER-1": "1" })]),
    p("KIT-TRUCK", "103", [mf("solution_type", "Complete kits"), mf("device", "Laptop"), mf("make_model_year", "Ford>F-150>2021|Ford>F-150>2022"), mf("mount_function", "Bolt Head Adapter"), mf("@components", { "BASE-1": "1" })]),
    p("HOLDER-1", "200", [mf("solution_type", "Holders"), mf("device_make_model", "Phone>Acme>Phone 11"), mf("@ball_and_arm", { ball_size: "B" })]),
    p("ARM-1", "201", [mf("solution_type", "Components"), mf("part_type", "Socket Arm"), mf("@ball_and_arm", { ball_size: "B", socket_arm_length: "Medium" })]),
    p("BASE-1", "202", [mf("solution_type", "Components"), mf("part_type", "Base"), mf("@ball_and_arm", { ball_size: "B" })]),
  ];
  return JSON.stringify({ metadata: { generated_at: "2026-12-18T02:00:00-08:00", total_products: products.length }, products });
}
const row = (n: number, mpn: string, opts: { availability?: string | null; afs?: number; price?: string } = {}) => [
  `gid://shopify/ProductVariant/${n}`, `gid://shopify/Product/${n}`, `h-${n}`, `GPS ${mpn}`, "RAM Mount", "ACTIVE", `G${n}`, null, mpn, opts.availability ?? null, opts.afs ?? 1, opts.price ?? "30.00", "40.00", null,
];
const ask: Answers = { path: "device", device: { make: "ACME", model: "phone 11" }, location: { area: "Car & Truck", spot: "Windshield" }, drillingOk: false, market: "US" };
const skus = (r: { ranked: { sku: string }[] }) => r.ranked.map((c) => c.sku);

describe("runBuilder on the local database (made-up data)", () => {
  let local: LocalDb;
  beforeAll(async () => {
    local = await openLocalDb();
    await addStore(local.db);
    clearEngineCache();
    await upsertVariantRows(local.db, [row(1, "KIT-A"), row(2, "HOLDER-1"), row(3, "ARM-1"), row(4, "BASE-1"), row(5, "KIT-TRUCK")], Date.now(), { shopId: "1", actor: "system" });
    const r = await runImport(local.db, new Response(feed()).body as ReadableStream<Uint8Array>, { feedType: "shopify", source: "file", startedBy: "test" });
    expect(r.status).toBe("live");
  }, 60_000);
  afterAll(async () => {
    await local?.close();
  });

  test("gives the same answer as the engine run directly on the full data", async () => {
    const viaDb = await runBuilder(local.db, "1", ask, "tester");
    const products: CleanProduct[] = JSON.parse(feed()).products.map((x: never) => (normaliseProduct(x) as { product: CleanProduct }).product);
    const sales = new Map<string, SaleInfo>([
      ["KIT-A", { variantIds: ["gid://shopify/ProductVariant/1"], availability: null, availableForSale: true, price: { US: 30, CA: 40 } }],
      ["HOLDER-1", { variantIds: ["gid://shopify/ProductVariant/2"], availability: null, availableForSale: true, price: { US: 30, CA: 40 } }],
      ["ARM-1", { variantIds: ["gid://shopify/ProductVariant/3"], availability: null, availableForSale: true, price: { US: 30, CA: 40 } }],
      ["BASE-1", { variantIds: ["gid://shopify/ProductVariant/4"], availability: null, availableForSale: true, price: { US: 30, CA: 40 } }],
      ["KIT-TRUCK", { variantIds: ["gid://shopify/ProductVariant/5"], availability: null, availableForSale: true, price: { US: 30, CA: 40 } }],
    ]);
    const direct = runEngine({ catalog: buildCatalog(products), sales, answers: ask, audience: "tester" });
    expect(skus(viaDb)).toEqual(skus(direct));
    expect(viaDb.options.map((o) => o.reasons.map((r) => r.text))).toEqual(direct.options.map((o) => o.reasons.map((r) => r.text)));
    // KIT-NOLIST has no device list: it borrows HOLDER-1's (filtered lookup keeps this working).
    expect(skus(viaDb)).toEqual(["KIT-A"]);
    expect(viaDb.duplicates.map((d) => d.sku)).toEqual(["KIT-NOLIST"]);
    expect(viaDb.options[0].lines).toEqual([{ sku: "KIT-A", variantId: "gid://shopify/ProductVariant/1" }]);
  });

  test("vehicle answers are looked up in the database", async () => {
    const r = await runBuilder(local.db, "1", { path: "vehicle", deviceType: "Laptop", vehicle: { year: 2022, make: "ford", model: "f-150" }, market: "US" }, "tester");
    expect(skus(r)).toEqual(["KIT-TRUCK"]);
    expect((await runBuilder(local.db, "1", { path: "vehicle", deviceType: "Laptop", vehicle: { year: 2019, make: "Ford", model: "F-150" }, market: "US" }, "tester")).ranked).toEqual([]);
  });

  test("a staff correction changes the result straight away; undoing it restores it", async () => {
    await local.db.prepare("INSERT INTO corrections (shop_id, id, sku, field, value_json, created_by) VALUES ('1', 'c1', 'KIT-A', 'drilling', '\"required\"', 'staff-1')").run();
    const r = await runBuilder(local.db, "1", ask, "tester");
    expect(r.rejected.find((x) => x.sku === "KIT-A")?.reasons.map((x) => x.rule)).toContain("drilling");
    await local.db.prepare("UPDATE corrections SET undone_at = 1, undone_by = 'staff-1' WHERE id = 'c1'").run();
    expect(skus(await runBuilder(local.db, "1", ask, "tester"))).toEqual(["KIT-A"]);
  });

  test("a staff hide (for this device) and a pin are applied", async () => {
    await local.db.prepare("INSERT INTO pins_hides (shop_id, id, kit_sku, action, device_make, device_model, created_by) VALUES ('1', 'h1', 'KIT-A', 'hide', 'Acme', 'Phone 11', 'staff-1')").run();
    const r = await runBuilder(local.db, "1", ask, "tester");
    expect(r.rejected.find((x) => x.sku === "KIT-A")?.reasons[0].text).toBe("Hidden by staff for the Acme Phone 11.");
    await local.db.prepare("DELETE FROM pins_hides").run();
  });

  test("a deleted Shopify product is no longer sold", async () => {
    await local.db.prepare("UPDATE shopify_variants SET deleted = 1 WHERE variant_id = 'gid://shopify/ProductVariant/1'").run();
    await relinkAll(local.db, "1");
    const r = await runBuilder(local.db, "1", ask, "tester");
    // KIT-A is no longer sold as a kit, but all its parts are: it comes back as "sold as parts".
    expect(r.ranked.find((c) => c.sku === "KIT-A")?.source).toBe("sold_as_parts");
    await local.db.prepare("UPDATE shopify_variants SET deleted = 0").run();
    await relinkAll(local.db, "1");
  });

  // P1 (acceptance test 2): only an ACTIVE Shopify product may be offered.
  test("a draft or archived product is never offered, alone or inside a kit; making it Active brings it back", async () => {
    const setStatus = (n: number, status: string | null) => local.db.prepare("UPDATE shopify_products SET status = ? WHERE id = ?").bind(status, `gid://shopify/Product/${n}`).run();
    const factsKits = async () => {
      clearFactsCache();
      return (await getFactsData(local.db, "1")).facts.US.kits.map((k) => k.sku).sort();
    };
    expect(skus(await runBuilder(local.db, "1", ask, "tester"))).toEqual(["KIT-A"]);
    expect(await factsKits()).toContain("KIT-A");

    // The kit product is a draft: its parts are all Active, so it is sold as parts.
    await setStatus(1, "DRAFT");
    let r = await runBuilder(local.db, "1", ask, "tester");
    expect(r.ranked.find((c) => c.sku === "KIT-A")?.source).toBe("sold_as_parts");
    expect(r.ranked.find((c) => c.sku === "KIT-A")?.lines.map((l) => l.sku)).toEqual(["HOLDER-1", "ARM-1", "BASE-1"]);

    // …and one part is archived: no way to buy the kit, and the reason names both.
    await setStatus(3, "ARCHIVED");
    r = await runBuilder(local.db, "1", ask, "tester");
    expect(skus(r)).toEqual([]);
    expect(r.rejected.find((x) => x.sku === "KIT-A")?.reasons.find((x) => x.rule === "not_sold")?.text).toBe(
      "Your store doesn't sell this kit, nor these parts: ARM-1. KIT-A is a draft in Shopify. ARM-1 is archived in Shopify.",
    );
    // The question counts use the same rule.
    expect(await factsKits()).not.toContain("KIT-A");

    // Unlisted and "no status recorded" aren't offered either.
    await setStatus(3, "UNLISTED");
    expect(skus(await runBuilder(local.db, "1", ask, "tester"))).toEqual([]);
    await setStatus(3, null);
    expect((await runBuilder(local.db, "1", ask, "tester")).rejected.find((x) => x.sku === "KIT-A")?.reasons.find((x) => x.rule === "not_sold")?.text).toContain(
      "ARM-1 is not Active (no status recorded) in Shopify.",
    );

    // Active again: back as a kit, and in the question counts.
    await setStatus(1, "ACTIVE");
    await setStatus(3, "ACTIVE");
    r = await runBuilder(local.db, "1", ask, "tester");
    expect(skus(r)).toEqual(["KIT-A"]);
    expect(r.ranked[0].source).toBe("sold_as_kit");
    expect(await factsKits()).toContain("KIT-A");
  });

  test("only Active products count: the sales record keeps the others for the reason", async () => {
    await local.db.prepare("UPDATE shopify_products SET status = 'Draft' WHERE id = 'gid://shopify/Product/2'").run(); // the CSV loader's spelling
    const sales = await loadSales(local.db, "1");
    expect(sales.get("HOLDER-1")).toMatchObject({ variantIds: [], notActive: ["draft"] });
    expect(sales.get("KIT-A")).toMatchObject({ variantIds: ["gid://shopify/ProductVariant/1"] });
    expect(sales.get("KIT-A")?.notActive).toBeUndefined();
    await local.db.prepare("UPDATE shopify_products SET status = 'ACTIVE' WHERE id = 'gid://shopify/Product/2'").run();
    expect([notActiveStatus("ACTIVE"), notActiveStatus("Active"), notActiveStatus("ARCHIVED"), notActiveStatus("unlisted"), notActiveStatus(null), notActiveStatus("NEW")]).toEqual([
      null,
      null,
      "archived",
      "unlisted",
      "unknown",
      "unknown",
    ]);
  });

  test("a new import refreshes the cached data", async () => {
    await runImport(local.db, new Response(feed(" v2")).body as ReadableStream<Uint8Array>, { feedType: "shopify", source: "file", startedBy: "test" });
    const r = await runBuilder(local.db, "1", ask, "tester");
    expect(r.options[0].title).toBe("Kit A v2");
  });

  test("stored settings, rules and ranking merge over the defaults; bad values are ignored", () => {
    expect(mergeSettings({ hideLegacy: false, specialOrder: "nope" as never })).toMatchObject({ hideLegacy: false, specialOrder: "show", assembledKits: "tester_only" });
    expect(mergeRules({ hole_pattern: false, ball_size: "yes" as never })).toEqual({ ball_size: true, hole_pattern: false, holder_parts: true });
    expect(mergeRanking(["lower_price", "bogus", "source", "lower_price"])).toEqual(["lower_price", "source"]);
    expect(mergeRanking("x")).toEqual(["pinned", "source", "in_stock", "ram_best_fit", "lower_price"]);
  });

  test("no live import: a clear message", async () => {
    const empty = await openLocalDb();
    clearEngineCache();
    try {
      expect((await runBuilder(empty.db, "1", ask, "tester")).noMatch).toBe("RAM's product data hasn't been imported yet.");
    } finally {
      await empty.close();
      clearEngineCache();
    }
    // Starting a fresh local database can take over 5 s while every test file runs at once.
  }, 60_000);
});

// ---- Acceptance tests through the database, real files (local only) ----
const ramFile = process.env.RAM_FEED_FILE;
const gpsFile = process.env.GPS_PRODUCTS_FILE;
describe.skipIf(!ramFile || !existsSync(ramFile) || !gpsFile || !existsSync(gpsFile))("acceptance A–G and K through the database (RAM_FEED_FILE + GPS_PRODUCTS_FILE)", () => {
  let local: LocalDb;
  let direct: (a: Answers) => ReturnType<typeof runEngine>;
  beforeAll(async () => {
    local = await openLocalDb();
    await addStore(local.db);
    clearEngineCache();
    const variants = gpsVariantsFromCsv(readFileSync(gpsFile!, "utf8"));
    await upsertVariantRows(
      local.db,
      variants.map((v) => [`csv:${v.variantId}`, `csv:${v.productId}`, v.handle, v.title, v.vendor, v.status, v.sku, v.barcode, v.mpn, v.availability, null, null, null, null]),
      Date.now(),
      { shopId: "1", actor: "system" },
    );
    const r = await runImport(local.db, Readable.toWeb(createReadStream(ramFile!)) as ReadableStream<Uint8Array>, { feedType: "shopify", source: "file", startedBy: "test" });
    expect(r.status).toBe("live");

    // The same data, fed to the engine directly (as in engine/*.test.ts), to compare.
    const products: CleanProduct[] = [];
    await readFeed(Readable.toWeb(createReadStream(ramFile!)) as ReadableStream<Uint8Array>, (raw) => {
      const n = normaliseProduct(raw);
      if (n.ok) products.push(n.product);
    });
    const links = await local.db
      .prepare("SELECT l.ram_sku AS ram_sku, l.variant_id AS v, p.availability AS a FROM product_links l JOIN shopify_variants sv ON sv.variant_id = l.variant_id JOIN shopify_products p ON p.id = sv.product_id WHERE l.ram_sku IS NOT NULL ORDER BY l.variant_id")
      .all<{ ram_sku: string; v: string; a: string | null }>();
    const sales = new Map<string, SaleInfo>();
    for (const l of links.results) {
      const s = sales.get(l.ram_sku) ?? { variantIds: [], availability: null, availableForSale: null, price: { US: null, CA: null } };
      s.variantIds.push(l.v);
      if (l.a === "discontinued") s.availability = "discontinued";
      else if (l.a === "special_order" && s.availability !== "discontinued") s.availability = "special_order";
      sales.set(l.ram_sku, s);
    }
    const catalog = buildCatalog(products);
    direct = (a) => runEngine({ catalog, sales, answers: a, audience: "tester" });
  }, 600_000);
  afterAll(async () => {
    await local?.close();
    clearEngineCache();
  });

  // The brief's acceptance answers and what they must find: in the private expected-answers file.
  const acc = (l: "A" | "B" | "C" | "D" | "E") => realAcceptance<Record<string, any>>(l);
  let A: Answers, B: Answers, C: Answers, D: Answers, E: Answers;
  beforeAll(() => {
    [A, B, C, D, E] = (["A", "B", "C", "D", "E"] as const).map((l) => acc(l).answers);
  });
  const listed = (r: { ranked: { sku: string }[]; duplicates: { sku: string }[] }, sku: string) => r.ranked.some((c) => c.sku === sku) || r.duplicates.some((d) => d.sku === sku);

  test("first run loads the core data; time and memory are reported", async () => {
    clearEngineCache();
    const before = process.memoryUsage().heapUsed;
    const t0 = Date.now();
    await runBuilder(local.db, "1", A, "tester");
    const cold = Date.now() - t0;
    const t1 = Date.now();
    await runBuilder(local.db, "1", A, "tester");
    const warm = Date.now() - t1;
    console.log(`[db engine] cold run ${cold} ms, warm run ${warm} ms, extra JS heap after loading the core ~${((process.memoryUsage().heapUsed - before) / 1e6).toFixed(0)} MB (Node on this computer, not Cloudflare)`);
  }, 120_000);

  test("A, B, C, D, E, F, G through the database", async () => {
    const a = await runBuilder(local.db, "1", A, "tester");
    expect(a.ranked.map((c) => c.sku)).toContain(acc("A").kit);

    const b = await runBuilder(local.db, "1", B, "tester");
    const vpr = b.ranked.find((c) => c.sku === acc("B").kit);
    expect(vpr?.reasons.map((r) => r.text)).toContain(acc("B").holderJoinText);

    expect(listed(await runBuilder(local.db, "1", C, "tester"), acc("C").kit)).toBe(true);
    expect(listed(await runBuilder(local.db, "1", { ...C, drillingOk: false }, "tester"), acc("C").kit)).toBe(false);

    const d = await runBuilder(local.db, "1", D, "tester");
    expect(listed(d, acc("D").kit)).toBe(true);
    expect(d.rejected.find((x) => x.sku === acc("D").legacyKit)?.reasons.map((x) => x.rule)).toEqual(["legacy"]);

    const e = await runBuilder(local.db, "1", E, "tester");
    const st = acc("E").stages;
    expect([e.stages.fitting, e.stages.fittingSoldAsKit, e.stages.fittingSoldAsKitOrParts]).toEqual([st.fitting, st.fittingSoldAsKit, st.fittingSoldAsKitOrParts]);

    // F: every console radio in RAM's data → no match, with the reason.
    const radios = await local.db
      .prepare("SELECT DISTINCT make, model FROM ram_version_devices WHERE types LIKE ? ORDER BY make, model")
      .bind(`%${realExpected<string>("feed.consoleRadioType")}%`)
      .all<{ make: string; model: string }>();
    expect(radios.results).toHaveLength(realExpected("feed.consoleRadios"));
    for (const radio of radios.results) {
      const f = await runBuilder(local.db, "1", { path: "device", device: radio, market: "US" }, "tester");
      expect(f.options, `${radio.make} ${radio.model}`).toEqual([]);
      expect(f.noMatch).toBe(`No RAM kit lists the ${radio.make} ${radio.model}, and no kit could be assembled with every connection proven.`);
    }

    // G: with drilling not OK, every option shown says "no drilling needed"; unknown mounting is rejected.
    const g = await runBuilder(local.db, "1", { path: "device", device: (A as unknown as { device: { make: string; model: string } }).device, drillingOk: false, market: "US" }, "tester");
    expect(g.ranked.length).toBeGreaterThan(0);
    for (const c of g.ranked) {
      const drill = c.reasons.filter((r) => r.rule === "drilling").map((r) => r.text);
      expect(drill.length, c.sku).toBeGreaterThan(0);
      for (const t of drill) expect(t, c.sku).toMatch(/no drilling needed/i);
    }
    expect(g.rejected.some((x) => x.reasons.some((y) => y.text === "RAM doesn't say how it mounts, so it may need drilling."))).toBe(true);
  }, 120_000);

  test("K: through the database, the result equals the shuffle-tested engine, run after run", async () => {
    for (const ans of [A, B, C, D, E]) {
      const want = direct(ans).ranked.map((c) => c.sku);
      for (let i = 0; i < 3; i++) {
        if (i === 2) clearEngineCache();
        const got = await runBuilder(local.db, "1", ans, "tester");
        expect(got.ranked.map((c) => c.sku), JSON.stringify(ans)).toEqual(want);
        for (const o of got.options) expect(o.reasons.length).toBeGreaterThan(0);
      }
    }
  }, 300_000);
});
