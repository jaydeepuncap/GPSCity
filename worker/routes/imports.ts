// Admin API for RAM feed imports (R1; used by the Overview and Imports screens).
// Mounted under /api/imports, so every request has already passed the App
// Bridge session-token check (worker/middleware/session.ts).
//
//   POST /api/imports/run   { feedType, fileKey }  run an import from a file in R2
//   GET  /api/imports                              latest imports
//   GET  /api/imports/files                        RAM files in storage, newest first
//   GET  /api/imports/:id                          one import: counts, problems, warnings
//
// Never returns raw product data, file contents or secrets.

import { Hono } from "hono";
import type { HonoEnv } from "../env";
import { runImport } from "../import/run";
import { getLiveImportId } from "../import/write";

export const FEED_TYPES = ["shopify", "sellable", "discontinued"] as const;
export type FeedType = (typeof FEED_TYPES)[number];

const isFeedType = (v: unknown): v is FeedType => typeof v === "string" && (FEED_TYPES as readonly string[]).includes(v);

/** Only files inside feeds/<feedType>/ with plain characters; no "..". */
export function isAllowedFileKey(key: unknown, feedType: FeedType): key is string {
  return (
    typeof key === "string" &&
    key.length <= 300 &&
    key.startsWith(`feeds/${feedType}/`) &&
    /^[A-Za-z0-9._\-/]+$/.test(key) &&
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

function toApi(r: ImportRowDb, liveIds: Set<string>) {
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
    startedBy: r.started_by,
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
    return c.json({ error: "bad_request", message: `fileKey must be a file in feeds/${feedType}/.` }, 400);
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
  return c.json({ imports: rows.results.map((r) => toApi(r, live)) });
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
  return c.json({
    import: {
      ...toApi(row, live),
      counts: parseJson<Record<string, number> | null>(row.counts_json, null),
      problems: parseJson<string[]>(row.problems_json, []),
      warnings: parseJson<{ warnings?: string[] }>(audit?.details_json, {}).warnings ?? [],
    },
  });
});
