// Product history (P.2): one place that writes history lines and words their
// summaries, so the wording is the same everywhere.
//
// Every caller adds these statements to the SAME D1 batch as the change itself
// (one all-or-nothing transaction), so a history line is saved if and only if
// the change is saved.
//
// Deliberately NOT logged: stock and price changes (they change many times a
// day and would bury the useful lines), and global settings (audit_log has them).

export type HistoryKind =
  | "ram_added"
  | "ram_changed"
  | "ram_removed"
  | "ram_back"
  | "shopify_added"
  | "shopify_changed"
  | "shopify_deleted"
  | "shopify_back"
  | "link_changed"
  | "manual_link"
  | "manual_link_removed"
  | "correction_added"
  | "correction_undone"
  | "hidden"
  | "unhidden"
  | "pinned"
  | "unpinned";

export interface HistoryEvent {
  at: number;
  kind: HistoryKind;
  ramSku?: string | null;
  variantId?: string | null;
  importId?: string | null;
  syncId?: string | null;
  actor: string;
  summary: string;
  details?: unknown;
}

const COLUMNS = ["id", "shop_id", "at", "kind", "ram_sku", "variant_id", "import_id", "sync_id", "actor", "summary", "details_json"];
/** D1: at most 100 bound values per statement → 9 rows of 11 columns. */
const ROWS_PER_STATEMENT = 9;

/** INSERT statements for one store's history lines (none if there are no events). `shopId` null: RAM's own data, common to every store. */
export function historyStatements(db: D1Database, shopId: string | null, events: HistoryEvent[]): D1PreparedStatement[] {
  const out: D1PreparedStatement[] = [];
  const rowSql = `(${COLUMNS.map(() => "?").join(",")})`;
  for (let i = 0; i < events.length; i += ROWS_PER_STATEMENT) {
    const chunk = events.slice(i, i + ROWS_PER_STATEMENT);
    const values = chunk.flatMap((e) => [
      crypto.randomUUID(),
      shopId,
      e.at,
      e.kind,
      e.ramSku ?? null,
      e.variantId ?? null,
      e.importId ?? null,
      e.syncId ?? null,
      e.actor,
      e.summary,
      e.details === undefined ? null : JSON.stringify(e.details),
    ]);
    out.push(db.prepare(`INSERT INTO product_history (${COLUMNS.join(",")}) VALUES ${chunk.map(() => rowSql).join(",")}`).bind(...values));
  }
  return out;
}

/* ---------- Wording ---------- */

/** Staff-editable fields, as said in a sentence ("Staff changed the ball size"). Same wording as migration 0004. */
export const FIELD_LABELS: Record<string, string> = {
  partTypes: "the type",
  ballSize: "the ball size",
  holePatterns: "the hole pattern",
  locations: "where it mounts",
  drilling: "the mounting (drilling)",
  devices: "the devices it fits",
};

const DRILLING_WORDS: Record<string, string> = { required: "drilling needed", not_needed: "no drilling", unknown: "not known" };

/** A correctable value in a few words, e.g. ["Ball","Base"] → "Ball, Base"; devices → "12 devices". */
export function describeValue(field: string, value: unknown): string {
  if (value === null || value === undefined) return "none";
  if (field === "drilling" && typeof value === "string") return DRILLING_WORDS[value] ?? value;
  if (field === "devices" && Array.isArray(value)) return `${value.length} device${value.length === 1 ? "" : "s"}`;
  if (field === "locations" && Array.isArray(value)) {
    const parts = value.map((l) => {
      const x = l as { area?: unknown; spot?: unknown };
      return x.spot ? `${x.area} › ${x.spot}` : String(x.area);
    });
    return parts.length ? parts.join(", ") : "none";
  }
  if (Array.isArray(value)) return value.length ? value.join(", ") : "none";
  return String(value);
}

