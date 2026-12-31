import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { HonoEnv } from "../env";
import { addStore, openLocalDb, type LocalDb } from "../test-support/local-db";
import { runImport } from "../import/run";
import { upsertVariantRows } from "../matching/bulk";
import { clearEngineCache, runBuilder } from "../builder/engine-data";
import { partRoutes } from "./parts";

// Local D1 with a MADE-UP feed. The session check is stubbed (staff-42).

const mf = (key: string, value: unknown) => ({ namespace: key.startsWith("@") ? "variant_attrs" : "ss_context", key: key.replace("@", ""), value });
const p = (sku: string, title: string, metafields: unknown[]) => ({ handle: sku, title, tags: [], variants: [{ sku, barcode: `bc-${sku}`, price: "1", metafields }] });
const feed = (suffix = "") => {
  const products = [
    p("KIT-1", `Phone suction kit${suffix}`, [mf("solution_type", "Complete kits"), mf("device_make_model", "Phone>Acme>Phone 11"), mf("vehicle", "Car & Truck>Windshield"), mf("mount_function", "Suction Cup"), mf("@components", { "HOLDER-1": "1", "ARM-1": "2", "BASE-1": "3" })]),
    p("HOLDER-1", "Phone holder", [mf("solution_type", "Holders"), mf("device_make_model", "Phone>Acme>Phone 11"), mf("@ball_and_arm", { ball_size: "B" })]),
    p("ARM-1", "Socket arm", [mf("solution_type", "Components"), mf("part_type", "Socket Arm"), mf("@ball_and_arm", { ball_size: "B" })]),
    p("BASE-1", "Suction base 100%_x", [mf("solution_type", "Components"), mf("part_type", "Base"), mf("@ball_and_arm", { ball_size: "B" }), mf("hole_pattern", "AMPS 4-Hole")]),
  ];
  return JSON.stringify({ metadata: { generated_at: "2026-12-18T02:00:00-08:00", total_products: products.length }, products });
};
const ask = { path: "device" as const, device: { make: "Acme", model: "Phone 11" }, location: { area: "Car & Truck", spot: "Windshield" }, drillingOk: false, market: "US" as const };

