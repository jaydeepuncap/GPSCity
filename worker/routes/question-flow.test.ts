import { Hono } from "hono";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import type { HonoEnv } from "../env";
import { addStore, openLocalDb, type LocalDb } from "../test-support/local-db";
import { defaultFlow } from "../../engine/questions/flow";
import { clearQuestionFlowCache, getPublishedFlow } from "../builder/question-flow-store";
import { clearFactsCache } from "../builder/question-facts-data";
import { clearEngineCache } from "../builder/engine-data";
import { runImport } from "../import/run";
import { upsertVariantRows } from "../matching/bulk";
import { questionFlowRoutes } from "./question-flow";
import { overviewRoutes } from "./overview";

// Local D1 with every migration applied. The session check is stubbed as in the
// other route tests: the staff user id comes from a header here.

let local: LocalDb;
const app = new Hono<HonoEnv>();
app.use("*", async (c, next) => {
  c.set("staffUserId", c.req.header("x-test-staff") ?? "101");
  c.set("shopId", "1");
  await next();
});
app.route("/api/question-flow", questionFlowRoutes);
app.route("/api/overview", overviewRoutes);
const call = async (method: string, path: string, body?: unknown, staff = "101") => {
  const r = await app.request(
    path,
    { method, headers: { "content-type": "application/json", "x-test-staff": staff }, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) },
    { DB: local.db } as unknown as HonoEnv["Bindings"],
  );
  return { status: r.status, json: (await r.json()) as any };
};
const edited = (title: string) => {
  const f = defaultFlow();
  f.paths[0].questions[0].title = { en: title };
  return f;
};

