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
  /** The version Restore copied in, if any */
  restoredFrom: number | null;
}

interface DraftRow {
  flow_json: string;
  based_on_version: number;
  revision: number;
  updated_by: string;
  updated_at: number;
  restored_from: number | null;
}

/**
 * The current draft, or null when there is none. A stored draft that fails the
 * checker is reported (with its revision, so it can be saved over), never used.
 */
export async function getDraft(db: D1Database): Promise<{ draft: DraftFlow | null; problems: string[]; revision: number }> {
  const row = await db
    .prepare("SELECT flow_json, based_on_version, revision, updated_by, updated_at, restored_from FROM question_flow_draft WHERE id = 1")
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
    draft: { flow: checked.flow, basedOnVersion: row.based_on_version, revision: row.revision, updatedBy: row.updated_by, updatedAt: row.updated_at, restoredFrom: row.restored_from ?? null },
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

/* ---------------- Publish, History, Restore, Discard (admin screen 9, step 5) ---------------- */

/** The published version read straight from the database (not the 30-second copy): for Publish. */
export async function readPublishedNow(db: D1Database): Promise<{ version: number; flow: QuestionFlow } | null> {
  let row = await readLatest(db);
  if (!row) {
    await ensureVersion1(db);
    row = await readLatest(db);
  }
  if (!row) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(row.flow_json);
  } catch {
    parsed = null;
  }
  const checked = checkFlow(parsed);
  return checked.ok ? { version: row.version, flow: checked.flow } : null;
}

export type PublishResult =
  | { status: "published"; version: number }
  | { status: "no_draft" }
  | { status: "conflict" };

/**
 * Publish the draft as the next version: exactly the draft saved at
 * `expectedRevision`, and only if nobody has published meanwhile. The draft
 * is removed (the published list is now the starting point). The caller runs
 * the dead-end check and writes the summary first.
 */
export async function publishDraft(
  db: D1Database,
  input: { expectedRevision: number; staffId: string; summary: string; liveVersion: number },
  now: number = Date.now(),
): Promise<PublishResult> {
  const has = await db.prepare("SELECT revision FROM question_flow_draft WHERE id = 1").first<{ revision: number }>();
  if (!has) return { status: "no_draft" };
  const next = input.liveVersion + 1;
  const [ins] = await db.batch([
    db
      .prepare(
        `INSERT INTO question_flow_versions (version, flow_json, summary, published_by, published_at, restored_from)
         SELECT ?, flow_json, ?, ?, ?, restored_from FROM question_flow_draft
         WHERE id = 1 AND revision = ? AND (SELECT COALESCE(MAX(version), 0) FROM question_flow_versions) = ?`,
      )
      .bind(next, input.summary, input.staffId, now, input.expectedRevision, input.liveVersion),
    db
      .prepare(
        `DELETE FROM question_flow_draft WHERE id = 1 AND revision = ?
         AND EXISTS (SELECT 1 FROM question_flow_versions WHERE version = ? AND published_by = ? AND published_at = ?)`,
      )
      .bind(input.expectedRevision, next, input.staffId, now),
  ]);
  if (!(ins.meta.changes ?? 0)) return { status: "conflict" };
  clearQuestionFlowCache(); // this Worker at once; others within 30 seconds
  return { status: "published", version: next };
}

export interface VersionInfo {
  version: number;
  /** One change per line */
  summary: string[];
  publishedBy: string;
  publishedAt: number;
  restoredFrom: number | null;
}

/** Published versions, newest first. */
export async function listVersions(db: D1Database, offset: number, limit: number): Promise<{ versions: VersionInfo[]; total: number }> {
  const [rows, total] = await Promise.all([
    db
      .prepare("SELECT version, summary, published_by, published_at, restored_from FROM question_flow_versions ORDER BY version DESC LIMIT ? OFFSET ?")
      .bind(limit, offset)
      .all<{ version: number; summary: string; published_by: string; published_at: number; restored_from: number | null }>(),
    db.prepare("SELECT count(*) AS n FROM question_flow_versions").first<{ n: number }>(),
  ]);
  return {
    versions: rows.results.map((r) => ({
      version: r.version,
      summary: r.summary.split("\n").filter(Boolean),
      publishedBy: r.published_by,
      publishedAt: r.published_at,
      restoredFrom: r.restored_from ?? null,
    })),
    total: total?.n ?? 0,
  };
}

