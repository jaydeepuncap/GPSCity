import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { HonoEnv } from "../env";
import { openLocalDb, type LocalDb } from "../test-support/local-db";
import { runImport } from "../import/run";
import { upsertVariantRows } from "../matching/bulk";
import { clearEngineCache, runBuilder } from "../builder/engine-data";
import { settingsRoutes } from "./settings";

// Local D1 with a MADE-UP feed. The API key value below is a fake test value.

const FAKE_KEY = "test-key-not-real-0000";
const mf = (key: string, value: unknown) => ({ namespace: key.startsWith("@") ? "variant_attrs" : "ss_context", key: key.replace("@", ""), value });
const p = (sku: string, title: string, metafields: unknown[]) => ({ handle: sku, title, tags: [], variants: [{ sku, barcode: `bc-${sku}`, price: "1", metafields }] });
const products = (n = 20) => [
  p("KIT-OLD", "Old kit (Legacy)", [mf("solution_type", "Complete kits"), mf("device_make_model", "Phone>Acme>Phone 11"), mf("mount_function", "Suction Cup")]),
  p("KIT-TRACK", "Track kit", [mf("solution_type", "Complete kits"), mf("device_make_model", "Phone>Acme>Phone 11"), mf("mount_function", "Track")]),
  ...Array.from({ length: n }, (_, i) => p(`EXTRA-${i}`, `Extra ${i}`, [])),
];
const feed = (n?: number) => {
  const list = products(n);
  return JSON.stringify({ metadata: { generated_at: "2026-12-18T02:00:00-08:00", total_products: list.length }, products: list });
};
const ask = { path: "device" as const, device: { make: "Acme", model: "Phone 11" }, drillingOk: false, market: "US" as const };

