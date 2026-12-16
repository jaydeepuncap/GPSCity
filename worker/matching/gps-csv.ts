// Reads GPS City's Matrixify product export (CSV) into GpsVariant records.
// TESTS AND LOCAL USE ONLY: the live app reads products from Shopify itself.
//
// In the export, a product's first row carries its fields; extra rows for the
// same handle are images. So each field takes the first non-empty value seen
// for that handle. RAM products have exactly one variant each (checked on the
// 25 Nov 2026 file: 3,981 handles, one SKU each).

import type { GpsVariant } from "./match";

export const GPS_COLUMNS = {
  handle: "Handle",
  title: "Title",
  vendor: "Vendor",
  status: "Status",
  sku: "Variant SKU",
  barcode: "Variant Barcode",
  mpn: "Metafield: mm-google-shopping.mpn [single_line_text_field]",
  availability: "Metafield: custom.availability_type [single_line_text_field]",
} as const;

/** Minimal RFC 4180 CSV parser (quoted fields, doubled quotes, newlines in quotes). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const t = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (quoted) {
      if (ch === '"') {
        if (t[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (ch !== "\r") field += ch;
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

export function gpsVariantsFromCsv(text: string): GpsVariant[] {
  const rows = parseCsv(text);
  const header = rows[0] ?? [];
  const col = (name: string) => {
    const i = header.indexOf(name);
    if (i === -1) throw new Error(`GPS City product file has no "${name}" column`);
    return i;
  };
  const idx = Object.fromEntries(Object.entries(GPS_COLUMNS).map(([k, name]) => [k, col(name)])) as Record<keyof typeof GPS_COLUMNS, number>;

  const byHandle = new Map<string, Record<keyof typeof GPS_COLUMNS, string>>();
  for (const r of rows.slice(1)) {
    const handle = (r[idx.handle] ?? "").trim();
    if (!handle) continue;
    let rec = byHandle.get(handle);
    if (!rec) {
      rec = { handle, title: "", vendor: "", status: "", sku: "", barcode: "", mpn: "", availability: "" };
      byHandle.set(handle, rec);
    }
    for (const k of Object.keys(GPS_COLUMNS) as Array<keyof typeof GPS_COLUMNS>) {
      if (!rec[k] && r[idx[k]]) rec[k] = r[idx[k]].trim();
    }
  }

  const orNull = (s: string) => (s === "" ? null : s);
  return [...byHandle.values()].map((r) => ({
    productId: r.handle,
    variantId: r.handle,
    handle: r.handle,
    title: orNull(r.title),
    vendor: orNull(r.vendor),
    sku: orNull(r.sku),
    barcode: orNull(r.barcode),
    mpn: orNull(r.mpn),
    availability: orNull(r.availability),
    status: orNull(r.status),
  }));
}
