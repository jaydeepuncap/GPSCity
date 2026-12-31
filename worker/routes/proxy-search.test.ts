import { createHmac } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { Env } from "../env";
import worker from "../index";
import { parseRawQuery, signedString } from "../lib/app-proxy";
import { addStore, openLocalDb, type LocalDb } from "../test-support/local-db";
import { runImport } from "../import/run";
import { upsertVariantRows } from "../matching/bulk";
import { clearEngineCache } from "../builder/engine-data";
import { clearPartSearchCache } from "../builder/part-search-data";

// P10 / acceptance tests 8–11 (shapes, MADE-UP part numbers): part-number search
// through the storefront door and the database. The real examples run in
// engine/part-search.test.ts with the local files.

const SECRET = "made-up-client-secret";
const SHOP = "made-up-store.myshopify.com";
const mf = (key: string, value: unknown) => ({ namespace: "ss_context", key, value });
const p = (sku: string, n: number, solution = "Components") => ({ handle: sku, title: `Title of ${sku}`, tags: [], variants: [{ sku, barcode: String(900 + n), price: "1", metafields: [mf("solution_type", solution)] }] });
const products = [
  p("ACME-B-166U", 1, "Complete kits"),
  p("ACME-B-166-UN10U", 2),
  p("ACME-108BU", 3),
  p("ACME-108-BU", 4),
  p("ACME-201U", 5),
  p("ACME-NOTSOLD", 6),
  p("ACME-DISC", 7),
  p("ACME-SPECIAL", 8),
  p("ACME-HIDDEN", 9),
  p("ACME-TWICE", 10),
  p("ACME-DRAFT", 11),
];
// [variant, product, handle, title, vendor, status, GPS SKU, barcode, MPN (RAM SKU), availability, available for sale, price US, price CA, …]
const v = (n: number, ram: string, o: { gps?: string; status?: string; availability?: string } = {}) =>
  [`gid://shopify/ProductVariant/${n}`, `gid://shopify/Product/${n}`, `h-${n}`, ram, "RAM Mount", o.status ?? "ACTIVE", o.gps ?? `GPSC-${n}`, null, ram, o.availability ?? null, 1, "19.99", null, null];
const variants = [
  v(1, "ACME-B-166U"), v(2, "ACME-B-166-UN10U"), v(3, "ACME-108BU"), v(4, "ACME-108-BU"), v(5, "ACME-201U", { gps: "GPS-55555" }),
  v(7, "ACME-DISC", { availability: "discontinued" }), v(8, "ACME-SPECIAL", { availability: "special_order" }), v(9, "ACME-HIDDEN"),
  v(10, "ACME-TWICE"), v(110, "ACME-TWICE"), v(11, "ACME-DRAFT", { status: "DRAFT" }),
];

function signed(extra: string): string {
  const q = `${extra}&shop=${SHOP}&logged_in_customer_id=&path_prefix=%2Fapps%2Fram-builder&timestamp=${Math.floor(Date.now() / 1000)}`;
  return `${q}&signature=${createHmac("sha256", SECRET).update(signedString(parseRawQuery(q)!)).digest("hex")}`;
}

const ALLOWED_KEYS = new Set(["status", "results", "more", "callUs", "message", "sku", "title", "kind", "match", "sold", "variantId", "labels", "soldAs", "lines", "parts", "roles", "usedIn", "kits", "handle", "image", "found"]);
const keysOf = (x: unknown, into = new Set<string>()): Set<string> => {
  if (Array.isArray(x)) for (const y of x) keysOf(y, into);
  else if (x && typeof x === "object") for (const [k, y] of Object.entries(x)) (into.add(k), keysOf(y, into));
  return into;
};

