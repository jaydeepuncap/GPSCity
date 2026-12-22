// Admin API for the question list (admin screen 9, R14). Mounted under
// /api/question-flow, behind the App Bridge session-token check.
//
//   GET /api/question-flow        → the live (published) list and the current
//                                   draft, if any
//   GET /api/question-flow/answers?path=&question=&market=US&search=&offset=&limit=
//                                 → every answer of one question in the draft
//                                   (or the live list when there's no draft):
//                                   kits, wording, pin, hide, "only here" counts;
//                                   long lists searched and paged
//   GET /api/question-flow/component-types?market=US
//                                 → RAM part types per component group in the
//                                   draft (or live list), with parts GPS City
//                                   sells, and the part types in no group
//   POST /api/question-flow/check → the dead-end check on the draft (or the
//                                   live list): every path and answer walked
//                                   with the shoppers' rules; what blocks
//                                   publishing and what only needs a look
//   PUT /api/question-flow/draft  → save the draft: { flow, expectedRevision }.
//                                   Checked first (plain-English problems, nothing
//                                   saved); refused if someone saved a newer draft.
//
// Saving a draft never changes what shoppers see. Staff are recorded by their
// Shopify user ID only (decision Q5).

import { Hono, type Context } from "hono";
import type { HonoEnv } from "../env";
import { getDraft, getPublishedFlow, saveDraft } from "../builder/question-flow-store";
import { getFactsData } from "../builder/question-facts-data";
import { getLiveImportId } from "../import/write";
import { adminAnswers, pageAnswers } from "../../engine/questions/answers";
import { componentMap } from "../../engine/questions/component-map";
import { checkDeadEnds } from "../../engine/questions/dead-ends";
import { ENGINE_SETTINGS_KEY, mergeSettings, setting } from "../builder/engine-data";
import type { EngineSettings } from "../../engine/types";
import type { FactId } from "../../engine/questions/flow";
import type { Market } from "../../engine/types";

const MAX_PAGE = 200;

/** Values RAM's live data has for a short-list question, even without kits on offer (listed greyed out). */
async function ramValues(db: D1Database, fact: FactId): Promise<string[]> {
  const importId = await getLiveImportId(db, "shopify");
  if (!importId) return [];
  if (fact === "device.type") {
    const r = await db
      .prepare("SELECT DISTINCT d.types AS v FROM import_products i JOIN ram_version_devices d ON d.hash = i.hash WHERE i.import_id = ? AND d.types <> ''")
      .bind(importId)
      .all<{ v: string }>();
    return [...new Set(r.results.flatMap((x) => x.v.split("|")).map((x) => x.trim()).filter(Boolean))];
  }
  if (fact === "location.area" || fact === "location.spot") {
    const col = fact === "location.area" ? "l.area" : "l.spot";
    const r = await db
      .prepare(`SELECT DISTINCT ${col} AS v FROM import_products i JOIN ram_version_locations l ON l.hash = i.hash WHERE i.import_id = ? AND ${col} IS NOT NULL AND ${col} <> ''`)
      .bind(importId)
      .all<{ v: string }>();
    return r.results.map((x) => x.v.trim()).filter(Boolean);
  }
  return [];
}

const staff = (c: Context<HonoEnv>) => c.get("staffUserId") ?? "staff";

export const questionFlowRoutes = new Hono<HonoEnv>();

questionFlowRoutes.get("/", async (c) => {
  const [live, draft] = await Promise.all([getPublishedFlow(c.env.DB), getDraft(c.env.DB)]);
  return c.json({
    live: { version: live.version, flow: live.flow, publishedBy: live.publishedBy, publishedAt: live.publishedAt, source: live.source },
    draft: draft.draft,
    draftProblems: draft.problems,
    /** The stored draft's revision (0 = none): send it as expectedRevision to save over it */
    draftRevision: draft.revision,
    you: staff(c),
  });
});

