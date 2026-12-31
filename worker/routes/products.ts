// Admin API for the Products screen (P.3). Mounted under /api/products, behind
// the App Bridge session-token check (like every /api route).
//
//   GET /api/products?search=&filter=&page=        the one list (filters: all, kits, parts, sold,
//       &type=&gps=&attention=                     not_sold, gps_only, problems, corrected, hidden)
//                                                  R.1 combined filters, comma-separated choices:
//                                                  type=kits,parts,gps_only  gps=sold,special_order,
//                                                  discontinued,not_sold  attention=problems,corrected,hidden
//                                                  (same group: any of them; different groups: all)
//   GET /api/products/export?search=&filter=&type=&gps=&attention=   every match as a CSV file
//   POST /api/products/ram/:sku/update             one Update with one reason (worker/products/update.ts):
//                                                  { reason, fields?: {field: value|null}, showInBuilder?, link? }
//   GET /api/products/ram/:sku                     everything about one RAM product
//   GET /api/products/ram/:sku/hide-impact         what hiding it would also hide (the warning before Hide)
//   GET /api/products/gps/:variantId               everything about one GPS City-only product
//   GET /api/products/history?ramSku=|variantId=&before=   older history lines ("show more")

import { Hono } from "hono";
import type { HonoEnv } from "../env";
import { shopIdOf } from "../lib/store";
import { FILTERS, listProducts, parseGroups, type Filter, type ListQuery } from "../products/list";
import { exportProducts } from "../products/export";
import { parseUpdate, updateRamProduct } from "../products/update";
import { gpsProductDetail, hideImpact, historyFor, ramProductDetail } from "../products/detail";

const SKU = /^[A-Za-z0-9][A-Za-z0-9._\-/]{0,79}$/;
// Same rule as the matching routes: real Shopify variant IDs, or the local CSV loader's ids.
const VARIANT_ID = /^(gid:\/\/shopify\/ProductVariant\/\d{1,20}|csv:[a-z0-9][a-z0-9-]{0,254})$/;
const CURSOR = /^\d{1,15}:\d{1,15}$/;

export const productRoutes = new Hono<HonoEnv>();

/** search + filter + groups from the query string, or an error message. */
function readQuery(get: (name: string) => string | undefined): { query: ListQuery } | { error: string } {
  const filter = (get("filter") ?? "all") as Filter;
  if (!FILTERS.includes(filter)) return { error: `filter must be one of: ${FILTERS.join(", ")}` };
  const g = parseGroups(get);
  if ("error" in g) return g;
  return { query: { search: get("search") ?? "", filter, groups: g.groups } };
}

productRoutes.get("/", async (c) => {
  const q = readQuery((n) => c.req.query(n));
  if ("error" in q) return c.json({ error: "bad_request", message: q.error }, 400);
  const page = Number.parseInt(c.req.query("page") ?? "1", 10) || 1;
  return c.json(await listProducts(c.env.DB, shopIdOf(c), { ...q.query, page }));
});

productRoutes.get("/export", async (c) => {
  const q = readQuery((n) => c.req.query(n));
  if ("error" in q) return c.json({ error: "bad_request", message: q.error }, 400);
  const { csv, rows } = await exportProducts(c.env.DB, shopIdOf(c), q.query);
  const day = new Date().toISOString().slice(0, 10);
  return c.body(csv, 200, {
    "Content-Type": "text/csv; charset=utf-8",
    "Content-Disposition": `attachment; filename="ram-products-${day}.csv"`,
    "Cache-Control": "no-store",
    "X-Row-Count": String(rows),
  });
});

productRoutes.get("/ram/:sku", async (c) => {
  const sku = c.req.param("sku"); // already decoded once by Hono (10.4: decoding twice broke "%")
  if (!SKU.test(sku)) return c.json({ error: "not_found" }, 404);
  const detail = await ramProductDetail(c.env.DB, shopIdOf(c), sku);
  if (!detail) return c.json({ error: "not_found", message: `${sku} isn't in RAM's live data.` }, 404);
  return c.json({ product: detail });
});

productRoutes.post("/ram/:sku/update", async (c) => {
  const sku = c.req.param("sku"); // already decoded once by Hono (10.4: decoding twice broke "%")
  if (!SKU.test(sku)) return c.json({ error: "not_found" }, 404);
  const parsed = parseUpdate(await c.req.json().catch(() => null));
  if ("error" in parsed) return c.json({ error: "bad_request", message: parsed.error }, 400);
  const db = c.env.DB;
  const result = await updateRamProduct(db, shopIdOf(c), sku, parsed.request, c.get("staffUserId") ?? "staff");
  if (!result.ok) return c.json({ error: result.status === 404 ? "not_found" : "bad_request", message: result.message }, result.status);
  return c.json({ updateId: result.updateId, changes: result.changes, product: await ramProductDetail(db, shopIdOf(c), sku) });
});

productRoutes.get("/ram/:sku/hide-impact", async (c) => {
  const sku = c.req.param("sku"); // already decoded once by Hono (10.4: decoding twice broke "%")
  if (!SKU.test(sku)) return c.json({ error: "not_found" }, 404);
  const impact = await hideImpact(c.env.DB, shopIdOf(c), sku);
  if (!impact) return c.json({ error: "not_found", message: `${sku} isn't in RAM's live data.` }, 404);
  return c.json(impact);
});

productRoutes.get("/gps/:variantId", async (c) => {
  const variantId = c.req.param("variantId"); // already decoded once by Hono (10.4: decoding twice broke "%")
  if (!VARIANT_ID.test(variantId)) return c.json({ error: "not_found" }, 404);
  const detail = await gpsProductDetail(c.env.DB, shopIdOf(c), variantId);
  if (!detail) return c.json({ error: "not_found", message: "That store product isn't known, was deleted, or is linked to a RAM product." }, 404);
  return c.json(detail);
});

productRoutes.get("/history", async (c) => {
  const ramSku = c.req.query("ramSku");
  const variantId = c.req.query("variantId");
  const before = c.req.query("before") ?? null;
  if (before !== null && !CURSOR.test(before)) return c.json({ error: "bad_request", message: "before must be a cursor from a previous page." }, 400);
  if (ramSku && SKU.test(ramSku)) return c.json(await historyFor(c.env.DB, shopIdOf(c), { ramSku }, before));
  if (variantId && VARIANT_ID.test(variantId)) return c.json(await historyFor(c.env.DB, shopIdOf(c), { variantId }, before));
  return c.json({ error: "bad_request", message: "Give a ramSku or a variantId." }, 400);
});
