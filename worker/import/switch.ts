// Go live, reject, roll back and tidy up imports (R1 import).
//
// "Live" is a single pointer in settings ("live_import:<feed>"). Every switch
// is ONE D1 batch, which D1 runs as one all-or-nothing transaction
// (https://developers.cloudflare.com/d1/worker-api/d1-database/), so shoppers
// and staff never see a half-switched state.
//
// Staff corrections live in their own table, keyed by SKU, and are never
// touched here. Going live and rolling back also write the product history
// lines (added / changed / removed / back) in the same batch.

import { LIVE_IMPORT_KEY, getLiveImportId } from "./write";
import { ramHistoryStatements } from "../history/ram-events";

const now = () => Date.now();

function auditStmt(db: D1Database, actor: string, action: string, target: string, details: unknown) {
  return db
    .prepare("INSERT INTO audit_log (id, actor, action, target, details_json, at) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(crypto.randomUUID(), actor, action, target, JSON.stringify(details), now());
}

function pointerStmt(db: D1Database, feedType: string, importId: string, actor: string) {
  return db
    .prepare(
      `INSERT INTO settings (key, value_json, updated_by, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
    )
    .bind(LIVE_IMPORT_KEY(feedType), JSON.stringify(importId), actor, now());
}

async function importInfo(db: D1Database, importId: string) {
  return db.prepare("SELECT id, feed_type, status FROM feed_imports WHERE id = ?").bind(importId).first<{ id: string; feed_type: string; status: string }>();
}

/**
 * Product history lines for a switch (written in the same batch as the switch).
 * Only RAM's main product file ("shopify" feed) is about products' details;
 * other RAM feeds don't write product history.
 */
async function historyFor(
  db: D1Database,
  feedType: string,
  newImportId: string,
  oldImportId: string | null,
  actor: string,
  at: number,
  mode: "update" | "rollback",
): Promise<D1PreparedStatement[]> {
  if (feedType !== "shopify" || oldImportId === newImportId) return [];
  return ramHistoryStatements(db, { newImportId, oldImportId, actor, at, mode });
}

/** Make a validated import live; the previous live import becomes "archived". */
export async function goLive(db: D1Database, importId: string, actor: string, warnings: string[] = []): Promise<void> {
  const imp = await importInfo(db, importId);
  if (!imp) throw new Error(`Import ${importId} not found`);
  if (imp.status !== "validating") throw new Error(`Import ${importId} is "${imp.status}", not ready to go live`);
  const at = now();
  const history = await historyFor(db, imp.feed_type, importId, await getLiveImportId(db, imp.feed_type), actor, at, "update");
  await db.batch([
    db.prepare("UPDATE feed_imports SET status = 'archived' WHERE feed_type = ? AND status = 'live' AND id <> ?").bind(imp.feed_type, importId),
    db.prepare("UPDATE feed_imports SET status = 'live', finished_at = ? WHERE id = ?").bind(at, importId),
    pointerStmt(db, imp.feed_type, importId, actor),
    auditStmt(db, actor, "import.live", importId, { feedType: imp.feed_type, warnings }),
    ...history,
  ]);
}

/** Mark an import rejected (failed checks) or failed (error). The live import is untouched. */
export async function rejectImport(
  db: D1Database,
  importId: string,
  status: "rejected" | "failed",
  problems: string[],
  actor: string,
): Promise<void> {
  await db.batch([
    db.prepare("UPDATE feed_imports SET status = ?, problems_json = ?, finished_at = ? WHERE id = ?").bind(status, JSON.stringify(problems), now(), importId),
    auditStmt(db, actor, `import.${status}`, importId, { problems }),
  ]);
}

/**
 * Make an earlier import live again. Only imports that were live before
 * (status "archived" or "rolled_back") can be restored; the import being
 * replaced is marked "rolled_back".
 */
export async function rollBack(db: D1Database, targetImportId: string, actor: string): Promise<void> {
  const target = await importInfo(db, targetImportId);
  if (!target) throw new Error(`Import ${targetImportId} not found`);
  if (target.status !== "archived" && target.status !== "rolled_back") {
    throw new Error(`Import ${targetImportId} is "${target.status}"; only an earlier live import can be restored`);
  }
  const currentId = await getLiveImportId(db, target.feed_type);
  const history = await historyFor(db, target.feed_type, targetImportId, currentId, actor, now(), "rollback");
  await db.batch([
    db.prepare("UPDATE feed_imports SET status = 'rolled_back' WHERE feed_type = ? AND status = 'live'").bind(target.feed_type),
    db.prepare("UPDATE feed_imports SET status = 'live' WHERE id = ?").bind(targetImportId),
    pointerStmt(db, target.feed_type, targetImportId, actor),
    auditStmt(db, actor, "import.rollback", targetImportId, { feedType: target.feed_type, from: currentId }),
    ...history,
  ]);
}

/** Rows deleted per statement when removing unused product versions. */
const PRUNE_CHUNK = 200;

/**
 * Keep `keep` imports of a feed in total: the live one plus the newest others (and
 * imports still running/validating are never touched), then delete product
 * versions no import uses any more. Their parts/devices/vehicles/locations go
 * with them (ON DELETE CASCADE). Corrections are not touched.
 */
export async function pruneImports(db: D1Database, feedType: string, keep: number): Promise<{ importsDeleted: number; versionsDeleted: number }> {
  const liveId = await getLiveImportId(db, feedType);
  const rows = await db
    .prepare(
      `SELECT id FROM feed_imports WHERE feed_type = ? AND status NOT IN ('running', 'validating')
       ORDER BY started_at DESC, rowid DESC`,
    )
    .bind(feedType)
    .all<{ id: string }>();
  // "Keep N" means N imports in total, the live one included.
  const kept = new Set<string>();
  if (liveId) kept.add(liveId);
  for (const r of rows.results) {
    if (kept.size >= Math.max(1, keep)) break;
    kept.add(r.id);
  }
  const toDelete = rows.results.map((r) => r.id).filter((id) => !kept.has(id));

  for (let i = 0; i < toDelete.length; i += 50) {
    const chunk = toDelete.slice(i, i + 50);
    await db.prepare(`DELETE FROM feed_imports WHERE id IN (${chunk.map(() => "?").join(",")})`).bind(...chunk).run();
  }

  let versionsDeleted = 0;
  for (;;) {
    const r = await db
      .prepare(
        `DELETE FROM ram_product_versions WHERE hash IN (
           SELECT v.hash FROM ram_product_versions v
           WHERE NOT EXISTS (SELECT 1 FROM import_products i WHERE i.hash = v.hash)
           LIMIT ${PRUNE_CHUNK})`,
      )
      .run();
    const n = r.meta.changes ?? 0;
    versionsDeleted += n;
    if (n < PRUNE_CHUNK) break;
  }
  return { importsDeleted: toDelete.length, versionsDeleted };
}
