import { createHmac } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { Env } from "../env";
import worker from "../index";
import { parseRawQuery, signedString } from "../lib/app-proxy";
import { openLocalDb, type LocalDb } from "../test-support/local-db";
import { runImport } from "../import/run";
import { upsertVariantRows } from "../matching/bulk";
import { clearEngineCache, ENGINE_SETTINGS_KEY } from "../builder/engine-data";
import { clearPartSearchCache } from "../builder/part-search-data";
import type { LiveVariant } from "../builder/cart-check";
import { cartDeps } from "./proxy";

// Part-number search, kits and "(Legacy)" products, through the storefront door
// and the database. MADE-UP data; Shopify's live answer is simulated.

const SECRET = "made-up-client-secret";
const SHOP = "made-up-store.myshopify.com";
const mf = (key: string, value: unknown) => ({ namespace: "ss_context", key, value });
const products: Array<{ handle: string; title: string; tags: string[]; variants: Array<{ sku: string; barcode: string; price: string; metafields: unknown[] }> }> = [];
const add = (sku: string, metafields: unknown[], title = `Title of ${sku}`) =>
  products.push({ handle: sku, title, tags: [], variants: [{ sku, barcode: String(700 + products.length), price: "1", metafields }] });
const kit = (sku: string, parts: string[], title?: string) => add(sku, [mf("solution_type", "Complete kits"), mf("components", Object.fromEntries(parts.map((x, i) => [x, i])))], title);
const part = (sku: string, type: string, title?: string) => add(sku, [mf("solution_type", "Components"), mf("part_type", type)], title);

part("PT-ARM", "Socket Arm");
part("PT-BASE", "Base");
part("PT-RARE", "Base");
part("PT-NOTSOLD", "Base");
part("PT-HIDDEN", "Base");
part("PT-DISC", "Base");
part("PT-OLD", "Base", "Old Base (Legacy)");
part("PT-OLDU", "Base");
kit("KT-PARTS", ["PT-ARM", "PT-BASE"]); // the kit itself isn't sold; every part is
kit("KT-NESTED", ["KT-PARTS", "PT-RARE"]); // a kit inside a kit, sold as its loose parts
kit("KT-MISSING", ["PT-ARM", "PT-NOTSOLD"]);
kit("KT-USESHIDDEN", ["PT-ARM", "PT-HIDDEN"]);
kit("KT-USESDISC", ["PT-ARM", "PT-DISC"]);
kit("KT-ODD", ["PT-ARM", "PT-OLD", "PT-UNKNOWN"]); // a (Legacy) part, and one RAM's data doesn't have
kit("KT-DRAFT", ["PT-ARM", "PT-BASE"]); // the kit's own product is a draft; every part is sold
kit("KT-OLD", ["PT-ARM", "PT-BASE"], "Old Kit (Legacy)");
for (let i = 1; i <= 6; i++) kit(`KT-ONE-${i}`, ["PT-ARM", "PT-BASE"]); // sold as one product

const notLinked = new Set(["PT-NOTSOLD", "KT-PARTS", "KT-NESTED", "KT-MISSING", "KT-USESHIDDEN", "KT-USESDISC", "KT-ODD"]);
const id = (sku: string) => products.findIndex((x) => x.variants[0].sku === sku) + 1;
const gid = (sku: string) => `gid://shopify/ProductVariant/${id(sku)}`;
const variants = products
  .map((x) => x.variants[0].sku)
  .filter((sku) => !notLinked.has(sku))
  .map((sku) => [
    gid(sku), `gid://shopify/Product/${id(sku)}`, `h-${sku}`, sku, "RAM Mount", sku === "KT-DRAFT" ? "DRAFT" : "ACTIVE", `G-${sku}`, null, sku,
    sku === "PT-DISC" ? "discontinued" : sku === "PT-RARE" ? "special_order" : null, sku === "KT-ONE-1" ? 0 : 1, "19.99", null, null,
  ]);

function signed(extra = ""): string {
  const q = `${extra}shop=${SHOP}&logged_in_customer_id=&path_prefix=%2Fapps%2Fram-builder&timestamp=${Math.floor(Date.now() / 1000)}`;
  return `${q}&signature=${createHmac("sha256", SECRET).update(signedString(parseRawQuery(q)!)).digest("hex")}`;
}

