// Admin API for the question list (admin screen 9, R14). Mounted under
// /api/question-flow, behind the App Bridge session-token check.
//
//   GET /api/question-flow        → the live (published) list and the current
//                                   draft, if any
//   PUT /api/question-flow/draft  → save the draft: { flow, expectedRevision }.
//                                   Checked first (plain-English problems, nothing
//                                   saved); refused if someone saved a newer draft.
//
// Saving a draft never changes what shoppers see. Staff are recorded by their
// Shopify user ID only (decision Q5).

import { Hono, type Context } from "hono";
import type { HonoEnv } from "../env";
import { getDraft, getPublishedFlow, saveDraft } from "../builder/question-flow-store";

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
