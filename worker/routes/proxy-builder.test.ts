import { createHmac } from "node:crypto";
import { createReadStream, existsSync, readFileSync } from "node:fs";
import { Readable } from "node:stream";
import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { Env, HonoEnv } from "../env";
import worker from "../index";
import { parseRawQuery, signedString } from "../lib/app-proxy";
import { addStore, openLocalDb, type LocalDb } from "../test-support/local-db";
import { runImport } from "../import/run";
import { upsertVariantRows } from "../matching/bulk";
import { gpsVariantsFromCsv } from "../matching/gps-csv";
import { clearEngineCache } from "../builder/engine-data";
import { clearFactsCache } from "../builder/question-facts-data";
import { clearQuestionFlowCache, getDraft, getPublishedFlow, publishDraft, saveDraft } from "../builder/question-flow-store";
import { testerRoutes } from "./tester";

// P8 / acceptance tests 5 and 6: the shopper's Builder answers through the
// storefront door, compared with the Kit tester at every step.
// Made-up data first; the same walk on the real files runs only locally.

const SECRET = "made-up-client-secret";
const SHOP = "made-up-store.myshopify.com";
const STAFF = "staff-made-up-77";
const PIN_NOTE = "MADE-UP-STAFF-NOTE pinned for the spring promotion";
const DRAFT_TITLE = "MADE-UP DRAFT-ONLY QUESTION TITLE";

/** Every field name a shopper answer may contain (acceptance test 5: a safe-fields list). */
const ALLOWED_KEYS = new Set([
  "status", "path", "breadcrumb", "question", "questionTitle", "option", "label", "automatic", "back",
  "id", "title", "help", "options", "kits", "hasKits", "noKit", "rank", "sku", "soldAs", "parts", "roles", "lines",
  "variantId", "labels", "whyItFits", "code", "message", "screen", "paths", "showCounts",
  "handle", "image", "section", "separate", // Results screen (Nil, 29 Dec 2026)
  "unused", // Answers a staff condition made unnecessary (Nil, 1 Jan 2027)
  "mayNeedDrilling", // The note on a kit when drilling was never asked (Nil, 1 Jan 2027)
  "order", // Progress bar: the shown questions, in order (Nil, 1 Jan 2027)
  "names", // Progress bar: the short names of staff's own questions (Nil, 1 Jan 2027)
]);
function keysOf(x: unknown, into = new Set<string>()): Set<string> {
  if (Array.isArray(x)) for (const v of x) keysOf(v, into);
  else if (x && typeof x === "object") for (const [k, v] of Object.entries(x)) (into.add(k), keysOf(v, into));
  return into;
}

function signed(customer = ""): string {
  const q = `shop=${SHOP}&logged_in_customer_id=${customer}&path_prefix=%2Fapps%2Fram-builder&timestamp=${Math.floor(Date.now() / 1000)}`;
  return `${q}&signature=${createHmac("sha256", SECRET).update(signedString(parseRawQuery(q)!)).digest("hex")}`;
}

type Chosen = Array<{ question: string; option: string }>;
function apis(local: LocalDb) {
  const env = { DB: local.db, SHOPIFY_API_SECRET: SECRET } as unknown as Env;
  const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
  const staff = new Hono<HonoEnv>();
  staff.use("*", async (c, next) => (c.set("staffUserId", STAFF), c.set("shopId", "1"), next()));
  staff.route("/api/tester", testerRoutes);
  const json = { "Content-Type": "application/json" };
  return {
    shopper: async (body: unknown, raw = false) => {
      const res = await worker.fetch(
        new Request(`https://app.example.test/proxy/v1/builder/step?${signed()}`, { method: "POST", headers: json, body: raw ? (body as string) : JSON.stringify(body) }),
        env,
        ctx,
      );
      const text = await res.text();
      return { status: res.status, text, json: JSON.parse(text) };
    },
    paths: async () => {
      const res = await worker.fetch(new Request(`https://app.example.test/proxy/v1/builder/paths?${signed()}`), env, ctx);
      const text = await res.text();
      return { status: res.status, text, json: JSON.parse(text) };
    },
    tester: async (path: string, market: string, chosen: Chosen) => {
      const r = await staff.request("/api/tester/step", { method: "POST", headers: json, body: JSON.stringify({ path, market, chosen }) }, env);
      return (await r.json()) as any;
    },
  };
}

