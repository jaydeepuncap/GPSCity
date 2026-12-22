// Question flow (R4a, R14): reading the PUBLISHED question list from the
// database. Shoppers (and the Kit tester's live view) always get the published
// version, never the draft staff are editing.
//
// - The highest version number in question_flow_versions is live.
// - The first time it's needed, the default list (engine/questions/default-flow.json,
//   the steps approved on 21 Dec 2026) is saved as version 1, published by "system".
// - It's kept in this Worker's memory for 30 seconds, so a newly published
//   version reaches shoppers within a minute without a database read per answer.
// - If the database can't be read, or a stored version fails the checker, the
//   last good version in memory is kept (or the default list if there is none).
//   The problem goes to the server log; the Builder keeps working.

import { checkFlow, defaultFlow, type QuestionFlow } from "../../engine/questions/flow";
import { logFailure } from "../lib/log";

export const QUESTION_FLOW_CACHE_MS = 30_000;
export const VERSION_1_SUMMARY = "The default steps approved on 21 Dec 2026";

export interface PublishedFlow {
  /** Version number; 0 only when the database couldn't be read and the default list is used */
  version: number;
  flow: QuestionFlow;
  publishedBy: string;
  publishedAt: number | null;
  /** "database", or "fallback" when the last good copy or the default list had to be used */
  source: "database" | "fallback";
}

let cache: { value: PublishedFlow; readAt: number } | null = null;

/** For tests: forget the copy in memory. */
export function clearQuestionFlowCache() {
  cache = null;
}

interface VersionRow {
  version: number;
  flow_json: string;
  published_by: string;
  published_at: number;
}

async function readLatest(db: D1Database): Promise<VersionRow | null> {
  return db
    .prepare("SELECT version, flow_json, published_by, published_at FROM question_flow_versions ORDER BY version DESC LIMIT 1")
    .first<VersionRow>();
}

/** Save the default list as version 1 if no version exists yet (safe to run twice at once). */
async function ensureVersion1(db: D1Database): Promise<void> {
  await db
    .prepare(
      `INSERT INTO question_flow_versions (version, flow_json, summary, published_by)
       SELECT 1, ?, ?, 'system' WHERE NOT EXISTS (SELECT 1 FROM question_flow_versions)`,
    )
    .bind(JSON.stringify(defaultFlow()), VERSION_1_SUMMARY)
    .run();
}

function fallback(): PublishedFlow {
  if (cache) return { ...cache.value, source: "fallback" };
  return { version: 0, flow: defaultFlow(), publishedBy: "system", publishedAt: null, source: "fallback" };
}

/** The question list shoppers get right now. */
export async function getPublishedFlow(db: D1Database, now: number = Date.now()): Promise<PublishedFlow> {
  if (cache && now - cache.readAt < QUESTION_FLOW_CACHE_MS) return cache.value;

  let row: VersionRow | null;
  try {
    row = await readLatest(db);
    if (!row) {
      await ensureVersion1(db);
      row = await readLatest(db);
    }
  } catch (err) {
    logFailure("question-flow:read", err);
    return fallback();
  }
  if (!row) {
    logFailure("question-flow:read", new Error("No published version after saving version 1"));
    return fallback();
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(row.flow_json);
  } catch {
    parsed = null;
  }
  const checked = checkFlow(parsed);
  if (!checked.ok) {
    logFailure("question-flow:read", new Error(`Published version ${row.version} fails the checker`), { problems: checked.problems.slice(0, 10) });
    return fallback();
  }

  const value: PublishedFlow = {
    version: row.version,
    flow: checked.flow,
    publishedBy: row.published_by,
    publishedAt: row.published_at,
    source: "database",
  };
  cache = { value, readAt: now };
  return value;
}

/* ---------------- The draft staff are editing (admin screen 9) ---------------- */
//
// One draft at a time (row id 1). Saving it never changes what shoppers see:
// only Publish does. Every save is checked by the same checker as the live
// list, and carries the revision it was based on, so two staff editing at
// once can't silently overwrite each other.

