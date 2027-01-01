import { createHmac } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import type { Env } from "../env";
import worker from "../index";
import { parseRawQuery, signedString } from "../lib/app-proxy";
import { openLocalDb, type LocalDb } from "../test-support/local-db";
import { runImport } from "../import/run";
import { upsertVariantRows } from "../matching/bulk";
import { clearEngineCache, ENGINE_SETTINGS_KEY } from "../builder/engine-data";
import { clearFactsCache } from "../builder/question-facts-data";
import { clearQuestionFlowCache, getDraft, getPublishedFlow, publishDraft, saveDraft } from "../builder/question-flow-store";
import { clearPartSearchCache } from "../builder/part-search-data";
import type { FlowQuestion } from "../../engine/questions/flow";
import type { LiveVariant } from "../builder/cart-check";
import { cartDeps } from "./proxy";

// P11 / acceptance test 12: check before add to cart, through the storefront
// door and the database, with MADE-UP data. Shopify's live answer is simulated.

const SECRET = "made-up-client-secret";
const SHOP = "made-up-store.myshopify.com";
const mf = (key: string, value: unknown) => ({ namespace: key.startsWith("@") ? "variant_attrs" : "ss_context", key: key.replace("@", ""), value });
const p = (sku: string, n: number, metafields: unknown[]) => ({ handle: sku, title: sku, tags: [], variants: [{ sku, barcode: String(800 + n), price: "1", metafields }] });
const ball = (size: string, length?: string) => mf("@ball_and_arm", length ? { ball_size: size, socket_arm_length: length } : { ball_size: size });
const kitFor = (sku: string, n: number, parts: string[], device = "Phone>Acme>Phone 11") =>
  p(sku, n, [mf("solution_type", "Complete kits"), mf("device_make_model", device), mf("vehicle", "Car & Truck>Windshield"), mf("mount_function", "Suction Cup"), mf("components", Object.fromEntries(parts.map((x, i) => [x, i])))]);
const arm = (sku: string, n: number, size: string, length: string) => p(sku, n, [mf("solution_type", "Components"), mf("part_type", "Socket Arm"), ball(size, length)]);
const products = [
  kitFor("KIT-1", 1, ["HOLDER-1", "ARM-1", "BASE-1"]),
  p("HOLDER-1", 2, [mf("solution_type", "Holders"), mf("device_make_model", "Phone>Acme>Phone 11"), ball("B")]),
  arm("ARM-1", 3, "B", "Short"),
  p("BASE-1", 4, [mf("solution_type", "Components"), mf("part_type", "Base"), ball("B"), mf("vehicle", "Car & Truck>Windshield"), mf("mount_function", "Suction Cup")]),
  arm("ARM-2", 5, "B", "Long"),
  arm("ARM-3", 6, "B", "Medium"),
  arm("ARM-C", 7, "C", "Medium"),
  kitFor("KIT-2", 8, ["HOLDER-2", "ARM-2", "BASE-1"]), // not sold as one product: sold as its parts
  arm("ARM-NOTSOLD", 9, "B", "Medium"),
  p("HOLDER-2", 10, [mf("solution_type", "Holders"), mf("device_make_model", "Phone>Acme>Phone 11"), ball("B")]),
  kitFor("KIT-3", 11, ["HOLDER-3", "ARM-3", "BASE-1", "KIT-3B"], "Tablet>Acme>Tab 1"), // holds a kit that isn't sold: BASE-1 twice
  p("KIT-3B", 12, [mf("solution_type", "Complete kits"), mf("components", { "BASE-1": 0, "ARM-2": 1 })]),
  p("HOLDER-3", 13, [mf("solution_type", "Holders"), mf("device_make_model", "Tablet>Acme>Tab 1"), ball("B")]),
];
const linked = ["KIT-1", "HOLDER-1", "ARM-1", "BASE-1", "ARM-2", "ARM-3", "ARM-C", "HOLDER-2", "HOLDER-3"];
const gid = (sku: string) => `gid://shopify/ProductVariant/${products.findIndex((x) => x.variants[0].sku === sku) + 1}`;
const variant = (sku: string) => [gid(sku), gid(sku).replace("ProductVariant", "Product"), `h-${sku}`, sku, "RAM Mount", "ACTIVE", `G-${sku}`, null, sku, null, 1, "30.00", null, null];

function signed(): string {
  const q = `shop=${SHOP}&logged_in_customer_id=&path_prefix=%2Fapps%2Fram-builder&timestamp=${Math.floor(Date.now() / 1000)}`;
  return `${q}&signature=${createHmac("sha256", SECRET).update(signedString(parseRawQuery(q)!)).digest("hex")}`;
}