export type RestoreResult =
  | { status: "saved"; draft: DraftFlow }
  | { status: "not_found" }
  | { status: "invalid"; problems: string[] }
  | { status: "conflict" };

/**
 * Copy a published version into the draft (decision Q3: Restore never goes
 * live at once). Replaces the draft saved at `expectedRevision`, or makes one
 * when `expectedRevision` is 0.
 */
export async function restoreVersion(db: D1Database, input: { version: number; expectedRevision: number; staffId: string }, now: number = Date.now()): Promise<RestoreResult> {
  const row = await db.prepare("SELECT flow_json FROM question_flow_versions WHERE version = ?").bind(input.version).first<{ flow_json: string }>();
  if (!row) return { status: "not_found" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(row.flow_json);
  } catch {
    parsed = null;
  }
  const checked = checkFlow(parsed);
  if (!checked.ok) return { status: "invalid", problems: checked.problems };
  const json = JSON.stringify(checked.flow);
  const live = await readLatest(db);
  const basedOn = live?.version ?? 1;
  const r =
    input.expectedRevision === 0
      ? await db
          .prepare(
            `INSERT INTO question_flow_draft (id, flow_json, based_on_version, revision, updated_by, updated_at, restored_from)
             SELECT 1, ?, ?, 1, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM question_flow_draft WHERE id = 1)`,
          )
          .bind(json, basedOn, input.staffId, now, input.version)
          .run()
      : await db
          .prepare(
            "UPDATE question_flow_draft SET flow_json = ?, based_on_version = ?, revision = revision + 1, updated_by = ?, updated_at = ?, restored_from = ? WHERE id = 1 AND revision = ?",
          )
          .bind(json, basedOn, input.staffId, now, input.version, input.expectedRevision)
          .run();
  if (!(r.meta.changes ?? 0)) return { status: "conflict" };
  const saved = await getDraft(db);
  if (!saved.draft) throw new Error("The restored draft could not be read back");
  return { status: "saved", draft: saved.draft };
}

/** Delete the draft saved at `expectedRevision`. The published list is untouched. */
export async function discardDraft(db: D1Database, expectedRevision: number): Promise<"discarded" | "no_draft" | "conflict"> {
  const r = await db.prepare("DELETE FROM question_flow_draft WHERE id = 1 AND revision = ?").bind(expectedRevision).run();
  if (r.meta.changes ?? 0) return "discarded";
  const has = await db.prepare("SELECT 1 AS x FROM question_flow_draft WHERE id = 1").first();
  return has ? "conflict" : "no_draft";
}

/* ---------------- The last dead-end check ---------------- */

export interface SavedCheck {
  flowHash: string;
  dataFingerprint: string;
  enabledPaths: string[];
  ok: boolean;
  report: unknown;
  checkedBy: string;
  checkedAt: number;
}

/** SHA-256 of a question list, to tell whether a saved check was run on exactly this list. */
export async function flowHash(flow: QuestionFlow): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(flow));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function getSavedCheck(db: D1Database): Promise<SavedCheck | null> {
  const r = await db
    .prepare("SELECT flow_hash, data_fingerprint, enabled_paths, ok, report_json, checked_by, checked_at FROM question_flow_checks WHERE id = 1")
    .first<{ flow_hash: string; data_fingerprint: string; enabled_paths: string; ok: number; report_json: string; checked_by: string; checked_at: number }>();
  if (!r) return null;
  try {
    return { flowHash: r.flow_hash, dataFingerprint: r.data_fingerprint, enabledPaths: JSON.parse(r.enabled_paths), ok: !!r.ok, report: JSON.parse(r.report_json), checkedBy: r.checked_by, checkedAt: r.checked_at };
  } catch {
    return null;
  }
}

export async function saveCheck(db: D1Database, c: SavedCheck): Promise<void> {
  await db
    .prepare(
      `INSERT INTO question_flow_checks (id, flow_hash, data_fingerprint, enabled_paths, ok, report_json, checked_by, checked_at)
       VALUES (1, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET flow_hash = excluded.flow_hash, data_fingerprint = excluded.data_fingerprint,
         enabled_paths = excluded.enabled_paths, ok = excluded.ok, report_json = excluded.report_json,
         checked_by = excluded.checked_by, checked_at = excluded.checked_at`,
    )
    .bind(c.flowHash, c.dataFingerprint, JSON.stringify(c.enabledPaths), c.ok ? 1 : 0, JSON.stringify(c.report), c.checkedBy, c.checkedAt)
    .run();
}