describe("question list admin API (made-up edits)", () => {
  beforeAll(async () => {
    local = await openLocalDb();
    await addStore(local.db);
  }, 60_000);
  afterAll(async () => {
    await local?.close();
  });
  beforeEach(async () => {
    clearQuestionFlowCache();
    await local.db.prepare("DELETE FROM question_flow_draft").run();
    await local.db.prepare("DELETE FROM question_flow_versions").run();
  });

  test("reading: the live list (version 1, the approved defaults), no draft yet", async () => {
    const r = await call("GET", "/api/question-flow");
    expect(r.status).toBe(200);
    expect(r.json.live).toMatchObject({ version: 1, publishedBy: "system", source: "database" });
    expect(r.json.live.flow).toEqual(defaultFlow());
    expect(r.json).toMatchObject({ draft: null, draftProblems: [], draftRevision: 0, you: "101" });
  });

  test("saving a first draft: checked, saved as revision 1, based on the live version, by staff ID", async () => {
    await call("GET", "/api/question-flow"); // makes version 1
    const r = await call("PUT", "/api/question-flow/draft", { flow: edited("Pick your device type"), expectedRevision: 0 });
    expect(r.status).toBe(200);
    expect(r.json.draft).toMatchObject({ basedOnVersion: 1, revision: 1, updatedBy: "101" });
    expect(r.json.draft.flow.paths[0].questions[0].title).toEqual({ en: "Pick your device type" });
    const again = await call("GET", "/api/question-flow");
    expect(again.json.draft.revision).toBe(1);
  });

  test("saving a draft never changes what shoppers see", async () => {
    const before = await getPublishedFlow(local.db, "1");
    await call("PUT", "/api/question-flow/draft", { flow: edited("Pick your device type"), expectedRevision: 0 });
    clearQuestionFlowCache();
    const after = await getPublishedFlow(local.db, "1");
    expect(after.version).toBe(before.version);
    expect(after.flow).toEqual(defaultFlow());
  });

  test("each save moves the revision on", async () => {
    await call("PUT", "/api/question-flow/draft", { flow: edited("A"), expectedRevision: 0 });
    const r = await call("PUT", "/api/question-flow/draft", { flow: edited("B"), expectedRevision: 1 });
    expect(r.json.draft).toMatchObject({ revision: 2 });
    expect(r.json.draft.flow.paths[0].questions[0].title).toEqual({ en: "B" });
  });

  test("two staff at once: the second save is refused, nothing is overwritten", async () => {
    await call("PUT", "/api/question-flow/draft", { flow: edited("A"), expectedRevision: 0 }, "101");
    expect((await call("PUT", "/api/question-flow/draft", { flow: edited("From 101"), expectedRevision: 1 }, "101")).status).toBe(200);
    const late = await call("PUT", "/api/question-flow/draft", { flow: edited("From 202"), expectedRevision: 1 }, "202");
    expect(late.status).toBe(409);
    expect(late.json).toMatchObject({ error: "conflict", message: "Someone else saved a newer draft; reload to see it. Your changes weren't saved.", current: { revision: 2, updatedBy: "101" } });
    // Starting a "new" draft when one already exists is refused the same way.
    expect((await call("PUT", "/api/question-flow/draft", { flow: edited("New"), expectedRevision: 0 }, "202")).status).toBe(409);
    const now = await call("GET", "/api/question-flow");
    expect(now.json.draft.flow.paths[0].questions[0].title).toEqual({ en: "From 101" });
  });

  test("a draft that breaks the rules is refused with the checker's plain-English problems; nothing saved", async () => {
    const bad = defaultFlow();
    const device = bad.paths.find((p) => p.id === "device")!;
    [device.questions[1], device.questions[2]] = [device.questions[2], device.questions[1]]; // Model before Make
    const r = await call("PUT", "/api/question-flow/draft", { flow: bad, expectedRevision: 0 });
    expect(r.status).toBe(422);
    expect(r.json.error).toBe("invalid_flow");
    expect(r.json.message).toBe("The draft wasn't saved. Please fix these first:");
    expect(r.json.problems.some((p: string) => p.includes('"Make" must be question 2'))).toBe(true);
    expect((await call("GET", "/api/question-flow")).json.draft).toBeNull();
  });

  test("bad requests are refused in plain English", async () => {
    expect((await call("PUT", "/api/question-flow/draft", "not json")).json).toEqual({ error: "bad_request", message: "Send the draft as JSON." });
    for (const expectedRevision of [undefined, -1, 1.5, "1"]) {
      const r = await call("PUT", "/api/question-flow/draft", { flow: defaultFlow(), expectedRevision });
      expect(r.status).toBe(400);
      expect(r.json.message).toBe("expectedRevision must be the draft's revision you started from (0 when there was no draft).");
    }
    const missing = await call("PUT", "/api/question-flow/draft", { expectedRevision: 0 });
    expect(missing.status).toBe(422);
    expect(missing.json.problems).toEqual(["The question list is missing or isn't in the right format."]);
  });

  test("a stored draft that fails the checker is reported, never used, and can be saved over", async () => {
    await local.db.prepare("INSERT INTO question_flow_draft (shop_id, id, flow_json, based_on_version, revision, updated_by) VALUES ('1', 1, '{\"broken\":true}', 1, 3, '101')").run();
    const r = await call("GET", "/api/question-flow");
    expect(r.json.draft).toBeNull();
    expect(r.json.draftProblems.length).toBeGreaterThan(0);
    expect(r.json.draftRevision).toBe(3);
    // It can be saved over with its revision.
    const fixed = await call("PUT", "/api/question-flow/draft", { flow: edited("Fixed"), expectedRevision: 3 });
    expect(fixed.json.draft).toMatchObject({ revision: 4 });
  });
});

