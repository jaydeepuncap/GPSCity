// CSV export (R.1, approved by Nil): every product that matches the search and
// filters, not just one page, with the values IN USE (staff edits applied).
//
// Safety: a cell that starts with = + - @ (or a tab / carriage return) gets a '
// in front, so a spreadsheet never runs it as a formula ("CSV injection").
// Every cell is quoted. A UTF-8 byte-order mark lets Excel read the " in 1" etc.

import { getLiveImportId } from "../import/write";
import { LINK_PROBLEMS, contextForAll, selectKeys, toRow, type ListQuery, type ProductRow } from "./list";

export const EXPORT_COLUMNS = [
  "RAM SKU",
  "Description",
  "Type",
  "Ball size",
  "Hole patterns",
  "Mounting",
  "Drilling",
  "Where it mounts",
  "Devices it fits",
  "Store product",
  "Store SKU",
  "How linked",
  "Availability",
  "Link problem",
  "Corrected",
  "Hidden",
] as const;

const AVAILABILITY: Record<ProductRow["availability"], string> = {
  sold: "Sold",
  special_order: "Special order",
  discontinued: "Discontinued",
  not_sold: "Not sold",
  not_active: "Not Active in Shopify",
  no_ram_match: "No RAM match",
};
const DRILLING: Record<string, string> = { required: "Yes", not_needed: "No", unknown: "Unknown" };
const HOW: Record<string, string> = { mpn: "By MPN", barcode: "By barcode", manual: "Chosen by staff" };
const PROBLEM_CODES = new Set<string>(LINK_PROBLEMS);

/** One cell, quoted and made safe for spreadsheets. */
export function csvCell(value: string | number | null | undefined): string {
  let s = value === null || value === undefined ? "" : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

/** Same words as the Products screen (app/pages/products/labels.ts ballText). */
const ball = (b: string | null) => (!b ? "" : /^snap-?link$/i.test(b) ? "Snap-Link" : /^[A-Z]$/.test(b) ? `${b} ball` : b);
const join = (xs: Array<string | null | undefined>) => [...new Set(xs.filter((x): x is string => !!x))].join("; ");

export function exportLine(r: ProductRow): string {
  const hidden = r.hidden ? (r.hidden.everywhere ? "Everywhere" : `For ${r.hidden.devices} device${r.hidden.devices === 1 ? "" : "s"}`) : "";
  const cells = [
    r.sku ?? "",
    r.title,
    r.typeLabel,
    ball(r.ballSize),
    r.holePatterns.join("; "),
    r.mountMethods.join("; "),
    r.drilling ? DRILLING[r.drilling] ?? r.drilling : "",
    r.locations.map((l) => (l.spot ? `${l.area} > ${l.spot}` : l.area)).join("; "),
    r.kind === "ram" ? r.deviceCount : "",
    join(r.linked.map((l) => l.title)),
    join(r.linked.map((l) => l.gpsSku)),
    join(r.linked.map((l) => (l.method ? HOW[l.method] ?? l.method : null))),
    AVAILABILITY[r.availability],
    r.linked.some((l) => l.problems.some((p) => PROBLEM_CODES.has(p))) ? "Yes" : "",
    r.corrected ? "Yes" : "",
    hidden,
  ];
  return cells.map(csvCell).join(",");
}

/** The whole CSV text for a query, and how many products it holds. */
export async function exportProducts(db: D1Database, shopId: string, q: ListQuery): Promise<{ csv: string; rows: number }> {
  const importId = await getLiveImportId(db, "shopify");
  const keys = await selectKeys(db, shopId, importId, q);
  const ctx = await contextForAll(db, shopId, importId);
  const lines = [EXPORT_COLUMNS.map(csvCell).join(","), ...keys.map((k) => exportLine(toRow(k, ctx)))];
  return { csv: `\uFEFF${lines.join("\r\n")}\r\n`, rows: keys.length };
}