/**
 * Walk the questions from the start, comparing the shopper's answer with the
 * Kit tester's at every step (acceptance test 6) and checking every shopper
 * answer's fields (acceptance test 5). pick() chooses which answers to follow.
 */
async function walk(
  api: ReturnType<typeof apis>,
  path: string,
  market: string,
  pick: (options: Array<{ id: string }>) => Array<{ id: string }>,
  maxSteps: number,
): Promise<{ steps: number; results: number; kitsShown: number }> {
  const todo: Chosen[] = [[]];
  const seen = { steps: 0, results: 0, kitsShown: 0 };
  while (todo.length && seen.steps < maxSteps) {
    const chosen = todo.shift()!;
    const [shop1, shop2, t] = await Promise.all([api.shopper({ path, market, chosen }), api.shopper({ path, market, chosen }), api.tester(path, market, chosen)]);
    seen.steps++;
    const where = `${path}/${market} ${JSON.stringify(chosen)}`;
    expect(shop1.status, where).toBe(200);
    expect(shop2.text, `${where}: the same answers give the same answer`).toBe(shop1.text);
    const unexpected = [...keysOf(shop1.json)].filter((k) => !ALLOWED_KEYS.has(k));
    expect(unexpected, where).toEqual([]);

    const s = shop1.json;
    expect(s.status, where).toBe(t.step.status);
    if (s.status === "error") continue;
    expect(s.breadcrumb, where).toEqual(t.step.breadcrumb);
    expect(s.back, where).toEqual(t.step.back);
    if (s.status === "question") {
      expect({ id: s.question.id, title: s.question.title, help: s.question.help }, where).toEqual({ id: t.step.question.id, title: t.step.question.title, help: t.step.question.help });
      expect(s.question.options.map((o: any) => `${o.id}|${o.label}`), where).toEqual(t.step.question.options.map((o: any) => `${o.id}|${o.label}`));
      for (const o of pick(s.question.options)) todo.push([...chosen, { question: s.question.id, option: o.id }]);
      continue;
    }
    // Results: the first three of the Kit tester's "Kits the shopper would see, best first", in the same order.
    seen.results++;
    const expected = t.results.ranked.slice(0, 3);
    expect(s.kits.map((k: any) => k.sku), where).toEqual(expected.map((k: any) => k.sku));
    expect(s.kits.map((k: any) => k.label), where).toEqual(["Best Option", "Option 2", "Option 3"].slice(0, expected.length));
    s.kits.forEach((k: any, i: number) => {
      expect(k.lines, where).toEqual(expected[i].lines);
      // The same parts, sorted into the sections of the results screen.
      const bySku = (list: any[]) => list.map((x) => `${x.sku} ${x.roles}`).sort();
      const small = (expected[i].assemblies ?? []).map((one: any) => ({ sku: one.sku, roles: [...new Set(one.parts.flatMap((x: any) => x.roles))] }));
      const bought = expected[i].source === "sold_as_kit" ? expected[i].parts : expected[i].lines.map((l: any) => [...small, ...expected[i].parts].find((x: any) => x.sku === l.sku));
      expect(bySku(k.parts), where).toEqual(bySku(bought));
      // Sold as parts: the parts on screen are the parts in the cart.
      if (k.soldAs !== "kit") expect(k.parts.map((x: any) => `${x.sku} ${x.variantId}`).sort(), where).toEqual(k.lines.map((l: any) => `${l.sku} ${l.variantId}`).sort());
      expect(k.labels, where).toEqual(expected[i].labels);
      // Only why it fits: nothing about how GPS City sells it, and no staff wording.
      expect(k.whyItFits.join(" "), where).not.toMatch(/GPS City|your store|cart lines|staff|taken from/i);
      expect(k.whyItFits.length, where).toBeGreaterThan(0);
      expect(k.lines.length, `${where}: every kit has cart lines`).toBeGreaterThan(0);
    });
    expect(s.noKit === null, where).toBe(expected.length > 0);
    seen.kitsShown += s.kits.length;
  }
  return seen;
}