let local: LocalDb;
let app: Hono<HonoEnv>;
let apiKey: string | undefined = undefined;
const env = () => ({ DB: local.db, RAM_API_KEY: apiKey }) as unknown as HonoEnv["Bindings"];
const call = async (method: string, path: string, body?: unknown) => {
  const r = await app.request(path, { method, headers: body === undefined ? {} : { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }, env());
  const text = await r.text();
  return { status: r.status, text, json: JSON.parse(text) as any };
};

beforeAll(async () => {
  local = await openLocalDb();
  clearEngineCache();
  app = new Hono<HonoEnv>();
  app.use("*", async (c, next) => {
    c.set("staffUserId", "staff-42");
    await next();
  });
  app.route("/api/settings", settingsRoutes);
  await upsertVariantRows(
    local.db,
    [
      ["gid://shopify/ProductVariant/1", "gid://shopify/Product/1", "h1", "Old", "RAM Mount", "ACTIVE", "G1", null, "KIT-OLD", null, 1, null, null, null],
      ["gid://shopify/ProductVariant/2", "gid://shopify/Product/2", "h2", "Track", "RAM Mount", "ACTIVE", "G2", null, "KIT-TRACK", null, 1, null, null, null],
    ],
    Date.now(),
  );
  await runImport(local.db, new Response(feed()).body as ReadableStream<Uint8Array>, { feedType: "shopify", source: "file", startedBy: "test" });
}, 60_000);
afterAll(async () => {
  await local?.close();
  clearEngineCache();
});

describe("Settings routes", () => {
  test("defaults, mounting methods from RAM's data, paths with scope, and API key 'not set'", async () => {
    const r = await call("GET", "/api/settings");
    expect(r.json.builder).toEqual({ enabledPaths: ["device", "vehicle"], hideLegacy: true, specialOrder: "show", drillMethods: ["Drill-Down"], assembledKits: "tester_only", otherOptions: false, nearDuplicateByArm: true });
    expect(r.json.importLimits).toEqual({ maxDropPercent: 5, maxBadProductPercent: 1, maxBrokenRefIncrease: 50, keepImports: 14 });
    expect([r.json.ramVendors, r.json.ramApiKeySet]).toEqual([["RAM Mount"], false]);
    expect(r.json).not.toHaveProperty("alertEmail"); // alert emails dropped for now (P3 skipped)
    expect(r.json.mountMethods.map((m: any) => m.method).sort()).toEqual(["Suction Cup", "Track"]);
    expect(r.json.paths.filter((x: any) => x.inScope).map((x: any) => x.id)).toEqual(["device", "vehicle"]);
  });

  test("the API key is reported as set, but never appears in any response", async () => {
    apiKey = FAKE_KEY;
    const r = await call("GET", "/api/settings");
    expect(r.json.ramApiKeySet).toBe(true);
    expect(r.text).not.toContain(FAKE_KEY);
    const put = await call("PUT", "/api/settings", { ramVendors: ["RAM Mount"] });
    expect(put.text).not.toContain(FAKE_KEY);
    const audit = await local.db.prepare("SELECT details_json FROM audit_log WHERE action = 'settings.save'").all<{ details_json: string }>();
    for (const a of audit.results) expect(a.details_json).not.toContain(FAKE_KEY);
    apiKey = undefined;
  });

  test("the Kit tester follows saved Builder settings (Legacy, what counts as drilling)", async () => {
    expect((await runBuilder(local.db, ask, "tester")).options.map((o) => o.sku)).toEqual(["KIT-TRACK"]);
    await call("PUT", "/api/settings", { builder: { hideLegacy: false } });
    expect((await runBuilder(local.db, ask, "tester")).options.map((o) => o.sku).sort()).toEqual(["KIT-OLD", "KIT-TRACK"]);
    await call("PUT", "/api/settings", { builder: { drillMethods: ["Drill-Down", "Track"] } });
    const r = await runBuilder(local.db, ask, "tester");
    expect(r.options.map((o) => o.sku)).toEqual(["KIT-OLD"]);
    expect(r.rejected.find((x) => x.sku === "KIT-TRACK")?.reasons[0].text).toBe("Needs drilling (mounting: Track).");
    await call("PUT", "/api/settings", { builder: { hideLegacy: true, drillMethods: ["Drill-Down"] } });
  });

  test("imports use the saved limits", async () => {
    // A file with 2 fewer products is a 9% drop: rejected at 5%, accepted at 10%.
    const smaller = await runImport(local.db, new Response(feed(18)).body as ReadableStream<Uint8Array>, { feedType: "shopify", source: "file", startedBy: "test" });
    expect(smaller.status).toBe("rejected");
    await call("PUT", "/api/settings", { importLimits: { maxDropPercent: 10 } });
    const again = await runImport(local.db, new Response(feed(18)).body as ReadableStream<Uint8Array>, { feedType: "shopify", source: "file", startedBy: "test" });
    expect(again.status).toBe("live");
  });

  test("See other options has its own setting: saving it doesn't change assembled kits", async () => {
    await call("PUT", "/api/settings", { builder: { otherOptions: true } });
    expect((await call("GET", "/api/settings")).json.builder).toMatchObject({ otherOptions: true, assembledKits: "tester_only" });
    await call("PUT", "/api/settings", { builder: { otherOptions: false } });
    expect((await call("GET", "/api/settings")).json.builder.otherOptions).toBe(false);
  });

  test("everything saved is audited with before and after", async () => {
    await call("PUT", "/api/settings", { ramVendors: ["RAM Mount", "RAM Mounts"] });
    const got = await call("GET", "/api/settings");
    expect(got.json.ramVendors).toEqual(["RAM Mount", "RAM Mounts"]);
    const last = await local.db.prepare("SELECT actor, details_json FROM audit_log WHERE action = 'settings.save' ORDER BY at DESC, rowid DESC LIMIT 1").first<{ actor: string; details_json: string }>();
    expect(last?.actor).toBe("staff-42");
    expect(JSON.parse(last!.details_json).after.ramVendors).toEqual(["RAM Mount", "RAM Mounts"]);
  });

  test("bad values are refused in plain English, including out-of-scope paths", async () => {
    const bad = async (body: unknown) => (await call("PUT", "/api/settings", body)).json.message;
    expect(await bad({ builder: { enabledPaths: ["device", "component"] } })).toBe("The Component path stays off until its scope is confirmed (OUT OF SCOPE – needs Nil's approval).");
    expect(await bad({ builder: { enabledPaths: [] } })).toBe("Switch on at least one path.");
    expect(await bad({ builder: { assembledKits: "sometimes" } })).toBe("Assembled kits must be off, Kit tester only, or shown to shoppers.");
    expect(await bad({ builder: { otherOptions: "yes" } })).toBe("otherOptions must be on or off.");
    expect(await bad({ builder: { price: 1 } })).toBe("Unknown Builder setting: price.");
    expect(await bad({ importLimits: { maxDropPercent: -1 } })).toBe("The largest allowed drop must be between 0 and 100%.");
    expect(await bad({ importLimits: { keepImports: 0.5 } })).toBe("Imports kept must be a whole number from 1 to 60.");
    expect(await bad({ alertEmail: "ops@example.com" })).toBe("Unknown setting: alertEmail."); // P3 skipped
    expect(await bad({ ramVendors: [] })).toBe("Give between 1 and 10 vendor names, e.g. RAM Mount.");
    expect(await bad({ apiKey: "x" })).toBe("Unknown setting: apiKey.");
  });
});
