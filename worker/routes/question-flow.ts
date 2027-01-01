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
//   GET /api/question-flow/kit-details?market=US
//                                 → what the answers of staff's own questions can go
//                                   by, for each path: RAM's values and the kits
//                                   behind them that shoppers can reach there
//   GET /api/question-flow/component-types?market=US
//                                 → RAM part types per component group in the
//                                   draft (or live list), with parts GPS City
//                                   sells, and the part types in no group
//   GET /api/question-flow/picture?id=  → the address of a picture staff chose
//                                   from Shopify's Files (the picker gives only its id)
//   POST /api/question-flow/check → the dead-end check on the draft (or the
//                                   live list): every path and answer walked
//                                   with the shoppers' rules; what blocks
//                                   publishing and what only needs a look
//   GET  /api/question-flow/check → the last check, if it was run on exactly the
//                                   draft (or live list) and data as they are now
//   POST /api/question-flow/publish  { expectedRevision }
//                                 → publish the saved draft as the next version,
//                                   if the dead-end check passes (re-run when the
//                                   draft or the data changed since)
//   GET  /api/question-flow/history?offset=&limit=  → published versions, newest first
//   POST /api/question-flow/restore  { version, expectedRevision }
//                                 → copy a version into the draft (never live at once)
//   POST /api/question-flow/discard  { expectedRevision } → delete the draft
//   PUT /api/question-flow/draft  → save the draft: { flow, expectedRevision }.
//                                   Checked first (plain-English problems, nothing
//                                   saved); refused if someone saved a newer draft.
//
// Saving a draft never changes what shoppers see. Staff are recorded by their
// Shopify user ID only (decision Q5).

import { Hono, type Context } from "hono";
import type { HonoEnv } from "../env";
import { shopIdOf, storeSetting } from "../lib/store";
import {
  discardDraft,
  flowHash,
  getDraft,
  getPublishedFlow,
  getSavedCheck,
  listVersions,
  publishDraft,
  readPublishedNow,
  restoreVersion,
  saveCheck,
  saveDraft,
} from "../builder/question-flow-store";
import { changeSummary } from "../../engine/questions/flow-diff";
import type { QuestionFlow } from "../../engine/questions/flow";
import { getFactsData } from "../builder/question-facts-data";
import { getLiveImportId } from "../import/write";
import { adminAnswers, pageAnswers } from "../../engine/questions/answers";
import { kitDetailLists } from "../../engine/questions/kit-details";
import { reachableKits } from "../../engine/questions/reach";
import { componentMap } from "../../engine/questions/component-map";
import { checkDeadEnds, type DeadEndReport } from "../../engine/questions/dead-ends";
import { ENGINE_SETTINGS_KEY, mergeSettings } from "../builder/engine-data";
import type { EngineSettings } from "../../engine/types";
import type { FlowQuestion } from "../../engine/questions/flow";
import type { Market } from "../../engine/types";
import { readPicture } from "../builder/answer-picture";
import { makeAdminGql } from "../matching/bulk";

const MAX_PAGE = 200;

/** Values RAM's live data has for a short-list question, even without kits on offer (listed greyed out). */
async function ramValues(db: D1Database, fact: FlowQuestion["uses"]): Promise<string[]> {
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
  const [live, draft] = await Promise.all([getPublishedFlow(c.env.DB, shopIdOf(c)), getDraft(c.env.DB, shopIdOf(c))]);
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
  const result = await saveDraft(c.env.DB, shopIdOf(c), { flow: body.flow, expectedRevision: expected, staffId: staff(c) });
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
  const [live, draft, data] = await Promise.all([getPublishedFlow(db, shopIdOf(c)), getDraft(db, shopIdOf(c)), getFactsData(db, shopIdOf(c))]);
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
    ...(result.makeModel ? { makeModel: result.makeModel } : {}),
    ...(result.vehicleInstead ? { vehicleInstead: result.vehicleInstead } : {}),
    answers: page.answers,
    total: page.total,
    offset: long ? offset : 0,
    search: long ? search : "",
  });
});

questionFlowRoutes.get("/picture", async (c) => {
  const r = await readPicture(makeAdminGql(c.env, c.get("shop")!), c.req.query("id") ?? "");
  if (r.status === "ok") return c.json({ picture: r.picture });
  return c.json({ error: r.status, message: r.message }, r.status === "bad_request" ? 400 : r.status === "not_found" ? 404 : 409);
});

