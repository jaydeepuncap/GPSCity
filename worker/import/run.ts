// One complete import run (R1): read the file → clean each product → write
// changed products → check → go live (or reject, keeping yesterday's data live)
// → tidy up old imports.
//
// The same function is used by every runner: the nightly job, the admin
// "Run now" button and the local-file command. It takes a byte stream, so it
// doesn't care whether the file came from RAM's API or from R2 storage.

import { normaliseProduct, ramImageUrl } from "./normalise";
import { readFeed, type FeedHeader } from "./read-feed";
import { goLive, pruneImports, rejectImport } from "./switch";
import { IMPORT_LIMITS_KEY, mergeLimits, validateImport, type ImportLimits, type ValidationResult } from "./validate";
import { getLiveImportId, startImport, type ImportCounts, type StartImportOptions, type WriteSummary } from "./write";
import { relinkStores, type MatchingSummary } from "../matching/relink";
import { logFailure } from "../lib/log";
import { APP_WIDE, auditStmt, storeSetting } from "../lib/store";

/** What staff see when an import breaks part-way (the detail is in the server log). */
export const IMPORT_STOPPED = "The import stopped before finishing. Nothing was changed. Try again, or tell your developer if it happens again.";

/** An import still "running" for longer than this is treated as abandoned. */
const STALE_RUN_MS = 60 * 60 * 1000;

export interface RunResult {
  importId: string;
  status: "live" | "rejected" | "failed";
  header: FeedHeader | null;
  summary: WriteSummary | null;
  validation: ValidationResult | null;
  /** Set when status is "failed" (an error, not a data check) */
  error?: string;
  pruned?: { importsDeleted: number; versionsDeleted: number };
  /** Each store's product links, recomputed after a shopify-feed import went live (null if a store's failed) */
  matching?: Map<string, MatchingSummary | null>;
}

export async function getImportLimits(db: D1Database): Promise<ImportLimits> {
  return mergeLimits(await storeSetting<unknown>(db, APP_WIDE, IMPORT_LIMITS_KEY));
}

async function liveCounts(db: D1Database, feedType: string): Promise<ImportCounts | null> {
  const liveId = await getLiveImportId(db, feedType);
  if (!liveId) return null;
  const row = await db.prepare("SELECT counts_json FROM feed_imports WHERE id = ?").bind(liveId).first<{ counts_json: string | null }>();
  if (!row?.counts_json) return null;
  try {
    return JSON.parse(row.counts_json) as ImportCounts;
  } catch {
    return null;
  }
}

/** Refuse to start while another import of the same feed is genuinely in progress. */
async function assertNotRunning(db: D1Database, feedType: string): Promise<void> {
  const r = await db
    .prepare("SELECT id FROM feed_imports WHERE feed_type = ? AND status IN ('running', 'validating') AND started_at > ? LIMIT 1")
    .bind(feedType, Date.now() - STALE_RUN_MS)
    .first<{ id: string }>();
  if (r) throw new Error(`Another ${feedType} import (${r.id}) is still in progress.`);
}

export async function runImport(db: D1Database, body: ReadableStream<Uint8Array>, opts: StartImportOptions): Promise<RunResult> {
  await assertNotRunning(db, opts.feedType);
  const limits = await getImportLimits(db);
  const actor = opts.startedBy;
  const by = { actor, shopId: opts.staffOf ?? null };
  // Written first, so the store's log names its staff member even if the import is cut off (see eraseShop in lib/webhook-handlers.ts).
  if (opts.staffOf) await auditStmt(db, opts.staffOf, actor, "import.start", null, { feedType: opts.feedType }).run();
  const writer = await startImport(db, opts);

  let badProducts = 0;
  const badExamples: string[] = [];
  let header: FeedHeader | null = null;
  let summary: WriteSummary | null = null;

  try {
    const read = await readFeed(body, async (raw) => {
      const n = normaliseProduct(raw);
      if (n.ok) {
        await writer.add(n.product, ramImageUrl(raw));
      } else {
        badProducts++;
        if (badExamples.length < 5) badExamples.push(n.error);
      }
    });
    header = read.header;
    if (header?.generatedAt) {
      await db.prepare("UPDATE feed_imports SET file_generated_at = coalesce(file_generated_at, ?), file_bytes = coalesce(file_bytes, ?) WHERE id = ?")
        .bind(header.generatedAt, read.bytesRead, writer.importId)
        .run();
    }

    summary = await writer.finish([...read.problems, ...badExamples.map((e) => `Skipped a product: ${e}`)]);
    const validation = validateImport({
      fileComplete: read.complete,
      fileProblems: read.problems,
      badProducts,
      summary,
      liveCounts: await liveCounts(db, opts.feedType),
      limits,
    });

    if (!validation.ok) {
      await rejectImport(db, writer.importId, "rejected", validation.blocking, by);
      return { importId: writer.importId, status: "rejected", header, summary, validation };
    }

    await goLive(db, writer.importId, by, validation.warnings);
    const pruned = await pruneImports(db, opts.feedType, limits.keepImports);
    // New RAM data: recompute every store's links (a failure is logged, never undoes the import).
    const matching = opts.feedType === "shopify" ? await relinkStores(db, by) : undefined;
    return { importId: writer.importId, status: "live", header, summary, validation, pruned, matching };
  } catch (err) {
    // Technical detail to the server log only; the import's record (shown to staff) gets a plain sentence.
    const message = err instanceof Error ? err.message : String(err);
    logFailure("import", err, { importId: writer.importId });
    await rejectImport(db, writer.importId, "failed", [IMPORT_STOPPED], by).catch(() => {});
    return { importId: writer.importId, status: "failed", header, summary, validation: null, error: message };
  }
}
