// Admin API for product matching (R2; used by the Overview and Product
// matching screens). Mounted under /api/matching, so every request has already
// passed the App Bridge session-token check (worker/middleware/session.ts).
//
//   GET    /api/matching/summary                         counts + last product read
//   GET    /api/matching/products?view=&search=&page=    GPS City RAM products and their links
//   POST   /api/matching/manual-link                     { variantId, ramSku | null, reason }
//   DELETE /api/matching/manual-link/:variantId          undo a manual link
//   POST   /api/matching/sync                            read products from Shopify now
//   GET    /api/matching/sync/:id                        check that read
//
// Every staff action is written to the audit log with the staff user ID.

import { Hono, type Context } from "hono";
import type { HonoEnv } from "../env";
import { checkProductExport, makeAdminGql, startProductExport, type AdminGql } from "../matching/bulk";
import { MATCHING_SUMMARY_KEY, relinkAll, RAM_VENDORS_KEY } from "../matching/relink";
import { getLiveImportId } from "../import/write";
import { historyStatements } from "../history/record";

const PAGE_SIZE = 50;
const VIEWS = ["all", "matched", "unmatched", "problems"] as const;
type View = (typeof VIEWS)[number];

/** Shopify variant GIDs, or csv:<handle> rows loaded locally by import:products. */
const VARIANT_ID = /^(gid:\/\/shopify\/ProductVariant\/\d{1,20}|csv:[a-z0-9][a-z0-9-]{0,254})$/;
const RAM_SKU = /^[A-Za-z0-9][A-Za-z0-9._\-/]{0,79}$/;

const parseJson = <T>(s: string | null | undefined, fallback: T): T => {
  if (!s) return fallback;
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
};

const staff = (c: Context<HonoEnv>) => c.get("staffUserId") ?? "staff";

