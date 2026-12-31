// Admin API for the Part data screen (R9). Mounted under /api/parts, behind
// the App Bridge session-token check.
//
//   GET    /api/parts?search=&view=&page=          search RAM's live parts and kits
//   GET    /api/parts/:sku                         RAM's value beside the value in use, history
//   POST   /api/parts/:sku/corrections             { field, value, reason }
//   DELETE /api/parts/:sku/corrections/:id         undo a correction
//
// A correction replaces RAM's value for one field of one SKU, applies to the
// Builder immediately and survives every import (corrections are keyed by SKU
// and never touched by imports). A new correction for the same field replaces
// the previous one, which stays in the history. Everything is audited.

import { Hono, type Context } from "hono";
import type { HonoEnv } from "../env";
import { auditStmt, shopIdOf } from "../lib/store";
import { getLiveImportId } from "../import/write";
import type { CleanProduct } from "../import/normalise";
import { buildCatalog, validCorrectionValue, type Catalog } from "../../engine/catalog";
import type { CorrectableField, CorrectionInput, EnginePart } from "../../engine/types";
import { FIELD_LABELS, correctionSummary, historyStatements } from "../history/record";
import { sizeProblem, CORRECTABLE, tidy, valueInUse } from "../products/corrections";

export { CORRECTABLE };
const PAGE_SIZE = 50;
const SKU = /^[A-Za-z0-9][A-Za-z0-9._\-/]{0,79}$/;
const ID = /^[A-Za-z0-9-]{1,64}$/;

