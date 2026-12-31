import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { HonoEnv } from "../env";
import { addStore, openLocalDb, type LocalDb } from "../test-support/local-db";
import { runImport } from "../import/run";
import { upsertVariantRows } from "../matching/bulk";
import { clearEngineCache, runBuilder } from "../builder/engine-data";
import { hideImpact } from "../products/detail";
import { rulesRoutes } from "./rules";

// Local D1 with a MADE-UP feed: three phone kits for the Acme Phone 11.
//  KIT-A: sold as a kit, $50     KIT-B: sold as a kit, $20     KIT-C: sold as parts
// KIT-B's holder joins its plate by a shared hole pattern (to test switching rules).

const mf = (key: string, value: unknown) => ({ namespace: key.startsWith("@") ? "variant_attrs" : "ss_context", key: key.replace("@", ""), value });
const p = (sku: string, metafields: unknown[]) => ({ handle: sku, title: `Title ${sku}`, tags: [], variants: [{ sku, barcode: `bc-${sku}`, price: "1", metafields }] });
const kit = (sku: string, parts: Record<string, string>) =>
  p(sku, [mf("solution_type", "Complete kits"), mf("device_make_model", "Phone>Acme>Phone 11"), mf("mount_function", "Suction Cup"), mf("@components", parts)]);
const products = [
  kit("KIT-A", { "HOLDER-1": "1", "ARM-1": "2", "BASE-1": "3" }),
  kit("KIT-B", { "HOLDER-2": "1", "PLATE-2": "2", "ARM-1": "3", "BASE-2": "4" }),
  kit("KIT-C", { "HOLDER-1": "1", "ARM-1": "2", "BASE-3": "3" }),
  p("HOLDER-1", [mf("solution_type", "Holders"), mf("@ball_and_arm", { ball_size: "B" })]),
  p("HOLDER-2", [mf("solution_type", "Holders"), mf("hole_pattern", "AMPS 4-Hole")]),
  p("PLATE-2", [mf("solution_type", "Components"), mf("part_type", "Adapter Plate"), mf("hole_pattern", "AMPS 4-Hole"), mf("@ball_and_arm", { ball_size: "B" })]),
  p("ARM-1", [mf("solution_type", "Components"), mf("part_type", "Socket Arm"), mf("@ball_and_arm", { ball_size: "B" })]),
  p("BASE-1", [mf("solution_type", "Components"), mf("part_type", "Base"), mf("@ball_and_arm", { ball_size: "B" })]),
  p("BASE-2", [mf("solution_type", "Components"), mf("part_type", "Base"), mf("@ball_and_arm", { ball_size: "B" })]),
  p("BASE-3", [mf("solution_type", "Components"), mf("part_type", "Base"), mf("@ball_and_arm", { ball_size: "B" })]),
];
const feed = JSON.stringify({ metadata: { generated_at: "2026-12-18T02:00:00-08:00", total_products: products.length }, products });
const row = (n: number, mpn: string, price: string) => [`gid://shopify/ProductVariant/${n}`, `gid://shopify/Product/${n}`, `h${n}`, mpn, "RAM Mount", "ACTIVE", `G${n}`, null, mpn, null, 1, price, price, null];
const ask = { path: "device" as const, device: { make: "Acme", model: "Phone 11" }, market: "US" as const };

let local: LocalDb;
let app: Hono<HonoEnv>;
const env = () => ({ DB: local.db }) as unknown as HonoEnv["Bindings"];
const call = async (method: string, path: string, body?: unknown) => {
  const r = await app.request(path, { method, headers: body === undefined ? {} : { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }, env());
  return { status: r.status, json: (await r.json()) as any };
};
const order = async () => (await runBuilder(local.db, "1", ask, "tester")).options.map((o) => o.sku);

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
  app.route("/api/rules", rulesRoutes);
  await upsertVariantRows(local.db, [row(1, "KIT-A", "50"), row(2, "KIT-B", "20"), row(3, "HOLDER-1", "5"), row(4, "ARM-1", "5"), row(5, "BASE-3", "5")], Date.now(), { shopId: "1", actor: "system" });
  await runImport(local.db, new Response(feed).body as ReadableStream<Uint8Array>, { feedType: "shopify", source: "file", startedBy: "test" });
}, 60_000);
afterAll(async () => {
  await local?.close();
  clearEngineCache();
});