/** "Staff changed the ball size: C → D", or "Staff confirmed the ball size: C" when the value stays the same. */
export function correctionSummary(field: string, before: unknown, after: unknown): string {
  const label = FIELD_LABELS[field] ?? field;
  if (JSON.stringify(before ?? null) === JSON.stringify(after ?? null)) return `Staff confirmed ${label}: ${describeValue(field, after)}`;
  return `Staff changed ${label}: ${describeValue(field, before)} → ${describeValue(field, after)}`;
}

/** Fields compared for a RAM change, in the order they are named. */
export interface RamVersionFacts {
  title: string;
  barcode: string;
  solutionType: string | null;
  ballSize: string | null;
  drilling: string;
  isLegacy: boolean;
  partTypes: string | null; // JSON text, compared as text
  holePatterns: string | null;
  mountMethods: string | null;
  armLength: string | null;
  devices: number;
  vehicles: number;
  locations: number;
  parts: number;
}

/**
 * What changed between two versions of a RAM product, in plain words, e.g.
 * "title, devices (173 → 176)". Empty list → only other details changed.
 */
export function ramChanges(before: RamVersionFacts, after: RamVersionFacts): string[] {
  const out: string[] = [];
  const same = (a: unknown, b: unknown) => (a ?? null) === (b ?? null);
  if (!same(before.title, after.title)) out.push("title");
  if (!same(before.barcode, after.barcode)) out.push(`barcode (${before.barcode} → ${after.barcode})`);
  if (!same(before.solutionType, after.solutionType)) out.push(`kind of product (${before.solutionType ?? "none"} → ${after.solutionType ?? "none"})`);
  if (!same(before.partTypes, after.partTypes)) out.push("type");
  if (!same(before.ballSize, after.ballSize)) out.push(`ball size (${before.ballSize ?? "none"} → ${after.ballSize ?? "none"})`);
  if (!same(before.holePatterns, after.holePatterns)) out.push("hole pattern");
  if (!same(before.armLength, after.armLength)) out.push("arm length");
  if (!same(before.mountMethods, after.mountMethods) || !same(before.drilling, after.drilling)) {
    out.push(before.drilling === after.drilling ? "mounting" : `mounting (${DRILLING_WORDS[before.drilling] ?? before.drilling} → ${DRILLING_WORDS[after.drilling] ?? after.drilling})`);
  }
  if (before.isLegacy !== after.isLegacy) out.push(after.isLegacy ? "now marked legacy" : "no longer marked legacy");
  for (const [key, word] of [
    ["parts", "parts"],
    ["devices", "devices"],
    ["vehicles", "vehicle ranges"],
    ["locations", "places it mounts"],
  ] as const) {
    if (before[key] !== after[key]) out.push(`${word} (${before[key]} → ${after[key]})`);
  }
  return out;
}

/** Fields compared for a Shopify change (stock and price deliberately left out). */
export interface ShopifyFacts {
  title: string | null;
  handle: string | null;
  vendor: string | null;
  status: string | null;
  mpn: string | null;
  availability: string | null;
  sku: string | null;
  barcode: string | null;
}

const show = (v: string | null) => v ?? "empty";

/** What changed in Shopify, e.g. ["MPN (RAM-202 → RAM-202U)", "status (DRAFT → ACTIVE)"]. */
export function shopifyChanges(before: ShopifyFacts, after: ShopifyFacts): { words: string[]; fields: Record<string, { from: string | null; to: string | null }> } {
  const words: string[] = [];
  const fields: Record<string, { from: string | null; to: string | null }> = {};
  const check = (key: keyof ShopifyFacts, word: string, withValues: boolean) => {
    const a = before[key] ?? null;
    const b = after[key] ?? null;
    if (a === b) return;
    fields[key] = { from: a, to: b };
    words.push(withValues ? `${word} (${show(a)} → ${show(b)})` : word);
  };
  check("title", "title", false);
  check("handle", "handle", false);
  check("vendor", "vendor", true);
  check("status", "status", true);
  check("mpn", "MPN", true);
  check("barcode", "barcode", true);
  check("sku", "Store SKU", true);
  check("availability", "availability type", true);
  return { words, fields };
}
