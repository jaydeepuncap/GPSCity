import { createHmac } from "node:crypto";
import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { Env, HonoEnv } from "../env";
import worker from "../index";
import { parseRawQuery, signedString } from "../lib/app-proxy";
import { openLocalDb, type LocalDb } from "../test-support/local-db";
import { runImport } from "../import/run";
import { upsertVariantRows } from "../matching/bulk";
import { clearEngineCache, ENGINE_SETTINGS_KEY } from "../builder/engine-data";
import { clearFactsCache } from "../builder/question-facts-data";
import { clearQuestionFlowCache } from "../builder/question-flow-store";
import { testerRoutes } from "./tester";

// P9 "See other options" through the database, the storefront door and the Kit
// tester, with MADE-UP data. The rules themselves are tested in engine/swap.test.ts
// (acceptance test 7).

const SECRET = "made-up-client-secret";
const SHOP = "made-up-store.myshopify.com";
const mf = (key: string, value: unknown) => ({ namespace: key.startsWith("@") ? "variant_attrs" : "ss_context", key: key.replace("@", ""), value });
const p = (sku: string, n: number, metafields: unknown[]) => ({ handle: sku, title: sku, tags: [], variants: [{ sku, barcode: String(700 + n), price: "1", metafields }] });
const ball = (size: string, length?: string) => mf("@ball_and_arm", length ? { ball_size: size, socket_arm_length: length } : { ball_size: size });
const products = [
  p("KIT-1", 1, [mf("solution_type", "Complete kits"), mf("device_make_model", "Phone>Acme>Phone 11"), mf("vehicle", "Car & Truck>Windshield"), mf("mount_function", "Suction Cup"), mf("components", { "HOLDER-1": 1, "ARM-1": 2, "BASE-1": 3 })]),
  p("HOLDER-1", 2, [mf("solution_type", "Holders"), mf("device_make_model", "Phone>Acme>Phone 11"), ball("B")]),
  p("ARM-1", 3, [mf("solution_type", "Components"), mf("part_type", "Socket Arm"), ball("B", "Short")]),
  p("BASE-1", 4, [mf("solution_type", "Components"), mf("part_type", "Base"), ball("B"), mf("vehicle", "Car & Truck>Windshield"), mf("mount_function", "Suction Cup")]),
  p("ARM-2", 5, [mf("solution_type", "Components"), mf("part_type", "Socket Arm"), ball("B", "Long")]),
  p("ARM-3", 6, [mf("solution_type", "Components"), mf("part_type", "Socket Arm"), ball("B", "Medium")]),
  p("ARM-C", 7, [mf("solution_type", "Components"), mf("part_type", "Socket Arm"), ball("C", "Medium")]),
];
const variant = (n: number, sku: string) => [`gid://shopify/ProductVariant/${n}`, `gid://shopify/Product/${n}`, `h-${n}`, sku, "RAM Mount", "ACTIVE", `G${n}`, null, sku, null, 1, "30.00", null, null];

function signed(): string {
  const q = `shop=${SHOP}&logged_in_customer_id=&path_prefix=%2Fapps%2Fram-builder&timestamp=${Math.floor(Date.now() / 1000)}`;
  return `${q}&signature=${createHmac("sha256", SECRET).update(signedString(parseRawQuery(q)!)).digest("hex")}`;
}

