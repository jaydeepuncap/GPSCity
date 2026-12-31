// Saves one import into D1, writing ONLY products that changed (R1 import).
//
// Each cleaned product gets a fingerprint (SHA-256 of its clean record). A new
// row in ram_product_versions (plus its parts/devices/vehicles/locations) is
// written only when that fingerprint has never been seen; otherwise the import
// just points at the existing version. So a normal night writes the changed
// products plus one small row per product in import_products.
//
// This does NOT make the import live: it leaves it in status "validating".
// Validation and the switch-over are separate (worker/import/switch.ts).
//
// D1 limits respected (https://developers.cloudflare.com/d1/platform/limits/):
// max 100 bound values per statement, so multi-row inserts are chunked; work is
// sent with db.batch() (one transaction per batch, all-or-nothing) a few dozen
// products at a time. Raw D1 statements are used here instead of Drizzle to
// keep bulk writes small and predictable.

import type { CleanProduct } from "./normalise";

export const LIVE_IMPORT_KEY = (feedType: string) => `live_import:${feedType}`;

/** Products buffered before writing one batch. */
const PRODUCTS_PER_BATCH = 40;
/** D1: maximum bound values per statement. */
const MAX_PARAMS = 100;

export interface ImportCounts {
  products: number;
  kits: number;
  kitsWithParts: number;
  partReferences: number; // RAM's raw "components" entries (acceptance count)
  partReferencesUsable: number; // after cleaning (self-references removed)
  brokenPartReferences: number; // usable references to a SKU that is not in this file
  devices: number; // distinct make+model in RAM's main device lists
  vehicleProducts: number; // products with year/make/model vehicle fit
  legacy: number;
}

export interface WriteSummary {
  importId: string;
  productsTotal: number;
  newVersions: number;
  added: number;
  changed: number;
  removed: number;
  counts: ImportCounts;
  /** Plain-English data problems (duplicates etc.). Validation decides if they block going live. */
  problems: string[];
  warningsCount: number;
  duplicateSkus: number;
  duplicateBarcodes: number;
}

export interface StartImportOptions {
  feedType: "shopify" | "sellable" | "discontinued";
  source: "api" | "file";
  fileKey?: string | null;
  fileName?: string | null;
  fileGeneratedAt?: string | null;
  fileBytes?: number | null;
  startedBy: string; // "schedule" or staff user id
  /** The store `startedBy` is staff of; leave out for the nightly job and the command line */
  staffOf?: string;
  /** For tests; defaults to a random id */
  importId?: string;
}

export interface ImportWriter {
  readonly importId: string;
  /** imageUrl: RAM's first picture, saved beside the product, outside its fingerprint. */
  add(product: CleanProduct, imageUrl?: string | null): Promise<void>;
  /** Write what's left, compare with the live import, save the summary. */
  finish(extraProblems?: string[]): Promise<WriteSummary>;
}

/** Stable fingerprint of a clean record. */
export async function fingerprint(product: CleanProduct): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(product));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Multi-row INSERT statements, chunked so no statement exceeds MAX_PARAMS values. */
function insertMany(
  db: D1Database,
  table: string,
  columns: string[],
  rows: unknown[][],
  conflict: "" | "OR IGNORE" = "",
): D1PreparedStatement[] {
  if (!rows.length) return [];
  const perStatement = Math.max(1, Math.floor(MAX_PARAMS / columns.length));
  const out: D1PreparedStatement[] = [];
  const rowSql = `(${columns.map(() => "?").join(",")})`;
  for (let i = 0; i < rows.length; i += perStatement) {
    const chunk = rows.slice(i, i + perStatement);
    const sql = `INSERT ${conflict} INTO ${table} (${columns.join(",")}) VALUES ${chunk.map(() => rowSql).join(",")}`;
    out.push(db.prepare(sql).bind(...chunk.flat()));
  }
  return out;
}

export async function getLiveImportId(db: D1Database, feedType: string): Promise<string | null> {
  const row = await db.prepare("SELECT value_json FROM settings WHERE shop_id = '' AND key = ?").bind(LIVE_IMPORT_KEY(feedType)).first<{ value_json: string }>();
  if (!row) return null;
  try {
    const v = JSON.parse(row.value_json);
    return typeof v === "string" ? v : null;
  } catch {
    return null;
  }
}