describe("check before add to cart (made-up data)", () => {
  let local: LocalDb;
  let env: Env;
  let chosen: Array<{ question: string; option: string }> = [];
  const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
  /** What the simulated Shopify says; anything not listed is for sale. Each call is recorded. */
  let liveNow: Record<string, Partial<LiveVariant>> = {};
  let liveCalls: string[][] = [];
  let shopifyDown = false;
  const realLive = cartDeps.live;

  const post = async (path: string, body: unknown) => {
    const res = await worker.fetch(
      new Request(`https://app.example.test/proxy/v1/${path}?${signed()}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
      env,
      ctx,
    );
    const text = await res.text();
    return { status: res.status, text, json: JSON.parse(text) };
  };
  const check = (body: Record<string, unknown>) => post("cart/check", body);
  const kit = (over: Record<string, unknown> = {}) => ({ kind: "kit", path: "device", market: "US", chosen, kit: "KIT-1", ...over });
  const setAssembled = async (mode: string) => {
    await local.db
      .prepare("INSERT INTO settings (shop_id, key, value_json, updated_by, updated_at) VALUES ('1', ?, ?, 'test', 0) ON CONFLICT(shop_id, key) DO UPDATE SET value_json = excluded.value_json")
      .bind(ENGINE_SETTINGS_KEY, JSON.stringify({ assembledKits: mode }))
      .run();
    clearEngineCache();
    clearFactsCache();
    clearPartSearchCache();
  };

  beforeAll(async () => {
    local = await openLocalDb();
    clearEngineCache();
    clearFactsCache();
    clearQuestionFlowCache();
    clearPartSearchCache();
    env = { DB: local.db, SHOPIFY_API_SECRET: SECRET } as unknown as Env;
    await local.db.prepare("INSERT INTO shops (id, domain, access_token) VALUES ('1', ?, 'v1:made-up')").bind(SHOP).run();
    await upsertVariantRows(local.db, linked.map(variant) as never, Date.now(), { shopId: "1", actor: "system" });
    const feedText = JSON.stringify({ metadata: { generated_at: "2026-12-18T02:00:00-08:00", total_products: products.length }, products });
    expect((await runImport(local.db, new Response(feedText).body as ReadableStream<Uint8Array>, { feedType: "shopify", source: "file", startedBy: "test" })).status).toBe("live");
    cartDeps.live = () => async (ids) => {
      liveCalls.push(ids);
      if (shopifyDown) throw new Error("made-up network failure");
      return new Map(ids.map((id) => [id, { exists: true, active: true, availableForSale: true, ...liveNow[id] }]));
    };
    for (let i = 0; i < 10; i++) {
      const s = await post("builder/step", { path: "device", market: "US", chosen });
      if (s.json.status !== "question") {
        expect(s.json.kits.map((k: any) => k.sku)).toEqual(["KIT-1", "KIT-2"]);
        break;
      }
      chosen = [...chosen, { question: s.json.question.id, option: s.json.question.options[0].id }];
    }
  }, 60_000);
  afterEach(() => {
    liveNow = {};
    liveCalls = [];
    shopifyDown = false;
  });
  afterAll(async () => {
    cartDeps.live = realLive;
    await local?.close();
    clearEngineCache();
    clearFactsCache();
    clearQuestionFlowCache();
    clearPartSearchCache();
  });

  test("a kit sold as one product: one plain cart line with the hidden _kit label; Shopify asked once, live", async () => {
    const r = await check(kit({ quantity: 2 }));
    expect(r.json).toEqual({ ok: true, lines: [{ id: 1, variantId: gid("KIT-1"), sku: "KIT-1", quantity: 2, properties: { _kit: "KIT-1" } }] });
    expect(liveCalls).toEqual([[gid("KIT-1")]]);
  });

  test("a kit sold as its parts: one line per part, all with the same _kit label", async () => {
    const r = await check(kit({ kit: "KIT-2" }));
    expect(r.json.ok).toBe(true);
    expect(r.json.lines.map((l: any) => `${l.sku} ×${l.quantity} ${l.properties._kit}`)).toEqual(["HOLDER-2 ×1 KIT-2", "ARM-2 ×1 KIT-2", "BASE-1 ×1 KIT-2"]);
    expect(liveCalls).toHaveLength(1);
    // A hidden id shared by its lines, new for every kit added.
    const ids = (x: any) => [...new Set(x.json.lines.map((l: any) => l.properties._kit_id))];
    expect(ids(r)).toEqual([expect.stringMatching(/^[0-9a-f]{8}$/)]);
    expect(ids(await check(kit({ kit: "KIT-2" })))).not.toEqual(ids(r));
  });

  test("a kit sold as one product, with a part left out: the other parts, one line each", async () => {
    const r = await check(kit({ without: ["ARM-1"] }));
    expect(r.json.lines.map((l: any) => [l.sku, l.variantId, l.quantity, l.properties._kit])).toEqual([
      ["HOLDER-1", gid("HOLDER-1"), 1, "KIT-1 without ARM-1"],
      ["BASE-1", gid("BASE-1"), 1, "KIT-1 without ARM-1"],
    ]);
    expect(liveCalls).toEqual([[gid("HOLDER-1"), gid("BASE-1")]]);
    // A part the shopper left out may be sold out; the ones they buy may not.
    liveNow = { [gid("ARM-1")]: { availableForSale: false } };
    expect((await check(kit({ without: ["ARM-1"] }))).json.ok).toBe(true);
    expect((await check(kit({ without: ["BASE-1"] }))).json.message).toBe("ARM-1 is sold out. Nothing was added to your cart.");
  });

  test("a kit sold as its parts, with parts left out", async () => {
    const r = await check(kit({ kit: "KIT-2", without: ["HOLDER-2", "HOLDER-2", "ARM-2"] }));
    expect(r.json.lines).toEqual([{ id: 4, variantId: gid("BASE-1"), sku: "BASE-1", quantity: 1, properties: { _kit: "KIT-2 without HOLDER-2, ARM-2" } }]);
  });

  test("a part that is in the kit twice: one line with quantity 2, and it can be left out", async () => {
    const other = [{ question: "device_type", option: "tablet" }];
    const lines = async (over: object) => (await check(kit({ kit: "KIT-3", chosen: other, ...over }))).json.lines?.map((l: any) => `${l.sku} ×${l.quantity}`);
    expect(await lines({})).toEqual(["HOLDER-3 ×1", "ARM-3 ×1", "BASE-1 ×2", "ARM-2 ×1"]);
    expect(await lines({ without: ["BASE-1"] })).toEqual(["HOLDER-3 ×1", "ARM-3 ×1", "ARM-2 ×1"]);
    liveNow = { [gid("BASE-1")]: { availableForSale: false } };
    expect((await check(kit({ kit: "KIT-3", chosen: other }))).json.message).toBe("BASE-1 is sold out. Nothing was added to your cart.");
  });

  test("left out: only parts of that kit, and never all of them", async () => {
    const message = async (without: unknown) => (await check(kit({ without }))).json.message;
    expect(await message(["ARM-2"])).toContain("no longer offered");
    expect(await message(["ARM-1", "ARM-2"])).toContain("no longer offered");
    expect(await message(["HOLDER-1", "ARM-1", "BASE-1"])).toBe("Tick at least one part.");
    for (const odd of ["ARM-1", [1], [""], Array(31).fill("ARM-1")]) expect(await message(odd)).toBe("without must be a list of part numbers.");
    expect(liveCalls).toEqual([]);
  });

  test("a kit whose parts can't be sold separately: nothing may be left out", async () => {
    await local.db.prepare("UPDATE shopify_products SET availability = 'discontinued' WHERE handle = 'h-ARM-1'").run();
    clearEngineCache();
    clearFactsCache();
    expect((await check(kit())).json.ok).toBe(true);
    expect((await check(kit({ without: ["BASE-1"] }))).json.message).toContain("no longer offered");
    await local.db.prepare("UPDATE shopify_products SET availability = NULL WHERE handle = 'h-ARM-1'").run();
    clearEngineCache();
    clearFactsCache();
  });

  test("acceptance test 12: one part sold out → named, and no partial kit", async () => {
    liveNow = { [gid("ARM-2")]: { availableForSale: false } };
    const r = await check(kit({ kit: "KIT-2" }));
    expect(r.json).toEqual({ ok: false, problems: [{ sku: "ARM-2", reason: "ARM-2 is sold out." }], message: "ARM-2 is sold out. Nothing was added to your cart." });
    expect(r.text).not.toContain('"lines"');
  });

  test("a product made Draft (or deleted) in Shopify since the last update: 'no longer sold'", async () => {
    liveNow = { [gid("HOLDER-2")]: { active: false }, [gid("BASE-1")]: { exists: false } };
    const r = await check(kit({ kit: "KIT-2" }));
    expect(r.json.problems).toEqual([
      { sku: "HOLDER-2", reason: "HOLDER-2 is no longer sold." },
      { sku: "BASE-1", reason: "BASE-1 is no longer sold." },
    ]);
  });

  test("the kit is worked out again from the answers: a kit not offered for them is refused; the browser can't send lines", async () => {
    const r = await check(kit({ kit: "KIT-9" }));
    expect(r.json).toEqual({
      ok: false,
      problems: [{ sku: "KIT-9", reason: "This is no longer offered for these answers. Please look at your results again." }],
      message: "This is no longer offered for these answers. Please look at your results again.",
    });
    expect((await check({ ...kit(), lines: [{ variantId: gid("ARM-C") }] })).json.message).toBe("Unknown field: lines.");
    expect(liveCalls).toEqual([]); // nothing to ask Shopify about
  });

  test("staff publish a condition while a shopper is choosing: the answer that isn't asked any more doesn't block the cart", async () => {
    const older = [...chosen, { question: "drilling", option: "no" }];
    expect((await check(kit({ chosen: older }))).json.ok).toBe(false); // Not asked, but not by a condition: as before.
    const flow = structuredClone((await getPublishedFlow(local.db, "1")).flow);
    flow.paths.find((x) => x.id === "device")!.questions.find((q) => q.id === "drilling")!.when = { mode: "skip", lines: [[{ question: "device_type", answers: ["Phone"] }]] };
    const saved = await saveDraft(local.db, "1", { flow, expectedRevision: (await getDraft(local.db, "1")).revision, staffId: "staff" });
    expect(saved.status).toBe("saved");
    const live = await publishDraft(local.db, "1", { expectedRevision: (await getDraft(local.db, "1")).revision, staffId: "staff", summary: "MADE-UP", liveVersion: (await getPublishedFlow(local.db, "1")).version });
    expect(live.status).toBe("published");
    clearQuestionFlowCache();
    const r = await check(kit({ chosen: older }));
    expect(r.json.ok).toBe(true);
    expect(r.json).toEqual({ ...(await check(kit())).json, lines: expect.anything() });
    const s = await post("builder/step", { path: "device", market: "US", chosen: older });
    expect([s.json.status, s.json.unused, s.json.order.includes("drilling")]).toEqual(["results", [{ question: "drilling", questionTitle: "Is drilling OK?" }], false]);
    expect(s.json.kits.map((k: any) => [k.sku, k.mayNeedDrilling])).toEqual([["KIT-1", undefined], ["KIT-2", undefined]]); // RAM: these go on without.
  });

  test("a question of staff's own: every kit it keeps is shown and can be bought, and a link stays good after staff remove it", async () => {
    const publish = async (stopAt: number, change: (qs: FlowQuestion[]) => void) => {
      const flow = structuredClone((await getPublishedFlow(local.db, "1")).flow);
      flow.settings.stopAtKits = stopAt;
      change(flow.paths.find((x) => x.id === "device")!.questions);
      const saved = await saveDraft(local.db, "1", { flow, expectedRevision: (await getDraft(local.db, "1")).revision, staffId: "staff" });
      expect(saved.status).toBe("saved");
      expect((await publishDraft(local.db, "1", { expectedRevision: (await getDraft(local.db, "1")).revision, staffId: "staff", summary: "MADE-UP", liveVersion: (await getPublishedFlow(local.db, "1")).version })).status).toBe("published");
      clearQuestionFlowCache();
    };
    const asked = [{ question: "device_type", option: "phone" }];
    const step = async (given: typeof asked) => (await post("builder/step", { path: "device", market: "US", chosen: given })).json;
    const before = (await getPublishedFlow(local.db, "1")).flow.settings.stopAtKits;
    await publish(0, () => {}); // So few kits here: otherwise nothing is asked at all.
    const plain = await step(asked);
    await publish(0, (qs) => {
      const at = qs.findIndex((q) => q.id === "model") + 1;
      qs.splice(at, 0, {
        id: "q_length", uses: "own", shown: true, title: { en: "How long an arm?" }, autoSelect: true, notSure: true, notSureLabel: { en: "Not sure / show all" },
        answers: { sort: "pinned_then_count", pinned: [], hidden: [], labels: {} },
        own: { name: { en: "Arm" }, detail: "arm", answers: [{ id: "a_short1", label: { en: "Short arm" }, keeps: ["Short"] }, { id: "a_long01", label: { en: "Long arm" }, keeps: ["Long"] }] },
      });
    });
    const s = await step(asked);
    expect([s.question.id, s.question.options.map((o: any) => o.label), s.names]).toEqual(["q_length", ["Short arm", "Long arm", "Not sure / show all"], { q_length: "Arm" }]);
    for (const [option, sku] of [["a_short1", "KIT-1"], ["a_long01", "KIT-2"]]) {
      const given = [...asked, { question: "q_length", option }];
      const r = await step(given);
      expect([r.status, r.kits.map((k: any) => k.sku)]).toEqual(["results", [sku]]);
      expect((await check(kit({ chosen: given, kit: sku }))).json.ok).toBe(true);
      expect((await check(kit({ chosen: given, kit: sku === "KIT-1" ? "KIT-2" : "KIT-1" }))).json.ok).toBe(false); // Not one of the kits they were shown.
    }
    await publish(0, (qs) => void qs.splice(qs.findIndex((q) => q.id === "q_length"), 1));
    const old = [...asked, { question: "q_length", option: "a_long01" }];
    const after = await step(old);
    expect(after.unused).toEqual([{ question: "q_length", questionTitle: "" }]);
    expect({ ...after, unused: undefined }).toEqual({ ...plain, unused: undefined });
    expect((await check(kit({ chosen: old, kit: "KIT-2" }))).json.ok).toBe(true);
    await publish(before, () => {});
  });

  test("a swapped kit: only while other options are shown to shoppers, and only a real option", async () => {
    const swap = { kind: "swap", path: "device", market: "US", chosen, kit: "KIT-1", part: "ARM-1", replacement: "ARM-3" };
    expect((await check(swap)).json.message).toBe("Other options aren't available yet.");
    await setAssembled("live");
    const r = await check(swap);
    expect(r.json.lines.map((l: any) => l.sku)).toEqual(["HOLDER-1", "ARM-3", "BASE-1"]);
    expect(r.json.lines[0].properties).toEqual({ _kit: "KIT-1 with ARM-3 instead of ARM-1", _kit_id: expect.stringMatching(/^[0-9a-f]{8}$/) });
    expect((await check({ ...swap, replacement: "ARM-C" })).json.problems[0].sku).toBe("ARM-C"); // doesn't connect: never an option
    await setAssembled("tester_only");
  });

  test("a part from search: one line without a _kit label; Call us rules as in search", async () => {
    expect((await check({ kind: "part", sku: "ARM-3" })).json).toEqual({ ok: true, lines: [{ id: 6, variantId: gid("ARM-3"), sku: "ARM-3", quantity: 1 }] });
    expect((await check({ kind: "part", sku: "ARM-NOTSOLD" })).json.message).toBe("ARM-NOTSOLD isn't sold online. Please contact us.");
    expect((await check({ kind: "part", sku: "ZZZ-1" })).json.message).toBe("ZZZ-1 isn't a part number we know. Please contact us.");
  });

  test("Shopify can't be asked: 'try again', nothing added unchecked", async () => {
    shopifyDown = true;
    const r = await check(kit());
    expect([r.status, r.json]).toEqual([503, { ok: false, problems: [], message: "We couldn't check the stock just now. Please try again.", retry: true }]);
  });

  test("the store isn't connected: 'try again'", async () => {
    await local.db.prepare("UPDATE shops SET is_active = 0").run();
    const r = await check(kit());
    expect([r.status, r.json.retry]).toEqual([503, true]);
    await local.db.prepare("UPDATE shops SET is_active = 1").run();
  });

  test("bad requests are refused in plain English", async () => {
    const bad = async (body: unknown) => (await check(body as Record<string, unknown>)).json.message;
    expect(await bad({ kind: "everything" })).toBe('kind must be "kit", "swap" or "part".');
    for (const odd of ["toString", "constructor", "__proto__", "hasOwnProperty"]) expect(await bad({ kind: odd })).toBe('kind must be "kit", "swap" or "part".'); // security fix
    expect(await bad({ kind: 1 })).toBe('kind must be "kit", "swap" or "part".');
    expect(await bad(kit({ quantity: 11 }))).toBe("quantity must be a whole number from 1 to 10.");
    expect(await bad(kit({ quantity: 1.5 }))).toBe("quantity must be a whole number from 1 to 10.");
    expect(await bad(kit({ kit: "" }))).toBe("Say which kit (kit).");
    expect(await bad({ kind: "swap", path: "device", market: "US", chosen, kit: "KIT-1" })).toBe("Say which part is swapped (part) and for what (replacement).");
    expect(await bad({ kind: "part", sku: "ARM-3", price: 1 })).toBe("Unknown field: price.");
  });
});