describe("See other options (made-up data)", () => {
  let local: LocalDb;
  let env: Env;
  const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
  const json = { "Content-Type": "application/json" };
  let chosen: Array<{ question: string; option: string }> = [];
  const staff = new Hono<HonoEnv>();
  staff.use("*", async (c, next) => (c.set("staffUserId", "staff-1"), next()));
  staff.route("/api/tester", testerRoutes);

  const shopper = async (path: string, body: unknown) => {
    const res = await worker.fetch(new Request(`https://app.example.test/proxy/v1/builder/${path}?${signed()}`, { method: "POST", headers: json, body: JSON.stringify(body) }), env, ctx);
    const text = await res.text();
    return { status: res.status, text, json: JSON.parse(text) };
  };
  const tester = async (body: unknown) => {
    const r = await staff.request("/api/tester/options", { method: "POST", headers: json, body: JSON.stringify(body) }, env);
    return { status: r.status, json: (await r.json()) as any };
  };
  const save = async (value: { otherOptions?: boolean; assembledKits?: "off" | "tester_only" | "live" }) => {
    await local.db
      .prepare("INSERT INTO settings (key, value_json, updated_by, updated_at) VALUES (?, ?, 'test', 0) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json")
      .bind(ENGINE_SETTINGS_KEY, JSON.stringify(value))
      .run();
    clearEngineCache();
    clearFactsCache();
  };
  const ask = (over: Record<string, unknown> = {}) => ({ path: "device", market: "US", chosen, kit: "KIT-1", part: "ARM-1", ...over });

  beforeAll(async () => {
    local = await openLocalDb();
    clearEngineCache();
    clearFactsCache();
    clearQuestionFlowCache();
    env = { DB: local.db, SHOPIFY_API_SECRET: SECRET, ALLOWED_SHOP_DOMAIN: SHOP } as unknown as Env;
    await upsertVariantRows(local.db, products.map((x, i) => variant(i + 1, x.variants[0].sku)) as never, Date.now());
    const feedText = JSON.stringify({ metadata: { generated_at: "2026-12-18T02:00:00-08:00", total_products: products.length }, products });
    const r = await runImport(local.db, new Response(feedText).body as ReadableStream<Uint8Array>, { feedType: "shopify", source: "file", startedBy: "test" });
    expect(r.status).toBe("live");
    // Answer the questions (first answer each time) until the results.
    for (let i = 0; i < 10; i++) {
      const s = await shopper("step", { path: "device", market: "US", chosen });
      if (s.json.status !== "question") {
        expect(s.json.kits.map((k: any) => k.sku)).toEqual(["KIT-1"]);
        break;
      }
      chosen = [...chosen, { question: s.json.question.id, option: s.json.question.options[0].id }];
    }
  }, 60_000);
  afterAll(async () => {
    await local?.close();
    clearEngineCache();
    clearFactsCache();
    clearQuestionFlowCache();
  });

  test("off (the default): shoppers are told 'not available yet'; staff can preview", async () => {
    const s = await shopper("options", ask());
    expect(s.json).toEqual({ status: "unavailable", message: "Other options aren't available yet." });
    const t = await tester(ask());
    expect(t.json).toMatchObject({ available: true, shoppersSeeThem: false, kit: { sku: "KIT-1" }, replaces: "ARM-1", role: "arm", refused: null, found: 2 });
    expect(t.json.options.map((o: any) => o.sku)).toEqual(["ARM-3", "ARM-2"]); // the standard (medium) arm first; never the C-ball arm
  });

  test("shown to shoppers: the same options, in the same order, with safe fields only", async () => {
    await save({ otherOptions: true });
    const s = await shopper("options", ask());
    const t = await tester(ask());
    expect(s.json.status).toBe("options");
    expect(s.json.options.map((o: any) => o.sku)).toEqual(t.json.options.map((o: any) => o.sku));
    expect(s.json.options[0]).toEqual({
      sku: "ARM-3",
      title: "ARM-3",
      roles: ["arm"],
      lines: [
        { sku: "HOLDER-1", variantId: "gid://shopify/ProductVariant/2" },
        { sku: "ARM-3", variantId: "gid://shopify/ProductVariant/6" },
        { sku: "BASE-1", variantId: "gid://shopify/ProductVariant/4" },
      ],
      labels: [],
      whyItFits: [
        "Holder HOLDER-1 and arm ARM-3 are both B ball size.",
        "Arm ARM-3 and base BASE-1 are both B ball size.",
        "Replaces arm ARM-1; every join above is proven by a connection rule.",
      ],
    });
    expect(s.json.message).toBeNull();
    for (const bad of ["30.00", "price", "facts", "found", "staff-1", "ARM-C"]) expect(s.text, bad).not.toContain(bad);
    expect((await shopper("options", ask())).text).toBe(s.text); // the same every time
  });

  test("other parts of the kit: base and holder", async () => {
    const base = await shopper("options", ask({ part: "BASE-1" }));
    expect(base.json).toMatchObject({ status: "options", replaces: "BASE-1", options: [], message: "No other part GPS City sells is proven to fit in place of BASE-1." });
  });

  test("only kits the shopper was shown, and only their parts", async () => {
    expect((await shopper("options", ask({ kit: "KIT-OTHER" }))).json).toEqual({ status: "error", code: "kit_not_shown", message: "That kit isn't one of your results." });
    expect((await shopper("options", ask({ part: "ARM-9" }))).json).toMatchObject({ status: "options", options: [], message: "ARM-9 isn't part of this kit." });
    expect((await shopper("options", ask({ chosen: [{ question: "model", option: "phone-99" }] }))).json.code).toBe("not_results");
  });

  test("its own setting: the assembled kits setting doesn't switch it on or off; staff can always preview", async () => {
    const paths = async () => ((await (await worker.fetch(new Request(`https://app.example.test/proxy/v1/builder/paths?${signed()}`), env, ctx)).json()) as any).otherOptions;
    for (const assembledKits of ["off", "tester_only", "live"] as const) {
      await save({ assembledKits, otherOptions: false });
      expect((await shopper("options", ask())).json.status, assembledKits).toBe("unavailable");
      expect(await paths()).toBe(false);
      expect((await tester(ask())).json, assembledKits).toMatchObject({ available: true, shoppersSeeThem: false, found: 2 });
      await save({ assembledKits, otherOptions: true });
      expect((await shopper("options", ask())).json, assembledKits).toMatchObject({ status: "options", options: [{ sku: "ARM-3" }, { sku: "ARM-2" }] });
      expect(await paths()).toBe(true);
      expect((await tester(ask())).json.shoppersSeeThem).toBe(true);
    }
    await save({});
  });

  test("bad requests are refused in plain English", async () => {
    expect((await shopper("options", ask({ kit: undefined }))).json.message).toBe("Say which kit (kit) and which of its parts (part).");
    expect((await shopper("options", { ...ask(), price: 1 })).json.message).toBe("Unknown field: price.");
    expect((await tester({ ...ask(), flow: "draft" })).json.message).toBe("Other options use the published question list and chosen answers.");
  });
});
