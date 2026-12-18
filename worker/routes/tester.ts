// Admin API for the Kit tester screen (R11). Mounted under /api/tester, behind
// the App Bridge session-token check.
//
//   GET  /api/tester/choices  → what the form offers, from RAM's live import:
//                               devices (brand + model), device types, vehicles,
//                               locations, each with how many products/kits
//   POST /api/tester/run      → run the engine as the Kit tester (assembled kits
//                               visible): options, full ranked list, near-
//                               duplicates, rejections with reasons, counts, notes

import { Hono } from "hono";
import type { HonoEnv } from "../env";
import { getLiveImportId } from "../import/write";
import { runBuilder } from "../builder/engine-data";
import type { Answers, Market, PathName } from "../../engine/types";

const PATHS: PathName[] = ["device", "vehicle", "component", "push_to_talk", "other"];
const MARKETS: Market[] = ["US", "CA"];

const text = (v: unknown, max: number): string | null => (typeof v === "string" && v.trim() && v.trim().length <= max ? v.trim() : null);

/** Check and clean the tester's answers. Returns a plain-English error instead of guessing. */
export function parseAnswers(body: unknown): { answers: Answers } | { error: string } {
  if (typeof body !== "object" || body === null) return { error: "Send the answers as JSON." };
  const b = body as Record<string, unknown>;
  if (!PATHS.includes(b.path as PathName)) return { error: `path must be one of: ${PATHS.join(", ")}.` };
  if (!MARKETS.includes(b.market as Market)) return { error: "market must be US or CA." };
  const a: Answers = { path: b.path as PathName, market: b.market as Market };

  if (b.device != null) {
    const d = b.device as Record<string, unknown>;
    const make = text(d?.make, 100);
    const model = text(d?.model, 150);
    if (!make || !model) return { error: "device needs a brand (make) and a model." };
    a.device = { make, model };
  }
  if (b.deviceType != null) {
    const t = text(b.deviceType, 60);
    if (!t) return { error: "deviceType must be a short name, e.g. Laptop." };
    a.deviceType = t;
  }
  if (b.vehicle != null) {
    const v = b.vehicle as Record<string, unknown>;
    const make = text(v?.make, 100);
    const model = text(v?.model, 150);
    const year = Number(v?.year);
    if (!make || !model || !Number.isInteger(year) || year < 1900 || year > 2100) return { error: "vehicle needs a year (1900–2100), a brand and a model." };
    a.vehicle = { year, make, model };
  }
  if (b.location != null) {
    const l = b.location as Record<string, unknown>;
    const area = text(l?.area, 100);
    const spot = l?.spot == null ? null : text(l.spot, 100);
    if (!area || (l?.spot != null && !spot)) return { error: "location needs an area, and optionally a spot." };
    a.location = { area, spot };
  }
  if (b.drillingOk != null) {
    if (typeof b.drillingOk !== "boolean") return { error: "drillingOk must be true, false or left out." };
    a.drillingOk = b.drillingOk;
  }
  if (a.path === "device" && !a.device && !a.deviceType) return { error: "The Device path needs a device or a device type." };
  if (a.path === "vehicle" && !a.vehicle) return { error: "The Vehicle path needs a vehicle." };
  return { answers: a };
}

export const testerRoutes = new Hono<HonoEnv>();

testerRoutes.get("/choices", async (c) => {
  const db = c.env.DB;
  const importId = await getLiveImportId(db, "shopify");
  if (!importId) return c.json({ liveImportId: null, devices: [], deviceTypes: [], vehicles: [], locations: [] });

  const devices = await db
    .prepare(
      `SELECT d.make AS make, d.model AS model, group_concat(DISTINCT d.types) AS types,
              count(DISTINCT i.sku) AS products,
              count(DISTINCT CASE WHEN v.solution_type = 'Complete kits' THEN i.sku END) AS kits
       FROM import_products i
       JOIN ram_version_devices d ON d.hash = i.hash
       JOIN ram_product_versions v ON v.hash = i.hash
       WHERE i.import_id = ? AND d.listed = 1
       GROUP BY d.make, d.model ORDER BY d.make, d.model`,
    )
    .bind(importId)
    .all<{ make: string; model: string; types: string | null; products: number; kits: number }>();

  const deviceTypes = await db
    .prepare(
      `SELECT j.value AS type, count(DISTINCT i.sku) AS products,
              count(DISTINCT CASE WHEN v.solution_type = 'Complete kits' THEN i.sku END) AS kits
       FROM import_products i JOIN ram_product_versions v ON v.hash = i.hash, json_each(v.data_json, '$.deviceTypes') j
       WHERE i.import_id = ? GROUP BY j.value ORDER BY j.value`,
    )
    .bind(importId)
    .all<{ type: string; products: number; kits: number }>();

  const vehicles = await db
    .prepare(
      `SELECT v.make AS make, v.model AS model, min(v.year_from) AS year_from, max(v.year_to) AS year_to, count(DISTINCT i.sku) AS products
       FROM import_products i JOIN ram_version_vehicles v ON v.hash = i.hash
       WHERE i.import_id = ? AND v.year_from IS NOT NULL
       GROUP BY v.make, v.model ORDER BY v.make, v.model`,
    )
    .bind(importId)
    .all<{ make: string; model: string; year_from: number; year_to: number; products: number }>();

  const locations = await db
    .prepare(
      `SELECT l.area AS area, l.spot AS spot, count(DISTINCT i.sku) AS products,
              count(DISTINCT CASE WHEN v.solution_type = 'Complete kits' THEN i.sku END) AS kits
       FROM import_products i JOIN ram_version_locations l ON l.hash = i.hash JOIN ram_product_versions v ON v.hash = i.hash
       WHERE i.import_id = ? GROUP BY l.area, l.spot ORDER BY l.area, l.spot`,
    )
    .bind(importId)
    .all<{ area: string; spot: string; products: number; kits: number }>();

  return c.json({
    liveImportId: importId,
    devices: devices.results.map((d) => ({
      make: d.make,
      model: d.model,
      types: [...new Set((d.types ?? "").split(/[|,]/).filter(Boolean))],
      products: d.products,
      kits: d.kits,
    })),
    deviceTypes: deviceTypes.results,
    vehicles: vehicles.results.map((v) => ({ make: v.make, model: v.model, yearFrom: v.year_from, yearTo: v.year_to, products: v.products })),
    locations: locations.results.map((l) => ({ area: l.area, spot: l.spot || null, products: l.products, kits: l.kits })),
  });
});

testerRoutes.post("/run", async (c) => {
  const parsed = parseAnswers(await c.req.json().catch(() => null));
  if ("error" in parsed) return c.json({ error: "bad_request", message: parsed.error }, 400);
  const started = Date.now();
  const result = await runBuilder(c.env.DB, parsed.answers, "tester");
  return c.json({ answers: parsed.answers, ...result, tookMs: Date.now() - started });
});