questionFlowRoutes.put("/draft", async (c) => {
  const body = (await c.req.json().catch(() => null)) as { flow?: unknown; expectedRevision?: unknown } | null;
  if (!body || typeof body !== "object") return c.json({ error: "bad_request", message: "Send the draft as JSON." }, 400);
  const expected = body.expectedRevision;
  if (typeof expected !== "number" || !Number.isInteger(expected) || expected < 0) {
    return c.json({ error: "bad_request", message: "expectedRevision must be the draft's revision you started from (0 when there was no draft)." }, 400);
  }
  const result = await saveDraft(c.env.DB, { flow: body.flow, expectedRevision: expected, staffId: staff(c) });
  if (result.status === "invalid") {
    return c.json({ error: "invalid_flow", message: "The draft wasn't saved. Please fix these first:", problems: result.problems }, 422);
  }
  if (result.status === "conflict") {
    return c.json({ error: "conflict", message: "Someone else saved a newer draft; reload to see it. Your changes weren't saved.", current: result.current }, 409);
  }
  return c.json({ draft: result.draft });
});

questionFlowRoutes.get("/answers", async (c) => {
  const path = c.req.query("path") ?? "";
  const question = c.req.query("question") ?? "";
  const market = (c.req.query("market") ?? "US") as Market;
  if (market !== "US" && market !== "CA") return c.json({ error: "bad_request", message: "market must be US or CA." }, 400);
  const offset = Number(c.req.query("offset") ?? 0);
  const limit = Number(c.req.query("limit") ?? 100);
  if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE) {
    return c.json({ error: "bad_request", message: `offset must be 0 or more, and limit from 1 to ${MAX_PAGE}.` }, 400);
  }
  const search = (c.req.query("search") ?? "").slice(0, 100);

  const db = c.env.DB;
  const [live, draft, data] = await Promise.all([getPublishedFlow(db), getDraft(db), getFactsData(db)]);
  const flow = draft.draft?.flow ?? live.flow;
  const q = flow.paths.find((p) => p.id === path)?.questions.find((x) => x.id === question);
  if (!q) return c.json({ error: "not_found", message: `There's no question "${question}" on the "${path}" path.` }, 404);

  const result = adminAnswers(flow, path, question, data.facts[market], await ramValues(db, q.uses));
  if (!result) return c.json({ error: "not_found", message: `There's no question "${question}" on the "${path}" path.` }, 404);
  const long = result.question.list === "long";
  const page = long ? pageAnswers(result.answers, search, offset, limit) : { answers: result.answers, total: result.answers.length };
  return c.json({
    from: draft.draft ? "draft" : "live",
    market,
    question: result.question,
    items: result.items,
    sameAs: result.sameAs,
    answers: page.answers,
    total: page.total,
    offset: long ? offset : 0,
    search: long ? search : "",
  });
});

questionFlowRoutes.get("/component-types", async (c) => {
  const market = (c.req.query("market") ?? "US") as Market;
  if (market !== "US" && market !== "CA") return c.json({ error: "bad_request", message: "market must be US or CA." }, 400);
  const db = c.env.DB;
  const [live, draft, data] = await Promise.all([getPublishedFlow(db), getDraft(db), getFactsData(db)]);
  const flow = draft.draft?.flow ?? live.flow;
  return c.json({ from: draft.draft ? "draft" : "live", market, ...componentMap(flow, data.facts[market]) });
});

questionFlowRoutes.post("/check", async (c) => {
  const db = c.env.DB;
  const t0 = Date.now();
  const [live, draft, data, settings] = await Promise.all([
    getPublishedFlow(db),
    getDraft(db),
    getFactsData(db),
    setting<Partial<EngineSettings>>(db, ENGINE_SETTINGS_KEY).then(mergeSettings),
  ]);
  const flow = draft.draft?.flow ?? live.flow;
  const report = checkDeadEnds(flow, data.facts.US, settings.enabledPaths);
  return c.json({ from: draft.draft ? "draft" : "live", draftRevision: draft.revision, market: "US", ...report, tookMs: Date.now() - t0 });
});