const staff = (c: Context<HonoEnv>) => c.get("staffUserId") ?? "staff";
const like = (s: string) => `%${s.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;

/** Clean records of these SKUs from one import (50 per query). */
export async function loadProducts(db: D1Database, importId: string, skus: string[]): Promise<Map<string, CleanProduct>> {
  const out = new Map<string, CleanProduct>();
  for (let i = 0; i < skus.length; i += 50) {
    const chunk = skus.slice(i, i + 50);
    const rows = await db
      .prepare(`SELECT v.data_json AS d FROM import_products i JOIN ram_product_versions v ON v.hash = i.hash WHERE i.import_id = ? AND i.sku IN (${chunk.map(() => "?").join(",")})`)
      .bind(importId, ...chunk)
      .all<{ d: string }>();
    for (const r of rows.results) {
      const p = JSON.parse(r.d) as CleanProduct;
      out.set(p.sku, p);
    }
  }
  return out;
}

/** Every SKU inside these products, opening kits inside kits level by level
 *  (at most 10 levels), so a kit's parts are the same ones the Builder sees. */
export async function loadNested(db: D1Database, importId: string, start: Map<string, CleanProduct>): Promise<Map<string, CleanProduct>> {
  const all = new Map(start);
  const asked = new Set(start.keys());
  let next = [...start.values()].flatMap((p) => p.components);
  for (let level = 0; level < 10; level++) {
    const todo = [...new Set(next)].filter((s) => !asked.has(s));
    if (!todo.length) break;
    todo.forEach((s) => asked.add(s));
    const found = await loadProducts(db, importId, todo);
    for (const [k, v] of found) all.set(k, v);
    next = [...found.values()].flatMap((p) => p.components);
  }
  return all;
}

/** Staff corrections in use for these SKUs, oldest first (as the Builder applies them). */
async function activeCorrections(db: D1Database, shopId: string, skus: string[]): Promise<CorrectionInput[]> {
  const out: CorrectionInput[] = [];
  for (let i = 0; i < skus.length; i += 50) {
    const chunk = skus.slice(i, i + 50);
    const rows = await db
      .prepare(`SELECT id, sku, field, value_json FROM corrections WHERE shop_id = ? AND undone_at IS NULL AND sku IN (${chunk.map(() => "?").join(",")}) ORDER BY created_at, rowid`)
      .bind(shopId, ...chunk)
      .all<{ id: string; sku: string; field: string; value_json: string }>();
    for (const r of rows.results) {
      try {
        out.push({ id: r.id, sku: r.sku, field: r.field as CorrectableField, value: JSON.parse(r.value_json) });
      } catch {
        /* unreadable value: skipped, as the Builder does */
      }
    }
  }
  return out;
}

/**
 * The device type(s) the Builder uses when a shopper picks only a type (e.g.
 * "Phone"): RAM's "device" field; for a kit without one, its holders' types
 * (the same rule as deviceCheck in engine/select.ts). Never guessed: no type
 * anywhere gives "none". `catalog` must hold every part at every level.
 */
function deviceTypesInUse(ram: CleanProduct, catalog: Catalog): { value: string[]; source: "ram" | "inherited" | "none"; from: string[] } {
  if (ram.deviceTypes.length) return { value: ram.deviceTypes, source: "ram", from: [] };
  const kit = catalog.kits.get(ram.sku);
  if (!kit) return { value: [], source: "none", from: [] };
  const holders = kit.leaves.filter((s) => catalog.parts.get(s)?.roles.includes("holder") && catalog.parts.get(s)!.deviceTypes.length);
  const value = [...new Set(holders.flatMap((s) => catalog.parts.get(s)!.deviceTypes))];
  return value.length ? { value, source: "inherited", from: holders } : { value: [], source: "none", from: [] };
}

interface CorrectionRowDb {
  id: string;
  field: string;
  value_json: string;
  reason: string | null;
  created_by: string;
  created_at: number;
  undone_by: string | null;
  undone_at: number | null;
}

/** Everything the Part data screen shows for one SKU, or null if it isn't in RAM's live data. */
export async function partDetail(db: D1Database, shopId: string, sku: string) {
  const importId = await getLiveImportId(db, "shopify");
  if (!importId) return null;
  const own = await loadProducts(db, importId, [sku]);
  const ram = own.get(sku);
  if (!ram) return null;
  const parts = ram.components.length ? await loadProducts(db, importId, ram.components) : new Map<string, CleanProduct>();

  const history = (
    await db
      .prepare("SELECT id, field, value_json, reason, created_by, created_at, undone_by, undone_at FROM corrections WHERE shop_id = ? AND sku = ? ORDER BY created_at DESC, rowid DESC")
      .bind(shopId, sku)
      .all<CorrectionRowDb>()
  ).results;
  const active: CorrectionInput[] = history
    .filter((h) => h.undone_at === null)
    .reverse()
    .map((h) => ({ id: h.id, sku, field: h.field as CorrectableField, value: JSON.parse(h.value_json) }));

  // The Builder's view of this product: every part at every level (kits inside
  // kits), with staff corrections on all of them, so values a kit takes from its
  // parts (places, devices, device type) match the Builder.
  const tree = ram.components.length ? await loadNested(db, importId, new Map([[ram.sku, ram], ...parts])) : new Map([[ram.sku, ram]]);
  const catalog = buildCatalog([...tree.values()], ram.components.length ? await activeCorrections(db, shopId, [...tree.keys()]) : active);
  const part = (catalog.kits.get(sku) ?? catalog.parts.get(sku)) as EnginePart;
  const field = <K extends CorrectableField>(name: K, ramValue: unknown, inUse: { value: unknown; source: string; from?: unknown }) => ({
    field: name,
    ram: ramValue,
    inUse: inUse.value,
    source: inUse.source,
    correctionId: inUse.source === "correction" ? (inUse.from as string) : null,
  });

  const usedIn = (
    await db
      .prepare(
        `SELECT DISTINCT i.sku AS sku, v.title AS title FROM import_products i
         JOIN ram_version_parts p ON p.hash = i.hash JOIN ram_product_versions v ON v.hash = i.hash
         WHERE i.import_id = ? AND p.part_sku = ? ORDER BY i.sku LIMIT 100`,
      )
      .bind(importId, sku)
      .all<{ sku: string; title: string }>()
  ).results;
  const sold = await db
    .prepare("SELECT count(*) AS n FROM product_links l JOIN shopify_variants sv ON sv.variant_id = l.variant_id AND sv.deleted = 0 WHERE l.shop_id = ? AND l.ram_sku = ?")
    .bind(shopId, sku)
    .first<{ n: number }>();

  return {
    sku,
    title: ram.title,
    solutionType: ram.solutionType,
    isKit: part.isKit,
    isLegacy: ram.isLegacy,
    roles: part.roles,
    mountMethods: ram.mountMethods,
    armLength: ram.armLength,
    // RAM's vehicle list, read-only (staff can't correct vehicles). A "best fit"
    // vehicle comes as its own row; the product page merges them for display.
    vehicles: [...ram.vehicles]
      .sort((a, b) => a.kind.localeCompare(b.kind) || a.make.localeCompare(b.make) || a.model.localeCompare(b.model) || (a.yearFrom ?? 0) - (b.yearFrom ?? 0) || Number(a.best) - Number(b.best))
      .map((v) => ({ make: v.make, model: v.model, yearFrom: v.yearFrom, yearTo: v.yearTo, kind: v.kind, best: v.best })),
    // What kind of device it's made for (read-only): RAM's own, or its holders'.
    deviceTypes: deviceTypesInUse(ram, catalog),
    soldByGpsCity: (sold?.n ?? 0) > 0,
    fields: [
      field("partTypes", ram.partTypes, part.partTypes),
      field("ballSize", ram.ballSize, part.ballSize),
      field("holePatterns", ram.holePatterns, part.holePatterns),
      field("locations", ram.locations, part.locations.source === "inherited" ? { value: part.locations.value, source: "inherited", from: part.locations.from } : part.locations),
      field("drilling", ram.drilling, part.drilling),
      field(
        "devices",
        ram.devices.map((d) => ({ make: d.make, model: d.model, types: d.types })),
        { ...part.devices, value: part.devices.value.map((d) => ({ make: d.make, model: d.model, types: d.types })) },
      ),
    ],
    parts: ram.components.map((s) => ({ sku: s, title: parts.get(s)?.title ?? null, roles: catalog.parts.get(s)?.roles ?? [], inRamData: parts.has(s) })),
    usedIn,
    history: history.map((h) => ({
      id: h.id,
      field: h.field,
      value: JSON.parse(h.value_json) as unknown,
      reason: h.reason,
      by: h.created_by,
      at: h.created_at,
      undoneBy: h.undone_by,
      undoneAt: h.undone_at,
      active: h.undone_at === null,
    })),
    ignoredCorrections: catalog.ignoredCorrections,
  };
}

export const partRoutes = new Hono<HonoEnv>();

partRoutes.get("/", async (c) => {
  const db = c.env.DB;
  const shopId = shopIdOf(c);
  const importId = await getLiveImportId(db, "shopify");
  const search = (c.req.query("search") ?? "").trim().slice(0, 100);
  const view = c.req.query("view") === "corrected" ? "corrected" : "all";
  const page = Math.max(1, Math.min(10_000, Number.parseInt(c.req.query("page") ?? "1", 10) || 1));
  if (!importId) return c.json({ liveImportId: null, search, view, page, pageSize: PAGE_SIZE, total: 0, parts: [] });

  const where = ["i.import_id = ?"];
  const binds: unknown[] = [importId];
  if (search) {
    where.push("(v.sku LIKE ? ESCAPE '\\' OR v.title LIKE ? ESCAPE '\\')");
    binds.push(like(search), like(search));
  }
  if (view === "corrected") {
    where.push("EXISTS (SELECT 1 FROM corrections c WHERE c.shop_id = ? AND c.sku = v.sku AND c.undone_at IS NULL)");
    binds.push(shopId);
  }
  const from = `FROM import_products i JOIN ram_product_versions v ON v.hash = i.hash WHERE ${where.join(" AND ")}`;
  const total = await db.prepare(`SELECT count(*) AS n ${from}`).bind(...binds).first<{ n: number }>();
  const rows = await db
    .prepare(
      `SELECT v.sku AS sku, v.title AS title, v.solution_type AS solution_type, v.is_legacy AS is_legacy,
              (SELECT count(*) FROM corrections c WHERE c.shop_id = ? AND c.sku = v.sku AND c.undone_at IS NULL) AS corrections,
              (SELECT count(*) FROM product_links l JOIN shopify_variants sv ON sv.variant_id = l.variant_id AND sv.deleted = 0 WHERE l.shop_id = ? AND l.ram_sku = v.sku) AS sold
       ${from} ORDER BY (upper(v.sku) = upper(?)) DESC, v.sku LIMIT ? OFFSET ?`,
    )
    .bind(shopId, shopId, ...binds, search, PAGE_SIZE, (page - 1) * PAGE_SIZE)
    .all<{ sku: string; title: string; solution_type: string | null; is_legacy: number; corrections: number; sold: number }>();
  return c.json({
    liveImportId: importId,
    search,
    view,
    page,
    pageSize: PAGE_SIZE,
    total: total?.n ?? 0,
    parts: rows.results.map((r) => ({
      sku: r.sku,
      title: r.title,
      solutionType: r.solution_type,
      isKit: r.solution_type === "Complete kits",
      isLegacy: !!r.is_legacy,
      corrections: r.corrections,
      soldByGpsCity: r.sold > 0,
    })),
  });
});

partRoutes.get("/:sku", async (c) => {
  const sku = c.req.param("sku"); // already decoded once by Hono (10.4: decoding twice broke "%")
  if (!SKU.test(sku)) return c.json({ error: "not_found" }, 404);
  const detail = await partDetail(c.env.DB, shopIdOf(c), sku);
  if (!detail) return c.json({ error: "not_found", message: `${sku} isn't in RAM's live data.` }, 404);
  return c.json({ part: detail });
});

partRoutes.post("/:sku/corrections", async (c) => {
  const sku = c.req.param("sku"); // already decoded once by Hono (10.4: decoding twice broke "%")
  if (!SKU.test(sku)) return c.json({ error: "not_found" }, 404);
  const body = (await c.req.json().catch(() => null)) as { field?: unknown; value?: unknown; reason?: unknown } | null;
  const field = body?.field as CorrectableField;
  if (!CORRECTABLE.includes(field)) return c.json({ error: "bad_request", message: `field must be one of: ${CORRECTABLE.join(", ")}.` }, 400);
  const reason = typeof body?.reason === "string" ? body.reason.trim().slice(0, 500) : "";
  if (!reason) return c.json({ error: "bad_request", message: "Please give a short reason." }, 400);
  const value = tidy(field, body?.value);
  const tooBig = sizeProblem(field, value);
  if (tooBig) return c.json({ error: "bad_request", message: tooBig }, 400);
  if (!validCorrectionValue(field, value)) return c.json({ error: "bad_request", message: `That value isn't valid for ${field}.` }, 400);

  const db = c.env.DB;
  const importId = await getLiveImportId(db, "shopify");
  const exists = importId ? await db.prepare("SELECT 1 AS x FROM import_products WHERE import_id = ? AND sku = ?").bind(importId, sku).first() : null;
  if (!exists) return c.json({ error: "not_found", message: `${sku} isn't in RAM's live data.` }, 404);

  const id = crypto.randomUUID();
  const now = Date.now();
  const who = staff(c);
  const shopId = shopIdOf(c);
  const before = await valueInUse(db, shopId, importId!, sku, field);
  await db.batch([
    // The previous correction of this field is replaced (kept in the history).
    db.prepare("UPDATE corrections SET undone_at = ?, undone_by = ? WHERE shop_id = ? AND sku = ? AND field = ? AND undone_at IS NULL").bind(now, who, shopId, sku, field),
    db.prepare("INSERT INTO corrections (id, shop_id, sku, field, value_json, reason, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").bind(id, shopId, sku, field, JSON.stringify(value), reason, who, now),
    ...historyStatements(db, shopId, [
      { at: now, kind: "correction_added", ramSku: sku, actor: who, summary: correctionSummary(field, before, value), details: { correctionId: id, field, from: before, to: value, reason } },
    ]),
  ]);
  await auditStmt(db, shopId, who, "correction.add", sku, { id, field, value, reason }).run();
  return c.json({ correctionId: id, part: await partDetail(db, shopId, sku) });
});

