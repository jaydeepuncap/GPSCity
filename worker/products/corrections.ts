// Staff corrections (R9, shared since R.1): which fields staff can change, how a
// new value is tidied before it is stored, and the value the Builder uses now.
// Used by the single-field route (/api/parts/:sku/corrections) and by the
// Products page's one-reason Update (/api/products/ram/:sku/update).

import type { CorrectableField } from "../../engine/types";

export const CORRECTABLE: CorrectableField[] = ["partTypes", "ballSize", "holePatterns", "locations", "drilling", "devices"];

/** Tidy a correction value before it is stored (trim strings, drop duplicates). */
export function tidy(field: CorrectableField, value: unknown): unknown {
  const s = (x: unknown) => (typeof x === "string" ? x.trim() : x);
  switch (field) {
    case "partTypes":
    case "holePatterns":
      return Array.isArray(value) ? [...new Set(value.map(s).filter((x) => typeof x === "string" && x))] : value;
    case "ballSize":
      return typeof value === "string" ? value.trim().toUpperCase() : value;
    case "drilling":
      return s(value);
    case "locations": {
      if (!Array.isArray(value)) return value;
      const seen = new Set<string>();
      return value
        .filter((l): l is { area: unknown; spot: unknown } => typeof l === "object" && l !== null)
        .map((l) => ({ area: s(l.area), spot: l.spot === null || l.spot === undefined || s(l.spot) === "" ? null : s(l.spot) }))
        .filter((l) => {
          const k = `${l.area}>${l.spot ?? ""}`;
          if (!l.area || seen.has(k)) return false;
          seen.add(k);
          return true;
        });
    }
    case "devices": {
      if (!Array.isArray(value)) return value;
      const seen = new Set<string>();
      return value
        .filter((d): d is { make: unknown; model: unknown; types?: unknown } => typeof d === "object" && d !== null)
        .map((d) => ({ make: s(d.make), model: s(d.model), types: Array.isArray(d.types) ? d.types.filter((t) => typeof t === "string") : [] }))
        .filter((d) => {
          const k = `${d.make}|${d.model}`.toLowerCase();
          if (!d.make || !d.model || seen.has(k)) return false;
          seen.add(k);
          return true;
        });
    }
  }
}

/** The value the Builder uses now for one field: the active staff edit, else RAM's value from the live import. */
export async function valueInUse(db: D1Database, importId: string, sku: string, field: string): Promise<unknown> {
  const prev = await db
    .prepare("SELECT value_json FROM corrections WHERE sku = ? AND field = ? AND undone_at IS NULL ORDER BY created_at DESC LIMIT 1")
    .bind(sku, field)
    .first<{ value_json: string }>();
  if (prev) return JSON.parse(prev.value_json);
  return ramValue(db, importId, sku, field);
}

/** RAM's own value for one field in the live import (no staff edits). */
export async function ramValue(db: D1Database, importId: string, sku: string, field: string): Promise<unknown> {
  // json_quote keeps arrays/objects as JSON and turns plain text into a JSON string, so JSON.parse reads both.
  const ram = await db
    .prepare("SELECT json_quote(json_extract(v.data_json, '$.' || ?)) AS v FROM import_products i JOIN ram_product_versions v ON v.hash = i.hash WHERE i.import_id = ? AND i.sku = ?")
    .bind(field, importId, sku)
    .first<{ v: string | null }>();
  return ram?.v ? JSON.parse(ram.v) : null;
}