async function audit(db: D1Database, actor: string, action: string, target: string, details: unknown) {
  await db
    .prepare("INSERT INTO audit_log (id, actor, action, target, details_json, at) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(crypto.randomUUID(), actor, action, target, JSON.stringify(details), Date.now())
    .run();
}

export interface MatchingRouteDeps {
  /** How to call Shopify's Admin API for this request (tests pass a simulated Shopify). */
  gqlFor: (c: Context<HonoEnv>) => AdminGql;
  fetchFn?: typeof fetch;
}

const defaultDeps: MatchingRouteDeps = {
  gqlFor: (c) => {
    const shop = c.get("shop");
    if (!shop) throw new Error("No shop on this request");
    return makeAdminGql(c.env, shop);
  },
};

export function createMatchingRoutes(deps: MatchingRouteDeps = defaultDeps) {
  const r = new Hono<HonoEnv>();

  r.get("/summary", async (c) => {
    const db = c.env.DB;
    const summaryRow = await db.prepare("SELECT value_json, updated_at FROM settings WHERE key = ?").bind(MATCHING_SUMMARY_KEY).first<{ value_json: string }>();
    const lastSync = await db
      .prepare("SELECT id, status, variants_saved, error, started_by, started_at, finished_at FROM product_syncs WHERE kind = 'bulk' ORDER BY started_at DESC LIMIT 1")
      .first<{ id: string; status: string; variants_saved: number | null; error: string | null; started_by: string | null; started_at: number; finished_at: number | null }>();
    return c.json({
      summary: parseJson(summaryRow?.value_json, null),
      lastProductRead: lastSync
        ? {
            id: lastSync.id,
            status: lastSync.status,
            variantsSaved: lastSync.variants_saved,
            note: lastSync.error,
            startedBy: lastSync.started_by,
            startedAt: lastSync.started_at,
            finishedAt: lastSync.finished_at,
          }
        : null,
    });
  });

  r.get("/products", async (c) => {
    const view = (c.req.query("view") ?? "all") as View;
    if (!VIEWS.includes(view)) return c.json({ error: "bad_request", message: `view must be one of: ${VIEWS.join(", ")}` }, 400);
    const page = Math.max(1, Math.min(10_000, Number.parseInt(c.req.query("page") ?? "1", 10) || 1));
    const search = (c.req.query("search") ?? "").trim().slice(0, 100);

    const where: string[] = ["v.deleted = 0"];
    const binds: unknown[] = [];
    if (view === "matched") where.push("l.ram_sku IS NOT NULL");
    if (view === "unmatched") where.push("l.ram_sku IS NULL");
    if (view === "problems") where.push("l.problems <> ''");
    if (search) {
      const like = `%${search.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
      where.push("(p.handle LIKE ? ESCAPE '\\' OR p.title LIKE ? ESCAPE '\\' OR v.sku LIKE ? ESCAPE '\\' OR p.mpn LIKE ? ESCAPE '\\' OR v.barcode LIKE ? ESCAPE '\\' OR l.ram_sku LIKE ? ESCAPE '\\')");
      binds.push(like, like, like, like, like, like);
    }
    const from = `FROM product_links l JOIN shopify_variants v ON v.variant_id = l.variant_id JOIN shopify_products p ON p.id = v.product_id LEFT JOIN manual_links m ON m.variant_id = l.variant_id WHERE ${where.join(" AND ")}`;

    const total = await c.env.DB.prepare(`SELECT count(*) AS n ${from}`).bind(...binds).first<{ n: number }>();
    const rows = await c.env.DB.prepare(
      `SELECT v.variant_id, v.product_id, p.handle, p.title, v.sku, p.mpn, v.barcode, p.availability, p.status,
              l.ram_sku, l.method, l.problems, m.reason AS manual_reason, m.created_by AS manual_by, m.created_at AS manual_at
       ${from} ORDER BY (l.ram_sku IS NULL) DESC, p.handle LIMIT ? OFFSET ?`,
    )
      .bind(...binds, PAGE_SIZE, (page - 1) * PAGE_SIZE)
      .all<Record<string, string | number | null>>();

    return c.json({
      view,
      search,
      page,
      pageSize: PAGE_SIZE,
      total: total?.n ?? 0,
      products: rows.results.map((x) => ({
        variantId: x.variant_id,
        productId: x.product_id,
        handle: x.handle,
        title: x.title,
        gpsSku: x.sku,
        mpn: x.mpn,
        barcode: x.barcode,
        availability: x.availability,
        status: x.status,
        ramSku: x.ram_sku,
        method: x.method,
        problems: x.problems ? String(x.problems).split("|") : [],
        manual: x.manual_by ? { reason: x.manual_reason, by: x.manual_by, at: x.manual_at } : null,
      })),
    });
  });

  r.post("/manual-link", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { variantId?: unknown; ramSku?: unknown; reason?: unknown } | null;
    const variantId = body?.variantId;
    if (typeof variantId !== "string" || !VARIANT_ID.test(variantId)) {
      return c.json({ error: "bad_request", message: "variantId must be a Shopify product variant ID." }, 400);
    }
    const ramSku = body?.ramSku === null ? null : body?.ramSku;
    if (ramSku !== null && (typeof ramSku !== "string" || !RAM_SKU.test(ramSku))) {
      return c.json({ error: "bad_request", message: "ramSku must be a RAM SKU, or null for “no RAM match”." }, 400);
    }
    const reason = typeof body?.reason === "string" ? body.reason.trim().slice(0, 500) : "";
    if (!reason) return c.json({ error: "bad_request", message: "Please give a short reason." }, 400);

    const db = c.env.DB;
    const known = await db.prepare("SELECT 1 AS x FROM shopify_variants WHERE variant_id = ? AND deleted = 0").bind(variantId).first();
    if (!known) return c.json({ error: "not_found", message: "That GPS City product isn't known (or was deleted)." }, 404);

    if (ramSku !== null) {
      const liveId = await getLiveImportId(db, "shopify");
      const inFeed = liveId
        ? await db.prepare("SELECT 1 AS x FROM import_products WHERE import_id = ? AND sku = ?").bind(liveId, ramSku).first()
        : null;
      if (!inFeed) return c.json({ error: "bad_request", message: `${ramSku} isn't in RAM's live data, so it can't be linked.` }, 400);
    }

    const before = await db.prepare("SELECT ram_sku, reason FROM manual_links WHERE variant_id = ?").bind(variantId).first<{ ram_sku: string | null; reason: string | null }>();
    const now = Date.now();
    await db.batch([
      db
        .prepare(
          `INSERT INTO manual_links (variant_id, ram_sku, reason, created_by, created_at) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(variant_id) DO UPDATE SET ram_sku = excluded.ram_sku, reason = excluded.reason, created_by = excluded.created_by, created_at = excluded.created_at`,
        )
        .bind(variantId, ramSku, reason, staff(c), now),
      ...historyStatements(db, [
        {
          at: now,
          kind: "manual_link",
          ramSku,
          variantId,
          actor: staff(c),
          summary: ramSku ? `Staff linked this product to ${ramSku}` : "Staff marked this product as having no RAM match",
          details: { reason, before: before ? { ramSku: before.ram_sku, reason: before.reason } : null },
        },
      ]),
    ]);
    await audit(db, staff(c), "matching.manual_link", variantId, { ramSku, reason, before });
    const summary = await relinkAll(db, staff(c));
    const link = await db.prepare("SELECT ram_sku, method, problems FROM product_links WHERE variant_id = ?").bind(variantId).first<{ ram_sku: string | null; method: string | null; problems: string }>();
    return c.json({
      link: link ? { ramSku: link.ram_sku, method: link.method, problems: link.problems ? link.problems.split("|") : [] } : null,
      summary,
    });
  });

  r.delete("/manual-link/:variantId", async (c) => {
    const variantId = c.req.param("variantId"); // already decoded once by Hono (10.4: decoding twice broke "%")
    if (!VARIANT_ID.test(variantId)) return c.json({ error: "not_found" }, 404);
    const db = c.env.DB;
    const before = await db.prepare("SELECT ram_sku, reason FROM manual_links WHERE variant_id = ?").bind(variantId).first<{ ram_sku: string | null; reason: string | null }>();
    if (!before) return c.json({ error: "not_found", message: "There is no manual link for that product." }, 404);
    await db.batch([
      db.prepare("DELETE FROM manual_links WHERE variant_id = ?").bind(variantId),
      ...historyStatements(db, [
        { at: Date.now(), kind: "manual_link_removed", ramSku: before.ram_sku, variantId, actor: staff(c), summary: "Staff removed the manual link", details: { before } },
      ]),
    ]);
    await audit(db, staff(c), "matching.manual_link_removed", variantId, { before });
    const summary = await relinkAll(db, staff(c));
    return c.json({ removed: true, summary });
  });

  r.post("/sync", async (c) => {
    const db = c.env.DB;
    const running = await db
      .prepare("SELECT id FROM product_syncs WHERE kind = 'bulk' AND status = 'running' AND started_at > ? LIMIT 1")
      .bind(Date.now() - 6 * 60 * 60 * 1000)
      .first<{ id: string }>();
    if (running) return c.json({ error: "busy", message: "A product read from Shopify is already running.", syncId: running.id }, 409);

    const vendorsRow = await db.prepare("SELECT value_json FROM settings WHERE key = ?").bind(RAM_VENDORS_KEY).first<{ value_json: string }>();
    const vendors = parseJson<unknown>(vendorsRow?.value_json, null);
    try {
      const started = await startProductExport(db, deps.gqlFor(c), {
        startedBy: staff(c),
        vendors: Array.isArray(vendors) ? (vendors.filter((v) => typeof v === "string") as string[]) : undefined,
      });
      await audit(db, staff(c), "matching.sync_started", started.syncId, { pricesIncluded: started.pricesIncluded });
      return c.json({ syncId: started.syncId, status: "running", pricesIncluded: started.pricesIncluded });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message.startsWith("Shopify refused")) return c.json({ error: "shopify_refused", message }, 502);
      throw err;
    }
  });

  r.get("/sync/:id", async (c) => {
    const id = c.req.param("id");
    if (!/^[A-Za-z0-9-]{1,64}$/.test(id)) return c.json({ error: "not_found" }, 404);
    const exists = await c.env.DB.prepare("SELECT 1 AS x FROM product_syncs WHERE id = ?").bind(id).first();
    if (!exists) return c.json({ error: "not_found" }, 404);
    const result = await checkProductExport(c.env.DB, deps.gqlFor(c), id, deps.fetchFn);
    return c.json(result);
  });

  return r;
}

export const matchingRoutes = createMatchingRoutes();