let local: LocalDb;
let app: Hono<HonoEnv>;
const env = () => ({ DB: local.db }) as unknown as HonoEnv["Bindings"];
const call = async (method: string, path: string, body?: unknown) => {
  const r = await app.request(path, { method, headers: body === undefined ? {} : { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }, env());
  return { status: r.status, json: (await r.json()) as any };
};
const field = (part: any, name: string) => part.fields.find((f: any) => f.field === name);

beforeAll(async () => {
  local = await openLocalDb();
  await addStore(local.db);
  clearEngineCache();
  app = new Hono<HonoEnv>();
  app.use("*", async (c, next) => {
    c.set("staffUserId", "staff-42");
    c.set("shopId", "1");
    await next();
  });
  app.route("/api/parts", partRoutes);
  await upsertVariantRows(local.db, [["gid://shopify/ProductVariant/1", "gid://shopify/Product/1", "h1", "Kit", "RAM Mount", "ACTIVE", "G1", null, "KIT-1", null, 1, null, null, null]], Date.now(), { shopId: "1", actor: "system" });
  await runImport(local.db, new Response(feed()).body as ReadableStream<Uint8Array>, { feedType: "shopify", source: "file", startedBy: "test" });
}, 60_000);
afterAll(async () => {
  await local?.close();
  clearEngineCache();
});

describe("Part data routes", () => {
  test("search by SKU or title, exact SKU first; % and _ are plain text; corrected-only view", async () => {
    const all = await call("GET", "/api/parts");
    expect(all.json).toMatchObject({ total: 4, view: "all" });
    expect((await call("GET", "/api/parts?search=arm-1")).json.parts.map((x: any) => x.sku)).toEqual(["ARM-1"]);
    expect((await call("GET", "/api/parts?search=holder")).json.parts.map((x: any) => x.sku)).toEqual(["HOLDER-1"]);
    expect((await call("GET", "/api/parts?search=100%25_")).json.parts.map((x: any) => x.sku)).toEqual(["BASE-1"]);
    const kit = (await call("GET", "/api/parts?search=KIT-1")).json.parts[0];
    expect(kit).toMatchObject({ sku: "KIT-1", isKit: true, soldByGpsCity: true, corrections: 0 });
    expect((await call("GET", "/api/parts?view=corrected")).json.total).toBe(0);
  });

  test("one part: RAM's value beside the value in use, role, parts inside, kits that use it", async () => {
    const kit = (await call("GET", "/api/parts/KIT-1")).json.part;
    expect(kit).toMatchObject({ sku: "KIT-1", isKit: true, soldByGpsCity: true, mountMethods: ["Suction Cup"] });
    expect(field(kit, "drilling")).toEqual({ field: "drilling", ram: "not_needed", inUse: "not_needed", source: "ram", correctionId: null });
    expect(kit.parts.map((x: any) => [x.sku, x.roles])).toEqual([["HOLDER-1", ["holder"]], ["ARM-1", ["arm"]], ["BASE-1", ["base"]]]);
    const arm = (await call("GET", "/api/parts/ARM-1")).json.part;
    expect(arm.roles).toEqual(["arm"]);
    expect(arm.usedIn).toEqual([{ sku: "KIT-1", title: "Phone suction kit" }]);
    expect((await call("GET", "/api/parts/NOPE-1")).status).toBe(404);
  });

  test("a correction applies to the Builder straight away and is audited", async () => {
    expect((await runBuilder(local.db, "1", ask, "tester")).options.map((o) => o.sku)).toEqual(["KIT-1"]);
    const r = await call("POST", "/api/parts/KIT-1/corrections", { field: "drilling", value: "required", reason: "Base needs screws in practice" });
    expect(r.status).toBe(200);
    expect(field(r.json.part, "drilling")).toMatchObject({ ram: "not_needed", inUse: "required", source: "correction", correctionId: r.json.correctionId });
    const after = await runBuilder(local.db, "1", ask, "tester");
    expect(after.options).toEqual([]);
    expect(after.rejected[0].reasons.map((x) => x.rule)).toContain("drilling");
    expect(await local.db.prepare("SELECT actor, action, target FROM audit_log WHERE action = 'correction.add'").first()).toEqual({ actor: "staff-42", action: "correction.add", target: "KIT-1" });
  });

  test("a new correction for the same field replaces the old one; both stay in the history", async () => {
    const r = await call("POST", "/api/parts/KIT-1/corrections", { field: "drilling", value: "not_needed", reason: "Checked with RAM: suction only" });
    const h = r.json.part.history.filter((x: any) => x.field === "drilling");
    expect(h.map((x: any) => [x.value, x.active, x.undoneBy])).toEqual([
      ["not_needed", true, null],
      ["required", false, "staff-42"],
    ]);
    expect((await runBuilder(local.db, "1", ask, "tester")).options.map((o) => o.sku)).toEqual(["KIT-1"]);
  });

  test("values are tidied and checked: ball size, hole patterns, locations, devices", async () => {
    let r = await call("POST", "/api/parts/ARM-1/corrections", { field: "ballSize", value: " c ", reason: "Arm is C size" });
    expect(field(r.json.part, "ballSize")).toMatchObject({ ram: "B", inUse: "C", source: "correction" });
    r = await call("POST", "/api/parts/BASE-1/corrections", { field: "holePatterns", value: [" AMPS 4-Hole ", "AMPS 4-Hole", "75 x 75 VESA"], reason: "VESA too" });
    expect(field(r.json.part, "holePatterns").inUse).toEqual(["AMPS 4-Hole", "75 x 75 VESA"]);
    r = await call("POST", "/api/parts/BASE-1/corrections", { field: "locations", value: [{ area: "Boat", spot: "" }, { area: "Boat", spot: null }, { area: "Car & Truck", spot: "Dashboard" }], reason: "Also dashboards" });
    expect(field(r.json.part, "locations").inUse).toEqual([{ area: "Boat", spot: null }, { area: "Car & Truck", spot: "Dashboard" }]);
    r = await call("POST", "/api/parts/HOLDER-1/corrections", { field: "devices", value: [{ make: "Acme", model: "Phone 11" }, { make: "acme", model: "phone 11" }, { make: "Acme", model: "Phone 12", types: ["Phone"] }], reason: "Fits the 12 too" });
    expect(field(r.json.part, "devices").inUse).toEqual([{ make: "Acme", model: "Phone 11", types: [] }, { make: "Acme", model: "Phone 12", types: ["Phone"] }]);
    expect((await call("GET", "/api/parts?view=corrected")).json.parts.map((x: any) => x.sku)).toEqual(["ARM-1", "BASE-1", "HOLDER-1", "KIT-1"]);
  });

  test("bad input is refused in plain English", async () => {
    expect((await call("POST", "/api/parts/ARM-1/corrections", { field: "ballSize", value: "Z", reason: "x" })).json.message).toBe("That value isn't valid for ballSize.");
    expect((await call("POST", "/api/parts/ARM-1/corrections", { field: "drilling", value: "maybe", reason: "x" })).status).toBe(400);
    expect((await call("POST", "/api/parts/ARM-1/corrections", { field: "price", value: 1, reason: "x" })).json.message).toMatch(/^field must be one of/);
    expect((await call("POST", "/api/parts/ARM-1/corrections", { field: "ballSize", value: "C", reason: " " })).json.message).toBe("Please give a short reason.");
    expect((await call("POST", "/api/parts/NOPE-1/corrections", { field: "ballSize", value: "C", reason: "x" })).status).toBe(404);
    expect((await call("POST", "/api/parts/ARM-1/corrections", null)).status).toBe(400);
  });

  test("undo brings RAM's value back; undoing twice is refused", async () => {
    const before = (await call("GET", "/api/parts/ARM-1")).json.part;
    const id = field(before, "ballSize").correctionId;
    const r = await call("DELETE", `/api/parts/ARM-1/corrections/${id}`);
    expect(r.status).toBe(200);
    expect(field(r.json.part, "ballSize")).toMatchObject({ inUse: "B", source: "ram", correctionId: null });
    expect((await call("DELETE", `/api/parts/ARM-1/corrections/${id}`)).json.message).toBe("That correction was already undone or replaced.");
    expect((await call("DELETE", "/api/parts/ARM-1/corrections/nope")).status).toBe(404);
  });

  test("H: corrections survive the next import", async () => {
    await runImport(local.db, new Response(feed(" v2")).body as ReadableStream<Uint8Array>, { feedType: "shopify", source: "file", startedBy: "test" });
    const kit = (await call("GET", "/api/parts/KIT-1")).json.part;
    expect(kit.title).toBe("Phone suction kit v2");
    expect(field(kit, "drilling")).toMatchObject({ inUse: "not_needed", source: "correction" });
    expect(field((await call("GET", "/api/parts/HOLDER-1")).json.part, "devices").inUse).toHaveLength(2);
  });
});