partRoutes.delete("/:sku/corrections/:id", async (c) => {
  const sku = c.req.param("sku"); // already decoded once by Hono (10.4: decoding twice broke "%")
  const id = c.req.param("id");
  if (!SKU.test(sku) || !ID.test(id)) return c.json({ error: "not_found" }, 404);
  const db = c.env.DB;
  const shopId = shopIdOf(c);
  const row = await db.prepare("SELECT field, undone_at FROM corrections WHERE id = ? AND shop_id = ? AND sku = ?").bind(id, shopId, sku).first<{ field: string; undone_at: number | null }>();
  if (!row) return c.json({ error: "not_found", message: "That correction doesn't exist." }, 404);
  if (row.undone_at !== null) return c.json({ error: "bad_request", message: "That correction was already undone or replaced." }, 400);
  const who = staff(c);
  const now = Date.now();
  const label = FIELD_LABELS[row.field] ?? row.field;
  await db.batch([
    db.prepare("UPDATE corrections SET undone_at = ?, undone_by = ? WHERE id = ? AND shop_id = ?").bind(now, who, id, shopId),
    ...historyStatements(db, shopId, [
      { at: now, kind: "correction_undone", ramSku: sku, actor: who, summary: `Staff undid the edit to ${label}`, details: { correctionId: id, field: row.field } },
    ]),
  ]);
  await auditStmt(db, shopId, who, "correction.undo", sku, { id, field: row.field }).run();
  return c.json({ undone: true, part: await partDetail(db, shopId, sku) });
});
