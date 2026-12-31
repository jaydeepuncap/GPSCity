// Admin API for RAM feed imports (R1; used by the Overview and Imports screens).
// Mounted under /api/imports, so every request has already passed the App
// Bridge session-token check (worker/middleware/session.ts).
//
//   POST /api/imports/run   { feedType, fileKey }  run an import from a file in R2
//   GET  /api/imports                              latest imports
//   GET  /api/imports/files                        RAM files in storage, newest first
//   GET  /api/imports/:id                          one import: counts, problems, warnings
//   GET  /api/imports/:id/changes                  SKUs added / changed / removed vs the import before it
//   POST /api/imports/:id/rollback                 make an earlier live import live again
//
// Never returns raw product data, file contents or secrets.

import { Hono } from "hono";
import type { HonoEnv } from "../env";
import { runImport } from "../import/run";
import { getLiveImportId } from "../import/write";
import { rollBack } from "../import/switch";
import { relinkStores } from "../matching/relink";
import { shopIdOf, shownStaff } from "../lib/store";

export const FEED_TYPES = ["shopify", "sellable", "discontinued"] as const;
export type FeedType = (typeof FEED_TYPES)[number];

const isFeedType = (v: unknown): v is FeedType => typeof v === "string" && (FEED_TYPES as readonly string[]).includes(v);

/** Only .json files inside feeds/<feedType>/ with plain characters; no "..". */
export function isAllowedFileKey(key: unknown, feedType: FeedType): key is string {
  return (
    typeof key === "string" &&
    key.length <= 300 &&
    key.startsWith(`feeds/${feedType}/`) &&
    /^[A-Za-z0-9._\-/]+$/.test(key) &&
    /\.json$/i.test(key) &&
    !key.split("/").some((part) => part === "" || part === "." || part === "..")
  );
}

const parseJson = <T>(s: string | null | undefined, fallback: T): T => {
  if (!s) return fallback;
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
};

interface ImportRowDb {
  id: string;
  feed_type: string;
  source: string;
  file_name: string | null;
  file_generated_at: string | null;
  file_bytes: number | null;
  status: string;
  products_total: number | null;
  products_added: number | null;
  products_changed: number | null;
  products_removed: number | null;
  counts_json: string | null;
  problems_json: string | null;
  warnings_count: number;
  started_by: string | null;
  started_at: number;
  finished_at: number | null;
}

const COLUMNS = `id, feed_type, source, file_name, file_generated_at, file_bytes, status, products_total, products_added,
  products_changed, products_removed, counts_json, problems_json, warnings_count, started_by, started_at, finished_at`;

function toApi(r: ImportRowDb, liveIds: Set<string>, staff: (actor: string) => string) {
  return {
    id: r.id,
    feedType: r.feed_type,
    source: r.source,
    fileName: r.file_name,
    fileGeneratedAt: r.file_generated_at,
    fileBytes: r.file_bytes,
    status: r.status,
    isLive: liveIds.has(r.id),
    productsTotal: r.products_total,
    added: r.products_added,
    changed: r.products_changed,
    removed: r.products_removed,
    warningsCount: r.warnings_count,
    startedBy: r.started_by && staff(r.started_by),
    startedAt: r.started_at,
    finishedAt: r.finished_at,
  };
}

async function liveIdSet(db: D1Database): Promise<Set<string>> {
  const ids = await Promise.all(FEED_TYPES.map((f) => getLiveImportId(db, f)));
  return new Set(ids.filter((x): x is string => !!x));
}

export const importRoutes = new Hono<HonoEnv>();

