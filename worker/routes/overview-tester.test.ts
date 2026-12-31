import { createReadStream, existsSync } from "node:fs";
import { Readable } from "node:stream";
import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { HonoEnv } from "../env";
import { addStore, openLocalDb, type LocalDb } from "../test-support/local-db";
import { runImport } from "../import/run";
import { upsertVariantRows } from "../matching/bulk";
import { clearEngineCache, runBuilder } from "../builder/engine-data";
import { importRoutes } from "./imports";
import { overviewRoutes } from "./overview";
import { clearFactsCache } from "../builder/question-facts-data";
import { clearQuestionFlowCache } from "../builder/question-flow-store";
import { realExpected } from "../test-support/real-expected";
import { parseAnswers, parseStepRequest, testerRoutes } from "./tester";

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
    c.set("shopId", "1");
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
    await addStore(local.db);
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
      "Your store's products haven't been read from Shopify yet, so nothing can be matched.",
      "Whether products are sold in Canada isn't known yet (open decision), so the Builder doesn't check the market.",
    ]);
    expect(r.json.setup).toEqual({ vendors: ["RAM Mount"], read: false, products: 0, matched: 0 });
    expect((await api.get("/api/tester/choices")).json).toEqual({ liveImportId: null, devices: [], deviceTypes: [], vehicles: [], locations: [] });
  });

  test("after an import: the live import and its counts; a rejected import is flagged while yesterday's data stays live", async () => {
    await upsertVariantRows(local.db, [["gid://shopify/ProductVariant/1", "gid://shopify/Product/1", "h1", "Kit A", "RAM Mount", "ACTIVE", "G1", null, "KIT-A", null, 1, "20", "25", null]], Date.now(), { shopId: "1", actor: "system" });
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

  test("set-up card: shown to a new store, and for as long as nothing is matched; gone from a store that is set up", async () => {
    const installed = (daysAgo: number) => local.db.prepare("UPDATE shops SET installed_at = ? WHERE id = '1'").bind(Date.now() - daysAgo * 86_400_000).run();
    const setup = async () => (await api.get("/api/overview")).json.setup;
    await installed(1);
    expect(await setup()).toEqual({ vendors: ["RAM Mount"], read: false, products: 1, matched: 1 });
    await installed(15);
    expect((await setup()).read).toBe(false); // one product arrived by itself; they were never all read
    await local.db.prepare("INSERT INTO product_syncs (id, shop_id, kind, status, variants_saved, started_by, started_at) VALUES ('first', '1', 'bulk', 'completed', 1, 'staff-42', ?)").bind(Date.now() - 1000).run();
    expect(await setup()).toBeNull();
    const saved = await local.db.prepare("SELECT value_json FROM settings WHERE shop_id = '1' AND key = 'matching_summary'").first<{ value_json: string }>();
    await local.db.prepare("UPDATE settings SET value_json = ? WHERE shop_id = '1' AND key = 'matching_summary'").bind(JSON.stringify({ ...JSON.parse(saved!.value_json), matched: 0 })).run();
    expect(await setup()).toEqual({ vendors: ["RAM Mount"], read: true, products: 1, matched: 0 });
    await local.db.prepare("UPDATE settings SET value_json = ? WHERE shop_id = '1' AND key = 'matching_summary'").bind(saved!.value_json).run();
    await local.db.prepare("DELETE FROM product_syncs WHERE id = 'first'").run();
  });

  test("a read that found no products says to check the vendor name", async () => {
    await local.db.prepare("INSERT INTO product_syncs (id, shop_id, kind, status, variants_saved, started_by, started_at) VALUES ('empty', '1', 'bulk', 'completed', 0, 'staff-42', ?)").bind(Date.now()).run();
    const texts = async () => (await api.get("/api/overview")).json.attention.filter((a: any) => /no products with the vendor/.test(a.text));
    expect(await texts()).toEqual([{ level: "warning", screen: "settings", text: "Shopify found no products with the vendor “RAM Mount”. Check “RAM vendor name(s) in Shopify” in Settings, then read the products again." }]);
    // The name was corrected after that read: don't blame the new name.
    await local.db.prepare("INSERT INTO settings (shop_id, key, value_json, updated_by, updated_at) VALUES ('1', 'ram_vendors', '[\"RAM Mounts\"]', 'staff-42', ?)").bind(Date.now() + 5000).run();
    expect(await texts()).toEqual([]);
    expect((await api.get("/api/overview")).json.attention).toContainEqual({ level: "warning", screen: "matching", text: "The RAM vendor name was changed after the last read, which found no products. Read the products from Shopify again." });
    await local.db.prepare("DELETE FROM settings WHERE shop_id = '1' AND key = 'ram_vendors'").run();
    await local.db.prepare("UPDATE shops SET installed_at = ? WHERE id = '1'").bind(Date.now()).run();
    expect((await api.get("/api/overview")).json.setup.read).toBe(false);
    await local.db.prepare("UPDATE product_syncs SET variants_saved = 3 WHERE id = 'empty'").run();
    expect((await api.get("/api/overview")).json.setup.read).toBe(true);
    expect(await texts()).toEqual([]);
    await local.db.prepare("DELETE FROM product_syncs WHERE id = 'empty'").run();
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
    const direct = await runBuilder(local.db, "1", answers as never, "tester");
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
describe("Kit tester: question by question (made-up data)", () => {
  let local: LocalDb;
  let api: ReturnType<typeof appFor>;
  const sm = (sku: string, n: number, metafields: unknown[]) => p(sku, String(500 + n), metafields);
  const phoneKit = (sku: string, n: number, model: string, spot: string) =>
    sm(sku, n, [mf("solution_type", "Complete kits"), mf("device_make_model", `Phone>Acme>${model}`), mf("vehicle", `Car & Truck>${spot}`), mf("mount_function", "Suction Cup")]);
  const products = [
    phoneKit("KIT-1", 1, "Phone 11", "Windshield"),
    phoneKit("KIT-2", 2, "Phone 11", "Windshield"),
    phoneKit("KIT-3", 3, "Phone 11", "Dashboard"),
    phoneKit("KIT-4", 4, "Phone 11", "Dashboard"),
    phoneKit("KIT-5", 5, "Phone 12", "Dashboard"),
    sm("ARM-1", 6, [mf("solution_type", "Components"), mf("part_type", "Socket Arm"), mf("@ball_and_arm", { ball_size: "B", socket_arm_length: "Medium" })]),
  ];
  const variant = (n: number, sku: string) => [`gid://shopify/ProductVariant/${n}`, `gid://shopify/Product/${n}`, `h-${n}`, sku, "RAM Mount", "ACTIVE", `G${n}`, null, sku, null, 1, "20", "25", null];
  const ask = (chosen: Array<[string, string]>, path = "device", market = "US") =>
    api.post("/api/tester/step", { path, market, chosen: chosen.map(([question, option]) => ({ question, option })) });

  beforeAll(async () => {
    local = await openLocalDb();
    await addStore(local.db);
    clearEngineCache();
    clearFactsCache();
    clearQuestionFlowCache();
    api = appFor(local);
    await upsertVariantRows(local.db, products.map((x, i) => variant(i + 1, x.variants[0].sku)) as never, Date.now(), { shopId: "1", actor: "system" });
    const feedText = JSON.stringify({ metadata: { generated_at: "2026-12-18T02:00:00-08:00", total_products: products.length }, products });
    const r = await runImport(local.db, new Response(feedText).body as ReadableStream<Uint8Array>, { feedType: "shopify", source: "file", startedBy: "test" });
    expect(r.status).toBe("live");
  }, 60_000);
  afterAll(async () => {
    await local?.close();
    clearEngineCache();
    clearFactsCache();
    clearQuestionFlowCache();
  });

  test("the first screen: automatic answers in the breadcrumb, then the first real question with counts", async () => {
    const r = await ask([]);
    expect(r.status).toBe(200);
    expect(r.json.flow).toEqual({ version: 1, source: "database" });
    expect(r.json.step.status).toBe("question");
    expect(r.json.step.breadcrumb.map((c: any) => `${c.label}${c.automatic ? " [auto]" : ""}`)).toEqual(["Phone [auto]", "Acme [auto]"]);
    expect(r.json.step.question).toMatchObject({ id: "model", title: "Select Make and Model of Your Device" });
    expect(r.json.step.question.options).toEqual([
      { id: "phone-11", label: "Phone 11", kits: 4 },
      { id: "phone-12", label: "Phone 12", kits: 1 },
    ]);
    expect(r.json.step.trail.find((t: any) => t.question === "device_type")).toMatchObject({ outcome: "automatic" });
    expect(r.json.results).toBeNull();
    expect(typeof r.json.tookMs).toBe("number");
  });

  test("answers lead on; the trail says why a question was answered automatically; Go Back gives the earlier answers", async () => {
    const r = await ask([["model", "phone-11"]]);
    expect(r.json.step.question).toMatchObject({ id: "spot" });
    expect(r.json.step.question.options.map((o: any) => `${o.label} (${o.kits})`)).toEqual(["Dashboard (2)", "Windshield (2)", "Not sure / show all (4)"]);
    expect(r.json.step.question.options.map((o: any) => o.id)).toEqual(["car-and-truck--dashboard", "car-and-truck--windshield", "not-sure"]);
    expect(r.json.step.trail.find((t: any) => t.question === "where")).toMatchObject({
      outcome: "automatic",
      answer: "Car & Truck",
      reason: 'Only one answer is possible: "Car & Truck" (all 4 kits).',
    });
    expect(r.json.step.back).toEqual([]);
  });

  test("at the end: the Builder's results, limited to the kits the questions ended with", async () => {
    const r = await ask([["model", "phone-11"], ["spot", "car-and-truck--windshield"]]);
    expect(r.json.step.status).toBe("results");
    expect(r.json.step.kitSkus).toEqual(["KIT-1", "KIT-2"]);
    expect(r.json.results.ranked.map((k: any) => k.sku).sort()).toEqual(["KIT-1", "KIT-2"]);
    const direct = await runBuilder(local.db, "1", r.json.step.builderAnswers[0], "shopper");
    const directSkus = [...direct.ranked.map((k) => k.sku), ...direct.duplicates.map((d) => d.sku)];
    for (const k of r.json.results.ranked) expect(directSkus).toContain(k.sku);
    expect(r.json.parts).toBeNull();
  });

  test("early stop: with 3 or fewer kits left, results come straight away", async () => {
    const r = await ask([["model", "phone-12"]]);
    expect(r.json.step.status).toBe("results");
    expect(r.json.results.ranked.map((k: any) => k.sku)).toEqual(["KIT-5"]);
  });

  test("Canada uses the Canada list", async () => {
    const r = await ask([], "device", "CA");
    expect(r.json.request.market).toBe("CA");
    expect(r.json.step.question.options.map((o: any) => o.kits)).toEqual([4, 1]);
  });

  test("the Component path follows Settings: off, so refused like a shopper would be", async () => {
    const r = await ask([], "component");
    expect(r.status).toBe(200);
    expect(r.json.step).toMatchObject({ status: "error", code: "path_not_available" });
    expect(r.json.results).toBeNull();
    expect(r.json.parts).toBeNull();
  });

  test("a wrong answer comes back as a clear error with the last screen that works", async () => {
    const r = await ask([["model", "phone-99"]]);
    expect(r.status).toBe(200);
    expect(r.json.step).toMatchObject({ status: "error", code: "invalid_answer" });
  });

  test("bad requests are refused in plain English", async () => {
    expect((await api.post("/api/tester/step", { path: "device", market: "UK" })).json).toEqual({ error: "bad_request", message: "market must be US or CA." });
    expect((await api.post("/api/tester/step", { path: "device", market: "US", chosen: "phone" })).status).toBe(400);
    expect(parseStepRequest({ path: "device", market: "US", chosen: [{ question: "model" }] })).toEqual({ error: "Each answer needs a question id and an answer id." });
    expect(parseStepRequest({ path: "device", market: "US", chosen: Array.from({ length: 31 }, () => ({ question: "a", option: "b" })) })).toEqual({
      error: "chosen can hold at most 30 answers.",
    });
    expect(parseStepRequest({ path: "", market: "US" })).toEqual({ error: "path must be a path name, e.g. device." });
    expect(parseStepRequest({ path: "device", market: "US" })).toEqual({ path: "device", market: "US", chosen: [] });
  });

  /* ---- The live list and the draft side by side (admin screen 9, step 5d) ---- */

  const byQ = (byQuestion: Record<string, string>, flow?: "draft") => api.post("/api/tester/step", { path: "device", market: "US", byQuestion, ...(flow ? { flow } : {}) });

  test("the draft can't be tried when there isn't one", async () => {
    expect((await byQ({}, "draft")).json).toEqual({ error: "no_draft", message: "There's no saved draft to try." });
  });

  test("the same answers on both lists: each list uses them in its own order", async () => {
    // Made-up draft: Exact spot hidden.
    const draft = structuredClone((await import("../../engine/questions/flow")).defaultFlow());
    draft.paths[0].questions.find((q) => q.id === "spot")!.shown = false;
    await local.db
      .prepare("INSERT INTO question_flow_draft (shop_id, id, flow_json, based_on_version, revision, updated_by, updated_at) VALUES ('1', 1, ?, 1, 3, 'staff-7', 0)")
      .bind(JSON.stringify(draft))
      .run();
    const answers = { model: "phone-11", spot: "car-and-truck--windshield" };
    const live = (await byQ(answers)).json;
    expect(live.flow).toEqual({ version: 1, source: "database" });
    expect(live.chosen).toEqual([
      { question: "model", option: "phone-11" },
      { question: "spot", option: "car-and-truck--windshield" },
    ]);
    expect(live.step).toMatchObject({ status: "results", kitsLeft: 2 });
    expect(live).toMatchObject({ notOffered: null, unused: [] });

    const d = (await byQ(answers, "draft")).json;
    expect(d.flow).toEqual({ version: null, source: "draft", revision: 3, basedOnVersion: 1 });
    expect(d.chosen).toEqual([{ question: "model", option: "phone-11" }]);
    expect(d.step).toMatchObject({ status: "results", kitsLeft: 4 });
    expect(d.unused).toEqual(["spot"]);
  });

  test("an answer for a question the list hasn't reached yet isn't called unused", async () => {
    const r = (await byQ({ spot: "car-and-truck--windshield" })).json;
    expect(r.step).toMatchObject({ status: "question", question: { id: "model" } });
    expect(r.unused).toEqual([]);
    expect((await byQ({ colour: "red" })).json.unused).toEqual(["colour"]);
  });

  test("an answer the list doesn't offer stops there, and says so", async () => {
    const r = (await byQ({ model: "phone-13" })).json;
    expect(r.notOffered).toEqual({ question: "model", title: "Select Make and Model of Your Device", option: "phone-13" });
    expect(r.step).toMatchObject({ status: "question", question: { id: "model" } });
    await local.db.prepare("DELETE FROM question_flow_draft").run();
  });

  test("bad comparison requests are refused in plain English", async () => {
    expect(parseStepRequest({ path: "device", market: "US", flow: "old" })).toEqual({ error: 'flow must be "live" or "draft".' });
    expect(parseStepRequest({ path: "device", market: "US", byQuestion: ["model"] })).toEqual({ error: "byQuestion must map question ids to answer ids." });
    expect(parseStepRequest({ path: "device", market: "US", byQuestion: { model: "a" }, chosen: [{ question: "model", option: "a" }] })).toEqual({ error: "Send chosen or byQuestion, not both." });
    expect(parseStepRequest({ path: "device", market: "US", byQuestion: { model: "" } })).toEqual({ error: "Each answer needs a question id and an answer id." });
    expect(parseStepRequest({ path: "device", market: "US", flow: "draft", byQuestion: { model: "a" } })).toEqual({ path: "device", market: "US", chosen: [], flow: "draft", byQuestion: { model: "a" } });
  });
});

const ramFile = process.env.RAM_FEED_FILE;
describe.skipIf(!ramFile || !existsSync(ramFile))("tester choices from RAM's real file (RAM_FEED_FILE)", () => {
  test(
    "every device and device brand listed (answers in the private file); vehicles and locations listed",
    async () => {
      const local = await openLocalDb();
      await addStore(local.db);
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
        expect(r.json.devices).toHaveLength(realExpected("feed.devices"));
        expect(brands.size).toBe(realExpected("feed.deviceBrands"));
      } finally {
        await local.close();
        clearEngineCache();
      }
    },
    600_000,
  );
});