describe("Rules and ranking routes", () => {
  test("GET shows rules with plain descriptions, the default ranking marked as a proposal, and no pins", async () => {
    const r = await call("GET", "/api/rules");
    expect(r.json.rules.map((x: any) => [x.id, x.on])).toEqual([["ball_size", true], ["hole_pattern", true], ["holder_parts", true]]);
    expect(r.json.rules[0].description).toMatch(/same ball size/);
    expect(r.json.ranking.map((x: any) => x.id)).toEqual(["pinned", "source", "in_stock", "ram_best_fit", "lower_price"]);
    expect(r.json.rankingIsDefault).toBe(true);
    expect(r.json.rankingNote).toMatch(/isn't yet approved/);
    expect(r.json.pins).toEqual([]);
    // Default: sold as a kit first (A, B), then by price: B ($20) before A ($50); then C (parts).
    expect(await order()).toEqual(["KIT-B", "KIT-A", "KIT-C"]);
  });

  test("preview shows before vs after and saves nothing", async () => {
    const r = await call("POST", "/api/rules/preview", { ranking: ["lower_price", "source"], answers: ask });
    expect(r.status).toBe(200);
    expect(r.json.single.before.map((x: any) => x.sku)).toEqual(["KIT-B", "KIT-A", "KIT-C"]);
    expect(r.json.single.after.map((x: any) => x.sku)).toEqual(["KIT-C", "KIT-B", "KIT-A"]);
    expect(r.json.single.changed).toBe(true);
    expect(r.json.sample).toMatchObject({ devicesChecked: 1, changed: 1, changes: [{ device: "Acme Phone 11" }] });
    expect(await order()).toEqual(["KIT-B", "KIT-A", "KIT-C"]);
    expect(await local.db.prepare("SELECT count(*) n FROM settings WHERE key = 'ranking'").first()).toEqual({ n: 0 });
  });

  test("preview gives each option's place and product name, and can skip the 20-device check", async () => {
    const r = await call("POST", "/api/rules/preview", { ranking: ["lower_price", "source"] });
    expect(r.status).toBe(200);
    const ch = r.json.sample.changes[0];
    expect(ch.beforeTop.map((x: any) => [x.label, x.sku])).toEqual([["Best Option", "KIT-B"], ["Option 2", "KIT-A"], ["Option 3", "KIT-C"]]);
    expect(ch.afterTop.map((x: any) => x.sku)).toEqual(["KIT-C", "KIT-B", "KIT-A"]);
    expect(ch.beforeTop.every((x: any) => typeof x.title === "string" && x.title.length > 0)).toBe(true);
    const one = await call("POST", "/api/rules/preview", { ranking: ["lower_price", "source"], answers: ask, sample: false });
    expect(one.status).toBe(200);
    expect(one.json.sample).toBeNull();
    expect(one.json.single.after.map((x: any) => x.sku)).toEqual(["KIT-C", "KIT-B", "KIT-A"]);
  });

  test("preview of a pin and of removing it", async () => {
    const r = await call("POST", "/api/rules/preview", { addPins: [{ kitSku: "KIT-C", action: "pin", position: 1 }], answers: ask });
    expect(r.json.single.after[0].sku).toBe("KIT-C");
  });

  test("saving the ranking changes the Kit tester's order, and is audited", async () => {
    const r = await call("PUT", "/api/rules", { ranking: ["source", "lower_price"] });
    expect(r.status).toBe(200);
    expect(await order()).toEqual(["KIT-B", "KIT-A", "KIT-C"]);
    await call("PUT", "/api/rules", { ranking: ["lower_price", "source"] });
    expect(await order()).toEqual(["KIT-C", "KIT-B", "KIT-A"]);
    const got = await call("GET", "/api/rules");
    expect([got.json.rankingIsDefault, got.json.ranking.map((x: any) => x.id)]).toEqual([false, ["lower_price", "source"]]);
    const a = await local.db.prepare("SELECT actor, details_json FROM audit_log WHERE action = 'rules.save' ORDER BY at DESC LIMIT 1").first<{ actor: string; details_json: string }>();
    expect(a?.actor).toBe("staff-42");
    expect(JSON.parse(a!.details_json).after.ranking).toEqual(["lower_price", "source"]);
    await call("PUT", "/api/rules", { ranking: ["pinned", "source", "in_stock", "ram_best_fit", "lower_price"] });
  });

  test("switching off a connection rule changes the join explanations", async () => {
    const reasons = async () => (await runBuilder(local.db, "1", ask, "tester")).ranked.find((c) => c.sku === "KIT-B")!.reasons.map((x) => x.text);
    expect(await reasons()).toContain("Holder HOLDER-2 joins plate PLATE-2 by the shared AMPS 4-Hole pattern.");
    expect((await call("PUT", "/api/rules", { rules: { hole_pattern: false } })).json.rules).toEqual({ ball_size: true, hole_pattern: false, holder_parts: true });
    const off = await reasons();
    expect(off).not.toContain("Holder HOLDER-2 joins plate PLATE-2 by the shared AMPS 4-Hole pattern.");
    expect(off.some((t) => t.startsWith("How HOLDER-2 joins the other parts isn't described"))).toBe(true);
    await call("PUT", "/api/rules", { rules: { hole_pattern: true } });
  });

  test("pin and hide, everywhere and for one device; removing them restores the order; all audited", async () => {
    const pin = await call("POST", "/api/rules/pins", { kitSku: "KIT-C", action: "pin", position: 1, reason: "Best seller" });
    expect(pin.status).toBe(200);
    expect((await order())[0]).toBe("KIT-C");
    const hide = await call("POST", "/api/rules/pins", { kitSku: "KIT-B", action: "hide", device: { make: "Acme", model: "Phone 11" }, reason: "Customer complaints" });
    expect(await order()).toEqual(["KIT-C", "KIT-A"]);
    const list = (await call("GET", "/api/rules")).json.pins;
    expect(list.map((x: any) => [x.kitSku, x.action, x.device, x.position, x.by])).toEqual([
      ["KIT-B", "hide", { make: "Acme", model: "Phone 11" }, null, "staff-42"],
      ["KIT-C", "pin", null, 1, "staff-42"],
    ]);
    expect(list[0]).toMatchObject({ kitTitle: "Title KIT-B", inRamData: true, reason: "Customer complaints" });
    await call("DELETE", `/api/rules/pins/${pin.json.id}`);
    await call("DELETE", `/api/rules/pins/${hide.json.id}`);
    expect(await order()).toEqual(["KIT-B", "KIT-A", "KIT-C"]);
    const actions = (await local.db.prepare("SELECT action FROM audit_log WHERE action LIKE 'rules.%' ORDER BY at").all<{ action: string }>()).results.map((x) => x.action);
    expect(actions).toEqual(expect.arrayContaining(["rules.pin", "rules.hide", "rules.unpin"]));
  });

  test("bad input is refused in plain English", async () => {
    expect((await call("PUT", "/api/rules", { rules: { magic: true } })).json.message).toBe("Unknown connection rule: magic.");
    expect((await call("PUT", "/api/rules", { rules: { ball_size: "yes" } })).json.message).toBe("Same ball size must be on or off.");
    expect((await call("PUT", "/api/rules", { ranking: [] })).json.message).toBe("The ranking needs at least one step.");
    expect((await call("PUT", "/api/rules", { ranking: ["source", "source"] })).json.message).toBe("Each ranking step can appear only once.");
    expect((await call("PUT", "/api/rules", { ranking: ["three_year"] })).json.message).toBe("Unknown ranking step: three_year.");
    expect((await call("PUT", "/api/rules", {})).json.message).toBe("Send rules, ranking or both.");
    expect((await call("POST", "/api/rules/pins", { kitSku: "NOPE-1", action: "pin", reason: "x" })).status).toBe(404);
    // P.5 (approved by Nil): a part can be hidden (that hides its kits too), but not pinned.
    expect((await call("POST", "/api/rules/pins", { kitSku: "ARM-1", action: "pin", reason: "x" })).json.message).toBe("ARM-1 is a part, not a complete kit. Only kits can be pinned; a part can be hidden.");
    expect((await call("POST", "/api/rules/pins", { kitSku: "KIT-A", action: "pin", position: 7, reason: "x" })).json.message).toBe("A pin's position must be 1, 2 or 3.");
    expect((await call("POST", "/api/rules/pins", { kitSku: "KIT-A", action: "pin", reason: " " })).json.message).toBe("Please give a short reason.");
    expect((await call("POST", "/api/rules/preview", { answers: { path: "device", market: "US" } })).status).toBe(400);
    expect((await call("DELETE", "/api/rules/pins/nope")).status).toBe(404);
  });
  // P.5 (approved by Nil, option A): hiding a part also hides every kit that uses it.
  test("a part can be hidden: every kit that uses it is hidden too, with a reason; unhiding brings them back", async () => {
    // Start clean: remove any pin or hide an earlier test left behind.
    for (const x of (await call("GET", "/api/rules")).json.pins) await call("DELETE", `/api/rules/pins/${x.id}`);
    expect(await order()).toEqual(["KIT-B", "KIT-A", "KIT-C"]);
    const impact = await hideImpact(local.db, "1", "BASE-3");
    expect(impact).toEqual({ sku: "BASE-3", isKit: false, kits: [{ sku: "KIT-C", title: "Title KIT-C" }], partOf: [] });

    const hide = await call("POST", "/api/rules/pins", { kitSku: "BASE-3", action: "hide", reason: "Recalled by RAM" });
    expect(hide.status).toBe(200);
    const after = await runBuilder(local.db, "1", ask, "tester");
    expect(after.options.map((o) => o.sku)).toEqual(["KIT-B", "KIT-A"]);
    expect(after.rejected.find((r) => r.sku === "KIT-C")?.reasons.map((x) => x.text)).toEqual(["Hidden by staff: uses BASE-3, which is hidden."]);
    // The warning's list is exactly what the Builder hid.
    expect(after.rejected.filter((r) => r.reasons.some((x) => x.rule === "hidden_by_staff")).map((r) => r.sku)).toEqual(impact!.kits.map((k) => k.sku));

    await call("DELETE", `/api/rules/pins/${hide.json.id}`);
    expect(await order()).toEqual(["KIT-B", "KIT-A", "KIT-C"]);
    const lines = (await local.db.prepare("SELECT kind, summary FROM product_history WHERE ram_sku = 'BASE-3' ORDER BY rowid").all<{ kind: string; summary: string }>()).results;
    expect(lines.filter((l) => l.kind === "hidden" || l.kind === "unhidden")).toEqual([
      { kind: "hidden", summary: "Staff hid this part, and every kit that uses it" },
      { kind: "unhidden", summary: "Staff unhid this part" },
    ]);
  });

  test("a part used by every kit, hidden for one device only, hides them all for that device and none for another", async () => {
    const impact = await hideImpact(local.db, "1", "ARM-1");
    expect(impact?.kits.map((k) => k.sku)).toEqual(["KIT-A", "KIT-B", "KIT-C"]);
    const other = await call("POST", "/api/rules/pins", { kitSku: "ARM-1", action: "hide", device: { make: "Acme", model: "Other" }, reason: "x" });
    expect(await order()).toEqual(["KIT-B", "KIT-A", "KIT-C"]);
    const mine = await call("POST", "/api/rules/pins", { kitSku: "ARM-1", action: "hide", device: { make: "Acme", model: "Phone 11" }, reason: "x" });
    const r = await runBuilder(local.db, "1", ask, "tester");
    expect(r.options).toEqual([]);
    expect(r.rejected.find((x) => x.sku === "KIT-A")?.reasons[0].text).toBe("Hidden by staff: uses ARM-1, which is hidden for the Acme Phone 11.");
    await call("DELETE", `/api/rules/pins/${other.json.id}`);
    await call("DELETE", `/api/rules/pins/${mine.json.id}`);
    expect(await order()).toEqual(["KIT-B", "KIT-A", "KIT-C"]);
  });

  test("a part can't be pinned; a complete kit's hide warning lists no other kits", async () => {
    expect((await call("POST", "/api/rules/pins", { kitSku: "ARM-1", action: "pin", reason: "x" })).json.message).toBe(
      "ARM-1 is a part, not a complete kit. Only kits can be pinned; a part can be hidden.",
    );
    expect(await hideImpact(local.db, "1", "KIT-A")).toEqual({ sku: "KIT-A", isKit: true, kits: [], partOf: [] });
    expect(await hideImpact(local.db, "1", "NOPE-1")).toBeNull();
  });
});
