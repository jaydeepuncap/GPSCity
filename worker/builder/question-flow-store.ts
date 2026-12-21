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