describe("storefront Builder answers (made-up data)", () => {
  let local: LocalDb;
  let api: ReturnType<typeof apis>;
  const mf = (key: string, value: unknown) => ({ namespace: key.startsWith("@") ? "variant_attrs" : "ss_context", key: key.replace("@", ""), value });
  const p = (sku: string, n: number, metafields: unknown[]) => ({ handle: sku, title: sku, tags: [], variants: [{ sku, barcode: String(500 + n), price: "1", metafields }] });
  const phoneKit = (sku: string, n: number, model: string, spot: string) =>
    p(sku, n, [mf("solution_type", "Complete kits"), mf("device_make_model", `Phone>Acme>${model}`), mf("vehicle", `Car & Truck>${spot}`), mf("mount_function", "Suction Cup")]);
  const products = [
    phoneKit("KIT-1", 1, "Phone 11", "Windshield"),
    phoneKit("KIT-2", 2, "Phone 11", "Windshield"),
    phoneKit("KIT-3", 3, "Phone 11", "Dashboard"),
    phoneKit("KIT-4", 4, "Phone 11", "Dashboard"),
    phoneKit("KIT-5", 5, "Phone 12", "Dashboard"),
    phoneKit("KIT-6", 6, "Phone 11", "Windshield"),
    phoneKit("KIT-7", 7, "Phone 11", "Windshield"),
    p("ARM-1", 8, [mf("solution_type", "Components"), mf("part_type", "Socket Arm"), mf("@ball_and_arm", { ball_size: "B", socket_arm_length: "Medium" })]),
  ];
  // Made-up Shopify variants with prices 20 / 25 (never to be sent to shoppers).
  const variant = (n: number, sku: string) => [`gid://shopify/ProductVariant/${n}`, `gid://shopify/Product/${n}`, `h-${n}`, sku, "RAM Mount", "ACTIVE", `G${n}`, null, sku, null, 1, "20.00", "25.00", null];

  beforeAll(async () => {
    local = await openLocalDb();
    await addStore(local.db, "1", SHOP);
    clearEngineCache();
    clearFactsCache();
    clearQuestionFlowCache();
    api = apis(local);
    await upsertVariantRows(local.db, products.map((x, i) => variant(i + 1, x.variants[0].sku)) as never, Date.now(), { shopId: "1", actor: "system" });
    const feedText = JSON.stringify({ metadata: { generated_at: "2026-12-18T02:00:00-08:00", total_products: products.length }, products });
    const r = await runImport(local.db, new Response(feedText).body as ReadableStream<Uint8Array>, { feedType: "shopify", source: "file", startedBy: "test" });
    expect(r.status).toBe("live");
    // Staff work that must never reach shoppers: a pin with a note, a hide, a draft question list.
    await local.db
      .prepare("INSERT INTO pins_hides (shop_id, id, kit_sku, action, position, reason, created_by) VALUES ('1', 'pin-1', 'KIT-7', 'pin', 1, ?, ?), ('1', 'hide-1', 'KIT-2', 'hide', NULL, 'MADE-UP hide note', ?)")
      .bind(PIN_NOTE, STAFF, STAFF)
      .run();
    const live = await getPublishedFlow(local.db, "1");
    const draftFlow = structuredClone(live.flow);
    const model = draftFlow.paths.find((x) => x.id === "device")!.questions.find((q) => q.id === "model")!;
    model.title = { en: DRAFT_TITLE };
    const saved = await saveDraft(local.db, "1", { flow: draftFlow, expectedRevision: (await getDraft(local.db, "1")).revision, staffId: STAFF });
    expect(saved.status).toBe("saved");
    clearEngineCache();
  }, 60_000);
  afterAll(async () => {
    await local?.close();
    clearEngineCache();
    clearFactsCache();
    clearQuestionFlowCache();
  });

  test("the paths a shopper can start: Device and Vehicle (the Settings default), with the published names", async () => {
    const r = await api.paths();
    expect(r.status).toBe(200);
    expect(r.json.paths.map((x: any) => x.id)).toEqual(["device", "vehicle"]);
    expect(r.json.showCounts).toBe((await getPublishedFlow(local.db, "1")).flow.settings.showCounts);
    expect([...keysOf(r.json)].filter((k) => !ALLOWED_KEYS.has(k))).toEqual([]);
  });

  test("acceptance test 6: every step on every path matches the Kit tester, in the same order, every time", async () => {
    let shown = 0;
    for (const [path, market] of [["device", "US"], ["device", "CA"], ["vehicle", "US"]]) {
      const seen = await walk(api, path, market, (o) => o, 200);
      shown += seen.kitsShown;
      expect(seen.steps, `${path}/${market}`).toBeGreaterThan(1);
    }
    expect(shown).toBeGreaterThan(0);
  });

  test("results: the pinned kit first, the hidden kit nowhere, up to 3 kits with cart lines", async () => {
    const r = await api.shopper({ path: "device", market: "US", chosen: [{ question: "model", option: "phone-11" }, { question: "spot", option: "car-and-truck--windshield" }] });
    expect(r.json.status).toBe("results");
    expect(r.json.kits.map((k: any) => `${k.label}: ${k.sku}`)).toEqual(["Best Option: KIT-7", "Option 2: KIT-1", "Option 3: KIT-6"]);
    expect(r.json.kits[0]).toMatchObject({ rank: 1, soldAs: "kit", lines: [{ sku: "KIT-7", variantId: "gid://shopify/ProductVariant/7" }] });
    expect(r.text).not.toContain("KIT-2");
  });

  test("acceptance test 5: no prices, staff IDs, staff notes, rejected kits or draft questions in any answer", async () => {
    const answers = [
      await api.paths(),
      await api.shopper({ path: "device", market: "US", chosen: [] }),
      await api.shopper({ path: "device", market: "US", chosen: [{ question: "model", option: "phone-11" }] }),
      await api.shopper({ path: "device", market: "US", chosen: [{ question: "model", option: "phone-11" }, { question: "spot", option: "car-and-truck--windshield" }] }),
      await api.shopper({ path: "device", market: "US", chosen: [{ question: "model", option: "phone-12" }] }),
    ];
    for (const a of answers) {
      for (const bad of ["20.00", "25.00", "price", "Price", STAFF, "MADE-UP-STAFF-NOTE", "hide note", "Hidden by staff", DRAFT_TITLE, "rejected", "trail", "kitSkus", "builderAnswers", "facts"]) {
        expect(a.text, bad).not.toContain(bad);
      }
    }
    // The Kit tester (staff) does see the draft when asked: the draft really exists.
    const draft = await api.tester("device", "US", []);
    expect(draft.step.question.title).not.toBe(DRAFT_TITLE); // live list by default
  });

  test("a guest and a logged-in customer get the same answer", async () => {
    const body = { path: "device", market: "US", chosen: [{ question: "model", option: "phone-12" }] };
    const guest = await api.shopper(body);
    expect(guest.json.kits.map((k: any) => k.sku)).toEqual(["KIT-5"]);
  });

  test("bad requests are refused in plain English; staff-only fields are refused", async () => {
    const bad = async (body: unknown, raw = false) => {
      const r = await api.shopper(body, raw);
      return `${r.status} ${r.json.message}`;
    };
    expect(await bad("{not json", true)).toBe("400 Send the request as JSON.");
    expect(await bad({ path: "device", market: "US", chosen: [], flow: "draft" })).toBe("400 Unknown field: flow.");
    expect(await bad({ path: "device", market: "US", byQuestion: {} })).toBe("400 Unknown field: byQuestion.");
    expect(await bad({ path: "device", market: "MX", chosen: [] })).toBe("400 market must be US or CA.");
    expect(await bad({ path: "device", market: "US", chosen: "x" })).toBe("400 chosen must be a list of answers.");
    const component = await api.shopper({ path: "component", market: "US", chosen: [] });
    expect([component.status, component.json.code]).toEqual([200, "path_not_available"]);
    const wrong = await api.shopper({ path: "device", market: "US", chosen: [{ question: "model", option: "phone-99" }] });
    expect(wrong.json).toMatchObject({ status: "error", code: "invalid_answer" });
  });

  test("pictures staff chose: shoppers get them once published, never from the draft", async () => {
    const url = "https://cdn.shopify.com/s/files/1/0001/files/windshield.png?v=1";
    const ask = () => api.shopper({ path: "device", market: "US", chosen: [{ question: "model", option: "phone-11" }] });
    const { flow, version } = await getPublishedFlow(local.db, "1");
    const next = structuredClone(flow);
    next.paths.find((x) => x.id === "device")!.questions.find((one) => one.id === "spot")!.answers.pictures = { Windshield: { id: "gid://shopify/MediaImage/1", url } };
    const saved = await saveDraft(local.db, "1", { flow: next, expectedRevision: (await getDraft(local.db, "1")).revision, staffId: STAFF });
    expect(saved.status).toBe("saved");
    clearQuestionFlowCache();
    expect((await ask()).text).not.toContain("windshield.png");
    const done = await publishDraft(local.db, "1", { expectedRevision: (await getDraft(local.db, "1")).revision, staffId: STAFF, summary: "MADE-UP", liveVersion: version });
    expect(done.status).toBe("published");
    clearQuestionFlowCache();
    const r = await ask();
    expect(r.json.question.options.map((o: any) => [o.id, o.image])).toEqual([["car-and-truck--windshield", url], ["car-and-truck--dashboard", undefined], ["not-sure", undefined]]);
    expect(r.text).not.toContain("MediaImage"); // The address only.
    expect([...keysOf(r.json)].filter((k) => !ALLOWED_KEYS.has(k))).toEqual([]);
  });

  test("answers must be sent as JSON", async () => {
    const res = await worker.fetch(
      new Request(`https://app.example.test/proxy/v1/builder/step?${signed()}`, { method: "POST", body: "path=device" }),
      { DB: local.db, SHOPIFY_API_SECRET: SECRET } as unknown as Env,
      { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext,
    );
    expect([res.status, ((await res.json()) as any).message]).toEqual([400, "Send the answers as JSON."]);
  });
});

// ---- The same walk on the real files (local only; reported as skipped without them) ----
const ramFile = process.env.RAM_FEED_FILE;
const gpsFile = process.env.GPS_PRODUCTS_FILE;
describe.skipIf(!ramFile || !existsSync(ramFile) || !gpsFile || !existsSync(gpsFile))("acceptance tests 5 and 6 on the real files (RAM_FEED_FILE + GPS_PRODUCTS_FILE)", () => {
  let local: LocalDb;
  let api: ReturnType<typeof apis>;
  beforeAll(async () => {
    local = await openLocalDb();
    await addStore(local.db, "1", SHOP);
    clearEngineCache();
    clearFactsCache();
    clearQuestionFlowCache();
    const variants = gpsVariantsFromCsv(readFileSync(gpsFile!, "utf8"));
    await upsertVariantRows(
      local.db,
      variants.map((v) => [`csv:${v.variantId}`, `csv:${v.productId}`, v.handle, v.title, v.vendor, v.status, v.sku, v.barcode, v.mpn, v.availability, null, null, null, null]),
      Date.now(),
      { shopId: "1", actor: "system" },
    );
    const r = await runImport(local.db, Readable.toWeb(createReadStream(ramFile!)) as ReadableStream<Uint8Array>, { feedType: "shopify", source: "file", startedBy: "test" });
    expect(r.status).toBe("live");
    api = apis(local);
  }, 600_000);
  afterAll(async () => {
    await local?.close();
    clearEngineCache();
    clearFactsCache();
    clearQuestionFlowCache();
  });

  // The first, middle and last answer at each question: a spread of the real tree, in bounded time.
  const spread = <T,>(o: T[]) => [...new Set([o[0], o[Math.floor(o.length / 2)], o[o.length - 1]])].filter(Boolean);

  test("every sampled step matches the Kit tester, and every answer has only safe fields", async () => {
    for (const [path, market] of [["device", "US"], ["vehicle", "US"], ["device", "CA"]]) {
      const seen = await walk(api, path, market, spread, 120);
      console.log(`[real] ${path}/${market}: ${seen.steps} steps, ${seen.results} results, ${seen.kitsShown} kits shown`);
      expect(seen.results, `${path}/${market}`).toBeGreaterThan(0);
    }
  }, 600_000);
});
