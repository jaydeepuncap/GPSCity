import { Hono } from "hono";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import type { HonoEnv } from "../env";
import { openLocalDb, type LocalDb } from "../test-support/local-db";
import { defaultFlow } from "../../engine/questions/flow";
import { clearQuestionFlowCache, getPublishedFlow } from "../builder/question-flow-store";
import { questionFlowRoutes } from "./question-flow";

// Local D1 with every migration applied. The session check is stubbed as in the
// other route tests: the staff user id comes from a header here.

let local: LocalDb;
const app = new Hono<HonoEnv>();
app.use("*", async (c, next) => {
  c.set("staffUserId", c.req.header("x-test-staff") ?? "101");
  await next();
});
app.route("/api/question-flow", questionFlowRoutes);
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
  });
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
    const before = await getPublishedFlow(local.db);
    await call("PUT", "/api/question-flow/draft", { flow: edited("Pick your device type"), expectedRevision: 0 });
    clearQuestionFlowCache();
    const after = await getPublishedFlow(local.db);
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
    await local.db.prepare("INSERT INTO question_flow_draft (id, flow_json, based_on_version, revision, updated_by) VALUES (1, '{\"broken\":true}', 1, 3, '101')").run();
    const r = await call("GET", "/api/question-flow");
    expect(r.json.draft).toBeNull();
    expect(r.json.draftProblems.length).toBeGreaterThan(0);
    expect(r.json.draftRevision).toBe(3);
    // It can be saved over with its revision.
    const fixed = await call("PUT", "/api/question-flow/draft", { flow: edited("Fixed"), expectedRevision: 3 });
    expect(fixed.json.draft).toMatchObject({ revision: 4 });
  });
});
