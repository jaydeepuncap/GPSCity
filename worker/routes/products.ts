// Admin API for the Products screen (P.3). Mounted under /api/products, behind
// the App Bridge session-token check (like every /api route). Read-only: staff
// edits, links and hides keep using their existing addresses.
//
//   GET /api/products?search=&filter=&page=        the one list (filters: all, kits, parts, sold,
//                                                  not_sold, gps_only, corrected, hidden)
//   GET /api/products/ram/:sku                     everything about one RAM product
//   GET /api/products/ram/:sku/hide-impact         what hiding it would also hide (the warning before Hide)
//   GET /api/products/gps/:variantId               everything about one GPS City-only product
//   GET /api/products/history?ramSku=|variantId=&before=   older history lines ("show more")

import { Hono } from "hono";
import type { HonoEnv } from "../env";
import { FILTERS, listProducts, type Filter } from "../products/list";
import { gpsProductDetail, hideImpact, historyFor, ramProductDetail } from "../products/detail";

const SKU = /^[A-Za-z0-9][A-Za-z0-9._\-/]{0,79}$/;
// Same rule as the matching routes: real Shopify variant IDs, or the local CSV loader's ids.
const VARIANT_ID = /^(gid:\/\/shopify\/ProductVariant\/\d{1,20}|csv:[a-z0-9][a-z0-9-]{0,254})$/;
const CURSOR = /^\d{1,15}:\d{1,15}$/;

export const productRoutes = new Hono<HonoEnv>();

productRoutes.get("/", async (c) => {
  const filter = (c.req.query("filter") ?? "all") as Filter;
  if (!FILTERS.includes(filter)) return c.json({ error: "bad_request", message: `filter must be one of: ${FILTERS.join(", ")}` }, 400);
  const page = Number.parseInt(c.req.query("page") ?? "1", 10) || 1;
  return c.json(await listProducts(c.env.DB, { search: c.req.query("search") ?? "", filter, page }));
});

productRoutes.get("/ram/:sku", async (c) => {
  const sku = decodeURIComponent(c.req.param("sku"));
  if (!SKU.test(sku)) return c.json({ error: "not_found" }, 404);
  const detail = await ramProductDetail(c.env.DB, sku);
  if (!detail) return c.json({ error: "not_found", message: `${sku} isn't in RAM's live data.` }, 404);
  return c.json({ product: detail });
});

productRoutes.get("/ram/:sku/hide-impact", async (c) => {
  const sku = decodeURIComponent(c.req.param("sku"));
  if (!SKU.test(sku)) return c.json({ error: "not_found" }, 404);
  const impact = await hideImpact(c.env.DB, sku);
  if (!impact) return c.json({ error: "not_found", message: `${sku} isn't in RAM's live data.` }, 404);
  return c.json(impact);
});

productRoutes.get("/gps/:variantId", async (c) => {
  const variantId = decodeURIComponent(c.req.param("variantId"));
  if (!VARIANT_ID.test(variantId)) return c.json({ error: "not_found" }, 404);
  const detail = await gpsProductDetail(c.env.DB, variantId);
  if (!detail) return c.json({ error: "not_found", message: "That GPS City product isn't known, was deleted, or is linked to a RAM product." }, 404);
  return c.json(detail);
});

productRoutes.get("/history", async (c) => {
  const ramSku = c.req.query("ramSku");
  const variantId = c.req.query("variantId");
  const before = c.req.query("before") ?? null;
  if (before !== null && !CURSOR.test(before)) return c.json({ error: "bad_request", message: "before must be a cursor from a previous page." }, 400);
  if (ramSku && SKU.test(ramSku)) return c.json(await historyFor(c.env.DB, { ramSku }, before));
  if (variantId && VARIANT_ID.test(variantId)) return c.json(await historyFor(c.env.DB, { variantId }, before));
  return c.json({ error: "bad_request", message: "Give a ramSku or a variantId." }, 400);
});
