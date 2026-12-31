import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { addStore, openLocalDb, type LocalDb } from "../test-support/local-db";
import { defaultFlow } from "../../engine/questions/flow";
import { QUESTION_FLOW_CACHE_MS, VERSION_1_SUMMARY, clearQuestionFlowCache, getPublishedFlow } from "./question-flow-store";

// Local D1 with every migration applied (including 0005_question_flow).

const T0 = 1_800_000_000_000;
const later = (ms: number) => T0 + ms;

async function addVersion(db: D1Database, version: number, flowJson: string, by = "101") {
  await db
    .prepare("INSERT INTO question_flow_versions (shop_id, version, flow_json, summary, published_by) VALUES ('1', ?, ?, ?, ?)")
    .bind(version, flowJson, `Test version ${version}`, by)
    .run();
}
const versions = (db: D1Database) =>
  db.prepare("SELECT version, summary, published_by FROM question_flow_versions ORDER BY version").all<{ version: number; summary: string; published_by: string }>().then((r) => r.results);

describe("the published question list", () => {
  let local: LocalDb;
  beforeAll(async () => {
    local = await openLocalDb();
    await addStore(local.db);
  });
  afterAll(async () => {
    await local.close();
  });
  beforeEach(async () => {
    clearQuestionFlowCache();
    await local.db.prepare("DELETE FROM question_flow_versions").run();
    await local.db.prepare("DELETE FROM question_flow_draft").run();
  });

  test("the first read saves the approved default steps as version 1, published by system", async () => {
    const live = await getPublishedFlow(local.db, "1", T0);
    expect(live).toMatchObject({ version: 1, publishedBy: "system", source: "database" });
    expect(live.flow).toEqual(defaultFlow());
    expect(await versions(local.db)).toEqual([{ version: 1, summary: VERSION_1_SUMMARY, published_by: "system" }]);

    clearQuestionFlowCache();
    await getPublishedFlow(local.db, "1", T0);
    expect((await versions(local.db)).length).toBe(1);
  });

  test("two first reads at the same moment still make only one version 1", async () => {
    await Promise.all([getPublishedFlow(local.db, "1", T0), (clearQuestionFlowCache(), getPublishedFlow(local.db, "1", T0))]);
    expect((await versions(local.db)).map((v) => v.version)).toEqual([1]);
  });

  test("the highest version is live, and a new one reaches the Builder within 30 seconds", async () => {
    expect((await getPublishedFlow(local.db, "1", T0)).version).toBe(1);

    const changed = defaultFlow();
    changed.paths[0].questions[4].title.en = "Where will it go?";
    await addVersion(local.db, 2, JSON.stringify(changed));

    // Still the copy in memory for up to 30 seconds...
    expect((await getPublishedFlow(local.db, "1", later(QUESTION_FLOW_CACHE_MS - 1))).version).toBe(1);
    // ...then the new version.
    const live = await getPublishedFlow(local.db, "1", later(QUESTION_FLOW_CACHE_MS));
    expect(live.version).toBe(2);
    expect(live.flow.paths[0].questions[4].title.en).toBe("Where will it go?");
    expect(live.publishedBy).toBe("101");
  });

  test("a draft is never what shoppers get", async () => {
    const draft = defaultFlow();
    draft.paths[0].questions[4].title.en = "DRAFT wording";
    await local.db
      .prepare("INSERT INTO question_flow_draft (shop_id, id, flow_json, based_on_version, updated_by) VALUES ('1', 1, ?, 1, '101')")
      .bind(JSON.stringify(draft))
      .run();
    const live = await getPublishedFlow(local.db, "1", T0);
    expect(live.version).toBe(1);
    expect(live.flow.paths[0].questions[4].title.en).toBe("Where will you mount it?");
  });

  test("a stored version that fails the checker is not used: the last good one is kept", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect((await getPublishedFlow(local.db, "1", T0)).version).toBe(1);

      const broken = defaultFlow();
      broken.paths[0].questions.reverse(); // Model before Make, etc.
      await addVersion(local.db, 2, JSON.stringify(broken));
      const live = await getPublishedFlow(local.db, "1", later(QUESTION_FLOW_CACHE_MS));
      expect(live).toMatchObject({ version: 1, source: "fallback" });

      await addVersion(local.db, 3, "{not json");
      expect(await getPublishedFlow(local.db, "1", later(2 * QUESTION_FLOW_CACHE_MS))).toMatchObject({ version: 1, source: "fallback" });
      expect(errors).toHaveBeenCalledWith("[question-flow:read]", expect.stringMatching(/Published version 3 fails the checker/), expect.anything());
    } finally {
      errors.mockRestore();
    }
  });
});

describe("when the database can't be read", () => {
  test("the Builder keeps working with the default steps, and the problem is logged", async () => {
    clearQuestionFlowCache();
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const failing = {
      prepare() {
        throw new Error("D1 is unavailable");
      },
    } as unknown as D1Database;
    try {
      const live = await getPublishedFlow(failing, "1", T0);
      expect(live).toMatchObject({ version: 0, source: "fallback", publishedBy: "system" });
      expect(live.flow).toEqual(defaultFlow());
      expect(errors).toHaveBeenCalledWith("[question-flow:read]", "Error: D1 is unavailable");
    } finally {
      errors.mockRestore();
    }
  });
});