importRoutes.post("/run", async (c) => {
  const body = await c.req.json().catch(() => null);
  const feedType = body?.feedType;
  if (!isFeedType(feedType)) {
    return c.json({ error: "bad_request", message: "feedType must be shopify, sellable or discontinued." }, 400);
  }
  if (!isAllowedFileKey(body?.fileKey, feedType)) {
    return c.json({ error: "bad_request", message: `fileKey must be a .json file in feeds/${feedType}/.` }, 400);
  }
  const fileKey: string = body.fileKey;

  const object = await c.env.RAM_FEEDS.get(fileKey);
  if (!object) return c.json({ error: "not_found", message: "That file isn't in the RAM feed storage." }, 404);

  try {
    const result = await runImport(c.env.DB, object.body, {
      feedType,
      source: "file",
      fileKey,
      fileName: fileKey.split("/").pop() ?? null,
      fileBytes: object.size,
      startedBy: c.get("staffUserId") ?? "staff",
      staffOf: shopIdOf(c),
    });
    return c.json({
      importId: result.importId,
      status: result.status,
      productsTotal: result.summary?.productsTotal ?? null,
      added: result.summary?.added ?? null,
      changed: result.summary?.changed ?? null,
      removed: result.summary?.removed ?? null,
      counts: result.summary?.counts ?? null,
      blocking: result.validation?.blocking ?? (result.error ? [`The import stopped with an error.`] : []),
      warnings: result.validation?.warnings ?? [],
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (/still in progress/.test(message)) return c.json({ error: "busy", message }, 409);
    throw err;
  }
});

importRoutes.get("/", async (c) => {
  const rows = await c.env.DB.prepare(`SELECT ${COLUMNS} FROM feed_imports ORDER BY started_at DESC, rowid DESC LIMIT 20`).all<ImportRowDb>();
  const live = await liveIdSet(c.env.DB);
  const staff = await shownStaff(c.env.DB, shopIdOf(c), rows.results.map((r) => r.started_by));
  return c.json({ imports: rows.results.map((r) => toApi(r, live, staff)) });
});

// Files uploaded to RAM feed storage (newest first), so staff can pick one for
// "Run import now". Declared before /:id so "files" isn't read as an import id.
importRoutes.get("/files", async (c) => {
  const files: Array<{ key: string; feedType: string; name: string; bytes: number; uploadedAt: number }> = [];
  let cursor: string | undefined;
  do {
    const page = await c.env.RAM_FEEDS.list({ prefix: "feeds/", cursor, limit: 1000 });
    for (const o of page.objects) {
      const feedType = o.key.split("/")[1];
      if (!isFeedType(feedType) || !isAllowedFileKey(o.key, feedType)) continue;
      files.push({ key: o.key, feedType, name: o.key.split("/").pop() ?? o.key, bytes: o.size, uploadedAt: o.uploaded.getTime() });
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor && files.length < 5000);
  files.sort((x, y) => y.uploadedAt - x.uploadedAt || (x.key < y.key ? 1 : -1));
  return c.json({ files: files.slice(0, 50) });
});

importRoutes.get("/:id", async (c) => {
  const id = c.req.param("id");
  if (!/^[A-Za-z0-9-]{1,64}$/.test(id)) return c.json({ error: "not_found" }, 404);
  const row = await c.env.DB.prepare(`SELECT ${COLUMNS} FROM feed_imports WHERE id = ?`).bind(id).first<ImportRowDb>();
  if (!row) return c.json({ error: "not_found" }, 404);
  const audit = await c.env.DB.prepare("SELECT details_json FROM audit_log WHERE target = ? AND action = 'import.live' ORDER BY at DESC LIMIT 1")
    .bind(id)
    .first<{ details_json: string | null }>();
  const live = await liveIdSet(c.env.DB);
  const staff = await shownStaff(c.env.DB, shopIdOf(c), [row.started_by]);
  return c.json({
    import: {
      ...toApi(row, live, staff),
      counts: parseJson<Record<string, number> | null>(row.counts_json, null),
      problems: parseJson<string[]>(row.problems_json, []),
      warnings: parseJson<{ warnings?: string[] }>(audit?.details_json, {}).warnings ?? [],
    },
  });
});

const IMPORT_ID = /^[A-Za-z0-9-]{1,64}$/;
const CHANGE_LIMIT = 500;

// What changed compared with the previous import of the same feed that was
// live at some point (rejected/failed attempts are skipped).
importRoutes.get("/:id/changes", async (c) => {
  const id = c.req.param("id");
  if (!IMPORT_ID.test(id)) return c.json({ error: "not_found" }, 404);
  const db = c.env.DB;
  const imp = await db.prepare("SELECT id, feed_type, started_at FROM feed_imports WHERE id = ?").bind(id).first<{ id: string; feed_type: string; started_at: number }>();
  if (!imp) return c.json({ error: "not_found" }, 404);
  const prev = await db
    .prepare(
      `SELECT id, started_at FROM feed_imports WHERE feed_type = ? AND id <> ? AND status IN ('live', 'archived', 'rolled_back')
         AND (started_at < ? OR (started_at = ? AND rowid < (SELECT rowid FROM feed_imports WHERE id = ?)))
       ORDER BY started_at DESC, rowid DESC LIMIT 1`,
    )
    .bind(imp.feed_type, id, imp.started_at, imp.started_at, id)
    .first<{ id: string; started_at: number }>();

  const list = async (sql: string, ...binds: unknown[]) =>
    (await db.prepare(sql).bind(...binds).all<{ sku: string; title: string }>()).results;
  const count = async (sql: string, ...binds: unknown[]) => (await db.prepare(sql).bind(...binds).first<{ n: number }>())?.n ?? 0;

  if (!prev) {
    const n = await count("SELECT count(*) AS n FROM import_products WHERE import_id = ?", id);
    return c.json({ comparedWith: null, counts: { added: n, changed: 0, removed: 0 }, added: [], changed: [], removed: [], note: "This is the first import, so everything in it is new." });
  }

  const addedWhere = `FROM import_products n JOIN ram_product_versions v ON v.hash = n.hash
    WHERE n.import_id = ?1 AND NOT EXISTS (SELECT 1 FROM import_products o WHERE o.import_id = ?2 AND o.sku = n.sku)`;
  const changedWhere = `FROM import_products n JOIN import_products o ON o.sku = n.sku AND o.import_id = ?2 JOIN ram_product_versions v ON v.hash = n.hash
    WHERE n.import_id = ?1 AND o.hash <> n.hash`;
  const removedWhere = `FROM import_products o JOIN ram_product_versions v ON v.hash = o.hash
    WHERE o.import_id = ?2 AND NOT EXISTS (SELECT 1 FROM import_products n WHERE n.import_id = ?1 AND n.sku = o.sku)`;

  return c.json({
    comparedWith: prev.id,
    counts: {
      added: await count(`SELECT count(*) AS n ${addedWhere}`, id, prev.id),
      changed: await count(`SELECT count(*) AS n ${changedWhere}`, id, prev.id),
      removed: await count(`SELECT count(*) AS n ${removedWhere}`, id, prev.id),
    },
    added: await list(`SELECT n.sku AS sku, v.title AS title ${addedWhere} ORDER BY n.sku LIMIT ${CHANGE_LIMIT}`, id, prev.id),
    changed: await list(`SELECT n.sku AS sku, v.title AS title ${changedWhere} ORDER BY n.sku LIMIT ${CHANGE_LIMIT}`, id, prev.id),
    removed: await list(`SELECT o.sku AS sku, v.title AS title ${removedWhere} ORDER BY o.sku LIMIT ${CHANGE_LIMIT}`, id, prev.id),
    note: null,
  });
});

// Roll back: make an earlier live import live again (one all-or-nothing step,
// audited). Staff corrections are untouched. Every store's links are recalculated afterwards.
importRoutes.post("/:id/rollback", async (c) => {
  const id = c.req.param("id");
  if (!IMPORT_ID.test(id)) return c.json({ error: "not_found" }, 404);
  try {
    await rollBack(c.env.DB, id, { actor: c.get("staffUserId") ?? "staff", shopId: shopIdOf(c) });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (/not found/.test(message)) return c.json({ error: "not_found", message: "That import doesn't exist (it may have been tidied away)." }, 404);
    if (/only an earlier live import/.test(message)) return c.json({ error: "bad_request", message: "Only an import that was live before can be restored." }, 400);
    throw err;
  }
  const matching = (await relinkStores(c.env.DB, { actor: c.get("staffUserId") ?? "staff", shopId: shopIdOf(c) })).get(shopIdOf(c)) ?? null;
  return c.json({ liveImportId: id, matching });
});