questionFlowRoutes.get("/kit-details", async (c) => {
  const market = (c.req.query("market") ?? "US") as Market;
  if (market !== "US" && market !== "CA") return c.json({ error: "bad_request", message: "market must be US or CA." }, 400);
  const db = c.env.DB;
  const [live, draft, data] = await Promise.all([getPublishedFlow(db, shopIdOf(c)), getDraft(db, shopIdOf(c)), getFactsData(db, shopIdOf(c))]);
  const flow = draft.draft?.flow ?? live.flow;
  const paths = flow.paths.filter((p) => !p.questions.some((q) => q.uses.startsWith("component.")));
  return c.json({
    market,
    paths: Object.fromEntries(
      paths.map((p) => {
        const kits = reachableKits(flow, p.id, data.facts[market]);
        return [p.id, { items: kits.length, details: kitDetailLists(kits) }];
      }),
    ),
  });
});

questionFlowRoutes.get("/component-types", async (c) => {
  const market = (c.req.query("market") ?? "US") as Market;
  if (market !== "US" && market !== "CA") return c.json({ error: "bad_request", message: "market must be US or CA." }, 400);
  const db = c.env.DB;
  const [live, draft, data] = await Promise.all([getPublishedFlow(db, shopIdOf(c)), getDraft(db, shopIdOf(c)), getFactsData(db, shopIdOf(c))]);
  const flow = draft.draft?.flow ?? live.flow;
  return c.json({ from: draft.draft ? "draft" : "live", market, ...componentMap(flow, data.facts[market]) });
});

/**
 * The dead-end check for this list, with the RAM data and switched-on paths as
 * they are now. A saved result is reused only when all three are the same.
 */
async function deadEndCheck(db: D1Database, shopId: string, flow: QuestionFlow, staffId: string, run: boolean) {
  const [data, settings, saved] = await Promise.all([getFactsData(db, shopId), storeSetting<Partial<EngineSettings>>(db, shopId, ENGINE_SETTINGS_KEY).then(mergeSettings), getSavedCheck(db, shopId)]);
  const hash = await flowHash(flow);
  const paths = [...settings.enabledPaths].sort();
  if (saved && saved.flowHash === hash && saved.dataFingerprint === data.fingerprint && JSON.stringify([...saved.enabledPaths].sort()) === JSON.stringify(paths)) {
    return { report: saved.report as DeadEndReport, reused: true, checkedBy: saved.checkedBy, checkedAt: saved.checkedAt };
  }
  if (!run) return null;
  const report = checkDeadEnds(flow, data.facts.US, settings.enabledPaths);
  const checkedAt = Date.now();
  await saveCheck(db, shopId, { flowHash: hash, dataFingerprint: data.fingerprint, enabledPaths: paths, ok: report.ok, report, checkedBy: staffId, checkedAt });
  return { report, reused: false, checkedBy: staffId, checkedAt };
}

questionFlowRoutes.post("/check", async (c) => {
  const db = c.env.DB;
  const t0 = Date.now();
  const [live, draft] = await Promise.all([getPublishedFlow(db, shopIdOf(c)), getDraft(db, shopIdOf(c))]);
  const flow = draft.draft?.flow ?? live.flow;
  const r = (await deadEndCheck(db, shopIdOf(c), flow, staff(c), true))!;
  return c.json({ from: draft.draft ? "draft" : "live", draftRevision: draft.revision, market: "US", ...r.report, reused: r.reused, checkedBy: r.checkedBy, checkedAt: r.checkedAt, tookMs: Date.now() - t0 });
});

questionFlowRoutes.get("/check", async (c) => {
  const db = c.env.DB;
  const [live, draft] = await Promise.all([getPublishedFlow(db, shopIdOf(c)), getDraft(db, shopIdOf(c))]);
  const r = await deadEndCheck(db, shopIdOf(c), draft.draft?.flow ?? live.flow, staff(c), false);
  return c.json({ from: draft.draft ? "draft" : "live", draftRevision: draft.revision, check: r ? { ...r.report, checkedBy: r.checkedBy, checkedAt: r.checkedAt } : null });
});

const revisionOf = (body: unknown): number | null => {
  const v = (body as { expectedRevision?: unknown } | null)?.expectedRevision;
  return typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : null;
};
const CONFLICT = "Someone else changed the draft or published meanwhile; reload to see it.";