export async function startImport(db: D1Database, opts: StartImportOptions): Promise<ImportWriter> {
  const importId = opts.importId ?? crypto.randomUUID();
  await db
    .prepare(
      `INSERT INTO feed_imports (id, feed_type, source, file_key, file_name, file_generated_at, file_bytes, status, started_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'running', ?)`,
    )
    .bind(importId, opts.feedType, opts.source, opts.fileKey ?? null, opts.fileName ?? null, opts.fileGeneratedAt ?? null, opts.fileBytes ?? null, opts.startedBy)
    .run();

  const buffer: CleanProduct[] = [];
  const pictures = new Map<string, string | null>(); // sku -> RAM's picture, for the buffered products
  const seenSkus = new Set<string>();
  const barcodeOwner = new Map<string, string>();
  const devices = new Set<string>();
  const problems: string[] = [];
  const counts: ImportCounts = {
    products: 0,
    kits: 0,
    kitsWithParts: 0,
    partReferences: 0,
    partReferencesUsable: 0,
    brokenPartReferences: 0,
    devices: 0,
    vehicleProducts: 0,
    legacy: 0,
  };
  let newVersions = 0;
  let warningsCount = 0;
  let duplicateSkus = 0;
  let duplicateBarcodes = 0;

  async function flush() {
    if (!buffer.length) return;
    const batch = buffer.splice(0, buffer.length);
    const hashes = await Promise.all(batch.map(fingerprint));

    // Which fingerprints already exist? (batch size < MAX_PARAMS)
    const unique = [...new Set(hashes)];
    const existing = new Set<string>();
    const found = await db
      .prepare(`SELECT hash FROM ram_product_versions WHERE hash IN (${unique.map(() => "?").join(",")})`)
      .bind(...unique)
      .all<{ hash: string }>();
    for (const r of found.results) existing.add(r.hash);

    const stmts: D1PreparedStatement[] = [];
    const versionRows: unknown[][] = [];
    const partRows: unknown[][] = [];
    const deviceRows: unknown[][] = [];
    const vehicleRows: unknown[][] = [];
    const locationRows: unknown[][] = [];
    const importRows: unknown[][] = [];

    const now = Date.now();
    const skuRows: unknown[][] = [];
    batch.forEach((p, i) => {
      const hash = hashes[i];
      skuRows.push([p.sku, now]);
      importRows.push([importId, p.sku, hash, pictures.get(p.sku) ?? null]);
      pictures.delete(p.sku);
      if (existing.has(hash)) return;
      existing.add(hash); // same version twice in one batch: write once
      newVersions++;
      versionRows.push([hash, p.sku, p.barcode, p.title, p.solutionType, p.isLegacy ? 1 : 0, p.ballSize, p.drilling, JSON.stringify(p)]);
      p.components.forEach((part, pos) => partRows.push([hash, part, pos]));
      for (const d of p.devices) deviceRows.push([hash, d.make, d.model, d.types.join("|"), d.best ? 1 : 0, d.listed ? 1 : 0]);
      for (const v of p.vehicles) vehicleRows.push([hash, v.make, v.model, v.yearFrom, v.yearTo, v.kind, v.best ? 1 : 0]);
      for (const l of p.locations) locationRows.push([hash, l.area, l.spot ?? ""]);
    });

    stmts.push(
      // Every RAM SKU gets its permanent row first: import_products (and staff
      // edits, links, history) are linked to it.
      ...insertMany(db, "ram_products", ["sku", "first_seen_at"], skuRows, "OR IGNORE"),
      ...insertMany(
        db,
        "ram_product_versions",
        ["hash", "sku", "barcode", "title", "solution_type", "is_legacy", "ball_size", "drilling", "data_json"],
        versionRows,
        "OR IGNORE",
      ),
      ...insertMany(db, "ram_version_parts", ["hash", "part_sku", "position"], partRows, "OR IGNORE"),
      ...insertMany(db, "ram_version_devices", ["hash", "make", "model", "types", "best", "listed"], deviceRows, "OR IGNORE"),
      ...insertMany(db, "ram_version_vehicles", ["hash", "make", "model", "year_from", "year_to", "kind", "best"], vehicleRows),
      ...insertMany(db, "ram_version_locations", ["hash", "area", "spot"], locationRows, "OR IGNORE"),
      ...insertMany(db, "import_products", ["import_id", "sku", "hash", "image_url"], importRows),
    );
    await db.batch(stmts);
  }

  return {
    importId,

    async add(p: CleanProduct, imageUrl: string | null = null) {
      if (seenSkus.has(p.sku)) {
        duplicateSkus++;
        if (duplicateSkus <= 20) problems.push(`SKU ${p.sku} appears more than once; only the first was kept.`);
        return;
      }
      seenSkus.add(p.sku);
      pictures.set(p.sku, imageUrl);
      const owner = barcodeOwner.get(p.barcode);
      if (owner) {
        duplicateBarcodes++;
        if (duplicateBarcodes <= 20) problems.push(`Barcode ${p.barcode} is used by both ${owner} and ${p.sku}.`);
      }
      else barcodeOwner.set(p.barcode, p.sku);

      counts.products++;
      counts.partReferences += p.rawComponentCount;
      counts.partReferencesUsable += p.components.length;
      if (p.solutionType === "Complete kits") {
        counts.kits++;
        if (p.components.length) counts.kitsWithParts++;
      }
      if (p.isLegacy) counts.legacy++;
      if (p.vehicles.some((v) => v.yearFrom !== null)) counts.vehicleProducts++;
      for (const d of p.devices) if (d.listed) devices.add(`${d.make}\u0000${d.model}`);
      warningsCount += p.warnings.length;

      buffer.push(p);
      if (buffer.length >= PRODUCTS_PER_BATCH) await flush();
    },

    async finish(extraProblems: string[] = []) {
      await flush();
      if (duplicateSkus > 20) problems.push(`…and ${duplicateSkus - 20} more repeated SKUs.`);
      if (duplicateBarcodes > 20) problems.push(`…and ${duplicateBarcodes - 20} more shared barcodes.`);
      counts.devices = devices.size;
      const broken = await db
        .prepare(
          `SELECT count(*) AS n FROM import_products i JOIN ram_version_parts p ON p.hash = i.hash
           WHERE i.import_id = ?1 AND NOT EXISTS (SELECT 1 FROM import_products j WHERE j.import_id = ?1 AND j.sku = p.part_sku)`,
        )
        .bind(importId)
        .first<{ n: number }>();
      counts.brokenPartReferences = broken?.n ?? 0;
      const allProblems = [...extraProblems, ...problems];

      // Compare with the live import (if any).
      const liveId = await getLiveImportId(db, opts.feedType);
      let added = counts.products;
      let changed = 0;
      let removed = 0;
      if (liveId) {
        const r = await db
          .prepare(
            `SELECT
               (SELECT count(*) FROM import_products n WHERE n.import_id = ?1
                  AND NOT EXISTS (SELECT 1 FROM import_products o WHERE o.import_id = ?2 AND o.sku = n.sku)) AS added,
               (SELECT count(*) FROM import_products n JOIN import_products o ON o.sku = n.sku AND o.import_id = ?2
                  WHERE n.import_id = ?1 AND o.hash <> n.hash) AS changed,
               (SELECT count(*) FROM import_products o WHERE o.import_id = ?2
                  AND NOT EXISTS (SELECT 1 FROM import_products n WHERE n.import_id = ?1 AND n.sku = o.sku)) AS removed`,
          )
          .bind(importId, liveId)
          .first<{ added: number; changed: number; removed: number }>();
        added = r?.added ?? 0;
        changed = r?.changed ?? 0;
        removed = r?.removed ?? 0;
      }

      await db
        .prepare(
          `UPDATE feed_imports SET status = 'validating', products_total = ?, products_added = ?, products_changed = ?,
             products_removed = ?, counts_json = ?, problems_json = ?, warnings_count = ? WHERE id = ?`,
        )
        .bind(counts.products, added, changed, removed, JSON.stringify(counts), JSON.stringify(allProblems), warningsCount, importId)
        .run();

      return {
        importId,
        productsTotal: counts.products,
        newVersions,
        added,
        changed,
        removed,
        counts,
        problems: allProblems,
        warningsCount,
        duplicateSkus,
        duplicateBarcodes,
      };
    },
  };
}