describe("answers of one question (made-up import)", () => {
  const mf = (key: string, value: unknown) => ({ namespace: "ss_context", key, value });
  const kitP = (sku: string, n: number, model: string, place: string) => ({
    handle: sku,
    title: sku,
    tags: [],
    variants: [{ sku, barcode: String(700 + n), price: "1", metafields: [mf("solution_type", "Complete kits"), mf("device_make_model", `Phone>Acme>${model}`), mf("vehicle", place), mf("mount_function", "Suction Cup")] }],
  });
  const products = [
    kitP("KIT-1", 1, "Phone 11", "Car & Truck>Windshield"),
    kitP("KIT-2", 2, "Phone 11", "Boat>Rail"),
    kitP("KIT-3", 3, "Phone 12", "Car & Truck>Dashboard"),
    // In RAM's data, but GPS City doesn't sell it: its place has no kits on offer.
    kitP("KIT-4", 4, "Phone 12", "Aircraft>Yoke"),
  ];
  // Loose parts (Component path): one in a default group, two in none, one GPS City doesn't sell.
  const partP = (sku: string, n: number, type: string) => ({ handle: sku, title: sku, tags: [], variants: [{ sku, barcode: String(800 + n), price: "1", metafields: [mf("solution_type", "Components"), mf("part_type", type)] }] });
  const parts = [partP("ARM-1", 1, "Socket Arm"), partP("HITCH-1", 2, "Hitch Mount"), partP("HITCH-2", 3, "Hitch Mount"), partP("CLAMP-1", 4, "Clamp")];
  const variant = (n: number, sku: string) => [`gid://shopify/ProductVariant/${n}`, `gid://shopify/Product/${n}`, `h-${n}`, sku, "RAM Mount", "ACTIVE", `G${n}`, null, sku, null, 1, "20", "25", null];

  beforeAll(async () => {
    local = await openLocalDb();
    await addStore(local.db);
    clearEngineCache();
    clearFactsCache();
    clearQuestionFlowCache();
    await upsertVariantRows(local.db, [...products.slice(0, 3), ...parts.slice(0, 3)].map((x, i) => variant(i + 1, x.variants[0].sku)) as never, Date.now(), { shopId: "1", actor: "system" });
    const all = [...products, ...parts];
    const feedText = JSON.stringify({ metadata: { generated_at: "2026-12-18T02:00:00-08:00", total_products: all.length }, products: all });
    const r = await runImport(local.db, new Response(feedText).body as ReadableStream<Uint8Array>, { feedType: "shopify", source: "file", startedBy: "test" });
    expect(r.status).toBe("live");
  }, 60_000);
  afterAll(async () => {
    await local?.close();
    clearEngineCache();
    clearFactsCache();
    clearQuestionFlowCache();
  });

  test("Where: each place with its kits; a place in RAM's data with no kits on offer is greyed out", async () => {
    const r = await call("GET", "/api/question-flow/answers?path=device&question=where");
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ from: "live", market: "US", items: 3, question: { id: "where", list: "short" } });
    expect(r.json.answers.map((a: any) => `${a.label} (${a.kits})${a.noKits ? " no-kits" : ""}`)).toEqual(["Car & Truck (2)", "Boat (1)", "Aircraft (0) no-kits"]);
  });

  test("the draft is used when there is one", async () => {
    const f = defaultFlow();
    f.paths[0].questions.find((q) => q.id === "where")!.answers.hidden = ["Boat"];
    expect((await call("PUT", "/api/question-flow/draft", { flow: f, expectedRevision: 0 })).status).toBe(200);
    const r = await call("GET", "/api/question-flow/answers?path=device&question=where");
    expect(r.json.from).toBe("draft");
    expect(r.json.answers.find((a: any) => a.ramValue === "Boat")).toMatchObject({ hidden: true, onlyHere: 1 });
    await local.db.prepare("DELETE FROM question_flow_draft").run();
  });

  test("a long list (Model) is searched and paged", async () => {
    const r = await call("GET", "/api/question-flow/answers?path=device&question=model&search=12&limit=1");
    expect(r.json).toMatchObject({ total: 1, offset: 0, search: "12" });
    expect(r.json.answers.map((a: any) => `${a.label} [${a.context.join()}] (${a.kits})`)).toEqual(["Phone 12 [Acme] (1)"]);
  });

  test("kit details: what staff's own questions can go by, with the kits behind each value", async () => {
    const r = await call("GET", "/api/question-flow/kit-details?market=US");
    expect(r.status).toBe(200);
    // By path, without the Component path: it has no kits. Only kits shoppers can reach there count.
    expect(Object.keys(r.json.paths)).toEqual(["device", "vehicle"]);
    const { items, details } = r.json.paths.device;
    expect(items).toBeGreaterThan(0);
    expect(Object.keys(details)).toEqual(["mount", "ball", "arm"]);
    for (const d of Object.values(details) as any[]) expect(d.groups.flatMap((g: any) => g.kits)).toHaveLength(items);
    expect((await call("GET", "/api/question-flow/kit-details?market=UK")).status).toBe(400);
  });

  test("component types: each group's RAM part types with parts sold, and the part types in no group", async () => {
    const r = await call("GET", "/api/question-flow/component-types");
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ from: "live", market: "US", parts: 3, unmappedParts: 2, noType: 0 });
    expect(r.json.groups.find((g: any) => g.id === "socket_arm")).toEqual({ id: "socket_arm", name: "Socket Arm", labels: [{ label: "Socket Arm", parts: 1 }], parts: 1 });
    // "Clamp" is only on a part GPS City doesn't sell, so it isn't listed.
    expect(r.json.unmapped).toEqual([{ label: "Hitch Mount", parts: 2 }]);
    expect((await call("GET", "/api/question-flow/component-types?market=UK")).status).toBe(400);
  });

  test("the Overview says when RAM part types are in no group, with a link to Question flow", async () => {
    const text = '1 RAM part type isn\'t in a component group ("Hitch Mount"), so shoppers can\'t find those 2 parts by type.';
    // The Component path is off by default: a quieter note.
    let r = await call("GET", "/api/overview");
    expect(r.json.attention).toContainEqual({ level: "info", text: `${text} This matters once the Component path is switched on.`, screen: "question-flow" });
    await local.db.prepare("INSERT OR REPLACE INTO settings (shop_id, key, value_json, updated_at) VALUES ('1', 'engine_settings', ?, 0)").bind(JSON.stringify({ enabledPaths: ["device", "component"] })).run();
    r = await call("GET", "/api/overview");
    expect(r.json.attention).toContainEqual({ level: "warning", text, screen: "question-flow" });
    await local.db.prepare("DELETE FROM settings WHERE key = 'engine_settings'").run();
  });

  test("the dead-end check: the live list passes; a draft hiding every place without Not sure is blocked", async () => {
    let r = await call("POST", "/api/question-flow/check");
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ from: "live", market: "US", ok: true, findings: [] });
    expect(r.json.walks.map((w: any) => [w.path, w.on])).toEqual([
      ["device", true],
      ["vehicle", true],
      ["component", false],
    ]);
    const f = defaultFlow();
    const where = f.paths[0].questions.find((q) => q.id === "where")!;
    where.answers.hidden = ["Car & Truck", "Boat"];
    where.notSure = false;
    f.settings.stopAtKits = 0; // only 3 kits here: with "stop at 3" Where is never reached
    expect((await call("PUT", "/api/question-flow/draft", { flow: f, expectedRevision: 0 })).status).toBe(200);
    r = await call("POST", "/api/question-flow/check");
    expect(r.json).toMatchObject({ from: "draft", draftRevision: 1, ok: false });
    expect(r.json.findings[0]).toMatchObject({ level: "blocker", path: "device", question: "where" });
    await local.db.prepare("DELETE FROM question_flow_draft").run();
  });

  test("bad requests are refused in plain English", async () => {
    expect((await call("GET", "/api/question-flow/answers?path=device&question=colour")).json).toEqual({ error: "not_found", message: 'There\'s no question "colour" on the "device" path.' });
    expect((await call("GET", "/api/question-flow/answers?path=device&question=where&market=UK")).status).toBe(400);
    expect((await call("GET", "/api/question-flow/answers?path=device&question=model&limit=500")).json.message).toBe("offset must be 0 or more, and limit from 1 to 200.");
  });

  /* ---- Publish, History, Restore, Discard (made-up edits on the made-up import) ---- */

  const saveEdit = async (change: (f: ReturnType<typeof defaultFlow>) => void, expectedRevision = 0, staff = "101") => {
    const f = (await call("GET", "/api/question-flow")).json;
    const flow = structuredClone(f.draft?.flow ?? f.live.flow);
    change(flow);
    const r = await call("PUT", "/api/question-flow/draft", { flow, expectedRevision }, staff);
    expect(r.status).toBe(200);
    return r.json.draft.revision as number;
  };

  test("Publish: the draft becomes the next version, with a plain summary; the draft is gone; History lists it", async () => {
    const rev = await saveEdit((f) => (f.paths[0].questions.find((q) => q.id === "where")!.title = { en: "Where will it go?" }));
    const r = await call("POST", "/api/question-flow/publish", { expectedRevision: rev });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ version: 2, summary: ['Reworded "Where will you mount it?" to "Where will it go?" (Device path)'] });
    const now = (await call("GET", "/api/question-flow")).json;
    expect(now.live).toMatchObject({ version: 2, publishedBy: "101" });
    expect(now.live.flow.paths[0].questions.find((q: any) => q.id === "where").title.en).toBe("Where will it go?");
    expect(now.draft).toBeNull();
    const h = (await call("GET", "/api/question-flow/history")).json;
    expect(h).toMatchObject({ total: 2, liveVersion: 2, you: "101" });
    expect(h.versions.map((v: any) => [v.version, v.publishedBy, v.restoredFrom, v.summary])).toEqual([
      [2, "101", null, ['Reworded "Where will you mount it?" to "Where will it go?" (Device path)']],
      [1, "system", null, ["The default steps approved on 21 Dec 2026"]],
    ]);
  });

  test("Publish is refused: no draft, an older revision, or no changes", async () => {
    expect((await call("POST", "/api/question-flow/publish", { expectedRevision: 1 })).json).toEqual({ error: "no_draft", message: "There's no saved draft to publish." });
    const rev = await saveEdit(() => {});
    expect((await call("POST", "/api/question-flow/publish", { expectedRevision: rev })).json).toEqual({
      error: "no_changes",
      message: "The draft is the same as the published list, so there's nothing to publish.",
    });
    const rev2 = await saveEdit((f) => (f.settings.stopAtKits = 4), rev, "202");
    const old = await call("POST", "/api/question-flow/publish", { expectedRevision: rev });
    expect(old.status).toBe(409);
    expect(old.json.message).toBe("Someone else changed the draft or published meanwhile; reload to see it. Nothing was published.");
    expect((await call("POST", "/api/question-flow/discard", { expectedRevision: rev2 })).json).toEqual({ status: "discarded" });
    expect((await call("GET", "/api/question-flow/history")).json.total).toBe(2);
  });

  test("Publish is blocked by a dead end, nothing changes; the check is saved and reused", async () => {
    const rev = await saveEdit((f) => {
      const w = f.paths[0].questions.find((q) => q.id === "where")!;
      w.answers.hidden = ["Car & Truck", "Boat"];
      w.notSure = false;
      f.settings.stopAtKits = 0;
    });
    expect((await call("GET", "/api/question-flow/check")).json.check).toBeNull();
    const r = await call("POST", "/api/question-flow/publish", { expectedRevision: rev });
    expect(r.status).toBe(422);
    expect(r.json).toMatchObject({ error: "blocked", message: "The dead-end check found problems that must be fixed first. Nothing was published.", check: { ok: false } });
    expect(r.json.check.findings[0]).toMatchObject({ level: "blocker", question: "where" });
    expect((await call("GET", "/api/question-flow")).json.live.version).toBe(2);
    // The check publish ran is saved for this exact draft: shown without running again.
    const saved = (await call("GET", "/api/question-flow/check")).json;
    expect(saved).toMatchObject({ from: "draft", draftRevision: rev, check: { ok: false, checkedBy: "101" } });
    expect((await call("POST", "/api/question-flow/check")).json.reused).toBe(true);
    expect((await call("POST", "/api/question-flow/discard", { expectedRevision: rev })).json.status).toBe("discarded");
  });

  test("Restore copies a version into the draft (never live at once); publishing it says it was restored", async () => {
    const r = await call("POST", "/api/question-flow/restore", { version: 1, expectedRevision: 0 });
    expect(r.status).toBe(200);
    expect(r.json.draft).toMatchObject({ restoredFrom: 1, basedOnVersion: 2, revision: 1 });
    expect((await call("GET", "/api/question-flow")).json.live.version).toBe(2);
    const p = await call("POST", "/api/question-flow/publish", { expectedRevision: 1 });
    expect(p.json).toMatchObject({ version: 3, summary: ["Restored version 1", 'Reworded "Where will it go?" to "Where will you mount it?" (Device path)'] });
    expect((await call("GET", "/api/question-flow/history?limit=1")).json.versions[0]).toMatchObject({ version: 3, restoredFrom: 1 });
  });

  test("Restore and Discard: plain refusals", async () => {
    expect((await call("POST", "/api/question-flow/restore", { version: 99, expectedRevision: 0 })).json).toEqual({ error: "not_found", message: "There's no version 99." });
    expect((await call("POST", "/api/question-flow/restore", { version: 1 })).status).toBe(400);
    const rev = await saveEdit((f) => (f.settings.stopAtKits = 5));
    expect((await call("POST", "/api/question-flow/restore", { version: 2, expectedRevision: 0 })).status).toBe(409);
    expect((await call("POST", "/api/question-flow/discard", { expectedRevision: rev + 1 })).status).toBe(409);
    expect((await call("POST", "/api/question-flow/discard", { expectedRevision: rev })).json.status).toBe("discarded");
    expect((await call("POST", "/api/question-flow/discard", { expectedRevision: rev })).json.error).toBe("no_draft");
    expect((await call("GET", "/api/question-flow/history?limit=500")).status).toBe(400);
  });
});