describe("part-number search: kits and (Legacy) products (made-up data)", () => {
  let local: LocalDb;
  let env: Env;
  let soldOut: string | null = null;
  const realLive = cartDeps.live;
  const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
  const search = async (q: string) => (await (await worker.fetch(new Request(`https://app.example.test/proxy/v1/parts/search?${signed(`q=${encodeURIComponent(q)}&`)}`), env, ctx)).json()) as any;
  const one = async (sku: string) => (await search(sku)).results.find((x: any) => x.sku === sku);
  const cart = async (sku: string) =>
    (await (
      await worker.fetch(
        new Request(`https://app.example.test/proxy/v1/cart/check?${signed()}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind: "part", sku, quantity: 2 }) }),
        env,
        ctx,
      )
    ).json()) as any;
  const setSettings = async (value: unknown) => {
    await local.db
      .prepare("INSERT INTO settings (shop_id, key, value_json, updated_by, updated_at) VALUES ('1', ?, ?, 'test', 0) ON CONFLICT(shop_id, key) DO UPDATE SET value_json = excluded.value_json")
      .bind(ENGINE_SETTINGS_KEY, JSON.stringify(value))
      .run();
    clearPartSearchCache();
  };

  beforeAll(async () => {
    local = await openLocalDb();
    clearEngineCache();
    env = { DB: local.db, SHOPIFY_API_SECRET: SECRET } as unknown as Env;
    await local.db.prepare("INSERT INTO shops (id, domain, access_token) VALUES ('1', ?, 'v1:made-up')").bind(SHOP).run();
    await upsertVariantRows(local.db, variants as never, Date.now(), { shopId: "1", actor: "system" });
    const feedText = JSON.stringify({ metadata: { generated_at: "2026-12-18T02:00:00-08:00", total_products: products.length }, products });
    expect((await runImport(local.db, new Response(feedText).body as ReadableStream<Uint8Array>, { feedType: "shopify", source: "file", startedBy: "test" })).status).toBe("live");
    await local.db.prepare("INSERT INTO pins_hides (shop_id, id, kit_sku, action, reason, created_by) VALUES ('1', 'h1', 'PT-HIDDEN', 'hide', 'note', 'staff-9')").run();
    clearPartSearchCache();
    cartDeps.live = () => async (ids) => new Map(ids.map((x): [string, LiveVariant] => [x, { exists: true, active: true, availableForSale: x !== soldOut }]));
  }, 60_000);
  afterAll(async () => {
    cartDeps.live = realLive;
    await local?.close();
    clearEngineCache();
    clearPartSearchCache();
  });

  test("a kit sold only as its parts can be bought: its parts and one cart line each, no Call us", async () => {
    expect(await one("KT-PARTS")).toEqual({
      sku: "KT-PARTS", title: "Title of KT-PARTS", kind: "kit", match: "exact", sold: true, variantId: null, soldAs: "parts", labels: [], callUs: false, usedIn: null,
      image: null, // it has no product of its own
      lines: [{ sku: "PT-ARM", variantId: gid("PT-ARM"), handle: "h-PT-ARM" }, { sku: "PT-BASE", variantId: gid("PT-BASE"), handle: "h-PT-BASE" }],
      parts: [{ sku: "PT-ARM", title: "Title of PT-ARM", roles: ["arm"], found: true }, { sku: "PT-BASE", title: "Title of PT-BASE", roles: ["base"], found: true }],
    });
  });

  test("the picture and address of each one's own product on the store; none when it can't be bought", async () => {
    await local.db.prepare("UPDATE shopify_products SET image_url = 'https://cdn.example.test/kit.jpg' WHERE handle = 'h-KT-ONE-2'").run();
    const own = await one("KT-ONE-2");
    expect([own.image, own.lines]).toEqual(["https://cdn.example.test/kit.jpg", [{ sku: "KT-ONE-2", variantId: gid("KT-ONE-2"), handle: "h-KT-ONE-2" }]]);
    for (const sku of ["PT-DISC", "PT-HIDDEN", "PT-NOTSOLD"]) expect((await one(sku)).lines, sku).toEqual([]);
  });

  test("a kit's part says whether a search finds it, so the page never links to 'no match'", async () => {
    expect((await one("KT-ODD")).parts.map((p: any) => [p.sku, p.found])).toEqual([["PT-ARM", true], ["PT-OLD", false], ["PT-UNKNOWN", false]]);
  });

  test("a kit inside a kit is opened into loose parts; 'Special order' comes from any part", async () => {
    const r = await one("KT-NESTED");
    expect([r.soldAs, r.callUs, r.labels]).toEqual(["parts", false, ["Special order"]]);
    expect(r.lines.map((l: any) => l.sku)).toEqual(["PT-ARM", "PT-BASE", "PT-RARE"]);
    expect(r.parts.map((p: any) => p.sku)).toEqual(["PT-ARM", "PT-BASE", "PT-RARE"]);
  });

  test("a kit whose own product is a draft is offered as its parts, as in the Builder; the draft is never a cart line", async () => {
    const r = await one("KT-DRAFT");
    expect([r.soldAs, r.callUs, r.variantId]).toEqual(["parts", false, null]);
    expect(r.lines.map((l: any) => l.sku)).toEqual(["PT-ARM", "PT-BASE"]);
  });

  test("still Call us, with nothing to add, when a part isn't sold, is hidden by staff or is discontinued; the kit's parts are shown", async () => {
    for (const sku of ["KT-MISSING", "KT-USESHIDDEN", "KT-USESDISC"]) {
      const r = await one(sku);
      expect([r.callUs, r.variantId, r.lines, r.soldAs], sku).toEqual([true, null, [], null]);
      expect(r.parts, sku).toHaveLength(2);
      expect((await cart(sku)).message, sku).toBe(`${sku} isn't sold online. Please contact us.`);
    }
  });

  test("a part lists up to 5 kits your store sells that contain it (one product first, in stock first) and how many more", async () => {
    const r = await one("PT-ARM");
    expect(r.usedIn.kits.map((k: any) => `${k.sku} ${k.soldAs}`)).toEqual(["KT-ONE-2 kit", "KT-ONE-3 kit", "KT-ONE-4 kit", "KT-ONE-5 kit", "KT-ONE-6 kit"]);
    expect(r.usedIn.more).toBe(4); // KT-ONE-1 (sold out), KT-DRAFT, KT-NESTED, KT-PARTS; never KT-MISSING, -USESHIDDEN, -USESDISC or the Legacy kit
    expect((await one("PT-RARE")).usedIn).toEqual({ kits: [{ sku: "KT-NESTED", title: "Title of KT-NESTED", soldAs: "parts" }], more: 0 });
    expect((await one("PT-NOTSOLD")).usedIn).toEqual({ kits: [], more: 0 });
    expect(r.parts).toEqual([]);
  });

  test("(Legacy) products are hidden in search and the cart; the newer part number is found instead", async () => {
    expect(await search("KT-OLD")).toMatchObject({ status: "not_found", results: [], callUs: true });
    expect((await search("PT-OLD")).results.map((x: any) => x.sku)).toEqual(["PT-OLDU"]);
    for (const sku of ["KT-OLD", "PT-OLD"]) expect(await cart(sku), sku).toMatchObject({ ok: false, message: `${sku} isn't a part number we know. Please contact us.` });
  });

  test("(Legacy) products show when Settings doesn't hide them", async () => {
    await setSettings({ hideLegacy: false });
    expect(await one("KT-OLD")).toMatchObject({ soldAs: "kit", callUs: false, variantId: gid("KT-OLD") });
    expect((await search("PT-OLD")).results.map((x: any) => x.sku)).toEqual(["PT-OLD", "PT-OLDU"]);
    await setSettings({});
  });

  test("search doesn't depend on which Builder paths are switched on", async () => {
    await setSettings({ enabledPaths: ["vehicle"] });
    expect((await one("KT-PARTS")).callUs).toBe(false);
    await setSettings({});
  });

  test("add to cart from search: a kit sold as parts gives every line with one _kit label; one sold out → nothing", async () => {
    expect((await cart("KT-PARTS")).lines.map((l: any) => [l.sku, l.quantity, l.properties])).toEqual([["PT-ARM", 2, { _kit: "KT-PARTS", _kit_id: expect.stringMatching(/^[0-9a-f]{8}$/) }], ["PT-BASE", 2, { _kit: "KT-PARTS", _kit_id: expect.stringMatching(/^[0-9a-f]{8}$/) }]]);
    expect((await cart("KT-ONE-2")).lines).toEqual([{ id: id("KT-ONE-2"), variantId: gid("KT-ONE-2"), sku: "KT-ONE-2", quantity: 2 }]);
    soldOut = gid("PT-BASE");
    expect(await cart("KT-PARTS")).toEqual({ ok: false, problems: [{ sku: "PT-BASE", reason: "PT-BASE is sold out." }], message: "PT-BASE is sold out. Nothing was added to your cart." });
    soldOut = null;
  });
});