export interface DraftFlow {
  flow: QuestionFlow;
  /** The published version this draft started from */
  basedOnVersion: number;
  /** Goes up by one on every save */
  revision: number;
  updatedBy: string;
  updatedAt: number;
}

interface DraftRow {
  flow_json: string;
  based_on_version: number;
  revision: number;
  updated_by: string;
  updated_at: number;
}

/**
 * The current draft, or null when there is none. A stored draft that fails the
 * checker is reported (with its revision, so it can be saved over), never used.
 */
export async function getDraft(db: D1Database): Promise<{ draft: DraftFlow | null; problems: string[]; revision: number }> {
  const row = await db
    .prepare("SELECT flow_json, based_on_version, revision, updated_by, updated_at FROM question_flow_draft WHERE id = 1")
    .first<DraftRow>();
  if (!row) return { draft: null, problems: [], revision: 0 };
  let parsed: unknown;
  try {
    parsed = JSON.parse(row.flow_json);
  } catch {
    parsed = null;
  }
  const checked = checkFlow(parsed);
  if (!checked.ok) {
    logFailure("question-flow:draft", new Error("The saved draft fails the checker"), { problems: checked.problems.slice(0, 10) });
    return { draft: null, problems: checked.problems, revision: row.revision };
  }
  return {
    draft: { flow: checked.flow, basedOnVersion: row.based_on_version, revision: row.revision, updatedBy: row.updated_by, updatedAt: row.updated_at },
    problems: [],
    revision: row.revision,
  };
}

export type SaveDraftResult =
  | { status: "saved"; draft: DraftFlow }
  | { status: "invalid"; problems: string[] }
  | { status: "conflict"; current: { revision: number; updatedBy: string; updatedAt: number } | null };

/**
 * Save the draft. `expectedRevision` is the revision the editor started from:
 * 0 when there was no draft yet. If the stored draft has moved on (or a draft
 * appeared meanwhile), nothing is saved and "conflict" is returned.
 */
export async function saveDraft(db: D1Database, input: { flow: unknown; expectedRevision: number; staffId: string }, now: number = Date.now()): Promise<SaveDraftResult> {
  const checked = checkFlow(input.flow);
  if (!checked.ok) return { status: "invalid", problems: checked.problems };
  const json = JSON.stringify(checked.flow);

  let changed: number;
  if (input.expectedRevision === 0) {
    // A new draft starts from the version that is published right now (read fresh, not from memory).
    const live = await readLatest(db);
    const basedOn = live?.version ?? 1;
    const r = await db
      .prepare(
        `INSERT INTO question_flow_draft (id, flow_json, based_on_version, revision, updated_by, updated_at)
         SELECT 1, ?, ?, 1, ?, ? WHERE NOT EXISTS (SELECT 1 FROM question_flow_draft WHERE id = 1)`,
      )
      .bind(json, basedOn, input.staffId, now)
      .run();
    changed = r.meta.changes ?? 0;
  } else {
    const r = await db
      .prepare("UPDATE question_flow_draft SET flow_json = ?, revision = revision + 1, updated_by = ?, updated_at = ? WHERE id = 1 AND revision = ?")
      .bind(json, input.staffId, now, input.expectedRevision)
      .run();
    changed = r.meta.changes ?? 0;
  }

  if (!changed) {
    const row = await db.prepare("SELECT revision, updated_by, updated_at FROM question_flow_draft WHERE id = 1").first<{ revision: number; updated_by: string; updated_at: number }>();
    return { status: "conflict", current: row ? { revision: row.revision, updatedBy: row.updated_by, updatedAt: row.updated_at } : null };
  }
  const saved = await getDraft(db);
  if (!saved.draft) throw new Error("The draft just saved could not be read back");
  return { status: "saved", draft: saved.draft };
}