questionFlowRoutes.post("/publish", async (c) => {
  const db = c.env.DB;
  const body = await c.req.json().catch(() => null);
  const expected = revisionOf(body);
  if (expected === null || expected === 0) return c.json({ error: "bad_request", message: "expectedRevision must be the revision of the saved draft you're publishing." }, 400);
  const [draft, live] = await Promise.all([getDraft(db, shopIdOf(c)), readPublishedNow(db, shopIdOf(c))]);
  if (!draft.draft) {
    return draft.revision
      ? c.json({ error: "invalid_flow", message: "The saved draft can't be used. Please fix these first:", problems: draft.problems }, 422)
      : c.json({ error: "no_draft", message: "There's no saved draft to publish." }, 409);
  }
  if (draft.revision !== expected) return c.json({ error: "conflict", message: `${CONFLICT} Nothing was published.` }, 409);
  if (!live) return c.json({ error: "server_error", message: "The published list couldn't be read, so nothing was published. Try again." }, 500);

  const changes = changeSummary(live.flow, draft.draft.flow);
  if (!changes && !draft.draft.restoredFrom) return c.json({ error: "no_changes", message: "The draft is the same as the published list, so there's nothing to publish." }, 422);
  const summary = [draft.draft.restoredFrom ? `Restored version ${draft.draft.restoredFrom}` : "", changes].filter(Boolean).join("\n");

  const check = (await deadEndCheck(db, shopIdOf(c), draft.draft.flow, staff(c), true))!;
  if (!check.report.ok) {
    return c.json({ error: "blocked", message: "The dead-end check found problems that must be fixed first. Nothing was published.", check: check.report }, 422);
  }
  const r = await publishDraft(db, shopIdOf(c), { expectedRevision: expected, staffId: staff(c), summary, liveVersion: live.version });
  if (r.status === "no_draft") return c.json({ error: "no_draft", message: "There's no saved draft to publish." }, 409);
  if (r.status === "conflict") return c.json({ error: "conflict", message: `${CONFLICT} Nothing was published.` }, 409);
  return c.json({ version: r.version, summary: summary.split("\n"), checkReused: check.reused });
});

questionFlowRoutes.get("/history", async (c) => {
  const offset = Number(c.req.query("offset") ?? 0);
  const limit = Number(c.req.query("limit") ?? 50);
  if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 100) {
    return c.json({ error: "bad_request", message: "offset must be 0 or more, and limit from 1 to 100." }, 400);
  }
  const [list, live] = await Promise.all([listVersions(c.env.DB, shopIdOf(c), offset, limit), readPublishedNow(c.env.DB, shopIdOf(c))]);
  return c.json({ ...list, liveVersion: live?.version ?? null, offset, you: staff(c) });
});

questionFlowRoutes.post("/restore", async (c) => {
  const body = (await c.req.json().catch(() => null)) as { version?: unknown } | null;
  const expected = revisionOf(body);
  const version = body?.version;
  if (expected === null || typeof version !== "number" || !Number.isInteger(version) || version < 1) {
    return c.json({ error: "bad_request", message: "Send the version to restore and the draft's revision (0 when there's no draft)." }, 400);
  }
  const r = await restoreVersion(c.env.DB, shopIdOf(c), { version, expectedRevision: expected, staffId: staff(c) });
  if (r.status === "not_found") return c.json({ error: "not_found", message: `There's no version ${version}.` }, 404);
  if (r.status === "invalid") return c.json({ error: "invalid_flow", message: `Version ${version} doesn't pass today's checks, so it can't be restored:`, problems: r.problems }, 422);
  if (r.status === "conflict") return c.json({ error: "conflict", message: `${CONFLICT} Nothing was restored.` }, 409);
  return c.json({ draft: r.draft });
});

questionFlowRoutes.post("/discard", async (c) => {
  const expected = revisionOf(await c.req.json().catch(() => null));
  if (expected === null || expected === 0) return c.json({ error: "bad_request", message: "expectedRevision must be the revision of the draft you're discarding." }, 400);
  const r = await discardDraft(c.env.DB, shopIdOf(c), expected);
  if (r === "no_draft") return c.json({ error: "no_draft", message: "There's no draft to discard." }, 409);
  if (r === "conflict") return c.json({ error: "conflict", message: `${CONFLICT} Nothing was discarded.` }, 409);
  return c.json({ status: "discarded" });
});