describe("part-number search through the storefront door (made-up data)", () => {
  let local: LocalDb;
  let env: Env;
  const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
  const search = async (q: string | null, extra = "") => {
    const res = await worker.fetch(new Request(`https://app.example.test/proxy/v1/parts/search?${signed(`${q === null ? "" : `q=${encodeURIComponent(q)}`}${extra}`)}`), env, ctx);
    const text = await res.text();
    return { status: res.status, text, json: JSON.parse(text) };
  };

  beforeAll(async () => {
    local = await openLocalDb();
    await addStore(local.db, "1", SHOP);
    clearEngineCache();
    clearPartSearchCache();
    env = { DB: local.db, SHOPIFY_API_SECRET: SECRET } as unknown as Env;
    await upsertVariantRows(local.db, variants as never, Date.now(), { shopId: "1", actor: "system" });
    const feedText = JSON.stringify({ metadata: { generated_at: "2026-12-18T02:00:00-08:00", total_products: products.length }, products });
    const r = await runImport(local.db, new Response(feedText).body as ReadableStream<Uint8Array>, { feedType: "shopify", source: "file", startedBy: "test" });
    expect(r.status).toBe("live");
    await local.db.prepare("INSERT INTO pins_hides (shop_id, id, kit_sku, action, reason, created_by) VALUES ('1', 'h1', 'ACME-HIDDEN', 'hide', 'MADE-UP staff note', 'staff-9')").run();
    clearPartSearchCache();
  }, 60_000);
  afterAll(async () => {
    await local?.close();
    clearEngineCache();
    clearPartSearchCache();
  });

  test("acceptance test 8 (shape): the exact part number first, as a kit, with its cart variant", async () => {
    const r = await search("ACME-B-166U");
    expect(r.status).toBe(200);
    expect(r.json.results[0]).toEqual({
      sku: "ACME-B-166U", title: "Title of ACME-B-166U", kind: "kit", match: "exact", sold: true, variantId: "gid://shopify/ProductVariant/1", labels: [], callUs: false,
      soldAs: "kit", image: null, lines: [{ sku: "ACME-B-166U", variantId: "gid://shopify/ProductVariant/1", handle: "h-1" }], parts: [], usedIn: null,
    });
    expect([r.json.status, r.json.callUs, r.json.message]).toEqual(["results", false, null]);
  });

  test("acceptance test 9 (shape): three spellings find the same part", async () => {
    for (const q of ["ACME-B-166-UN10", "acme b 166 un10", "ACMEB166UN10"]) {
      expect((await search(q)).json.results.map((x: any) => x.sku), q).toContain("ACME-B-166-UN10U");
    }
  });

  test("acceptance test 10 (shape): two part numbers that differ only by a dash are both found", async () => {
    expect((await search("ACME-108BU")).json.results.map((x: any) => x.sku).sort()).toEqual(["ACME-108-BU", "ACME-108BU"]);
  });

  test("acceptance test 11: an unknown part number is 'not found' with the Call us flag", async () => {
    expect((await search("ZZZ-404")).json).toEqual({
      status: "not_found", results: [], more: false, callUs: true, message: "We couldn't find that part number. Contact us and we'll help.",
    });
  });

  test("Call us for parts GPS City can't sell right now; 'Special order' shown", async () => {
    const one = async (q: string) => (await search(q)).json.results[0];
    expect(await one("ACME-NOTSOLD")).toMatchObject({ sold: false, variantId: null, callUs: true });
    expect(await one("ACME-DRAFT")).toMatchObject({ sold: false, variantId: null, callUs: true }); // P1: a draft is never offered
    expect(await one("ACME-DISC")).toMatchObject({ sold: true, variantId: null, callUs: true });
    expect(await one("ACME-HIDDEN")).toMatchObject({ sold: true, variantId: null, callUs: true });
    expect(await one("ACME-TWICE")).toMatchObject({ sold: true, variantId: null, callUs: true });
    expect(await one("ACME-SPECIAL")).toMatchObject({ sold: true, variantId: "gid://shopify/ProductVariant/8", labels: ["Special order"], callUs: false });
  });

  test("Your store's own SKU finds the RAM part; your store's SKUs are never sent", async () => {
    const r = await search("gps 55555");
    expect(r.json.results.map((x: any) => x.sku)).toEqual(["ACME-201U"]);
    expect(r.text).not.toContain("GPS-55555");
    expect(r.text).not.toContain("GPSC-");
  });

  test("only safe fields: no prices, staff notes or staff IDs", async () => {
    for (const q of ["ACME", "ACME-HIDDEN", "ZZZ-404", "ab"]) {
      const r = await search(q);
      expect([...keysOf(r.json)].filter((k) => !ALLOWED_KEYS.has(k)), q).toEqual([]);
      for (const bad of ["19.99", "MADE-UP staff note", "staff-9"]) expect(r.text, `${q}: ${bad}`).not.toContain(bad);
    }
  });

  test("at most 10 results with a 'more' flag; at least 3 characters", async () => {
    const r = await search("acme");
    expect([r.json.results.length, r.json.more]).toEqual([10, true]);
    expect((await search("ab")).json).toEqual({ status: "too_short", results: [], more: false, callUs: false, message: "Type at least 3 characters of the part number." });
  });

  test("bad requests are refused in plain English", async () => {
    expect((await search(null)).json.message).toBe("Send one part number as q.");
    expect((await search("ACME", "&q=OTHER")).json.message).toBe("Send one part number as q.");
    const long = await search("A".repeat(61));
    expect([long.status, long.json.message]).toEqual([400, "A part number has at most 60 characters."]);
  });
});
