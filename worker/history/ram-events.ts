// History lines for RAM data (P.2): written when an import goes live or staff
// roll back, by comparing the import becoming live with the one it replaces.
//
//  - added / back: in the new import, not in the old one. "Back" when this SKU
//    already has an added/back line (it was live before, then dropped).
//  - removed: in the old import, not in the new one.
//  - changed: same SKU, different version (fingerprint). Named fields come from
//    the version columns, a few fields of the clean record, and list counts.
// Added/removed are written with one INSERT … SELECT each (cheap even for a
// first import of every RAM product); changed lines are worded here.

import { historyStatements, ramChanges, type HistoryEvent, type RamVersionFacts } from "./record";

export interface RamHistoryInput {
  newImportId: string;
  /** The import live until now; null for the very first import. */
  oldImportId: string | null;
  actor: string;
  at: number;
  mode: "update" | "rollback";
}

interface ChangedRow {
  sku: string;
  old_hash: string;
  new_hash: string;
  [k: string]: string | number | null;
}

const facts = (r: ChangedRow, p: "o" | "n"): RamVersionFacts => ({
  title: String(r[`${p}_title`] ?? ""),
  barcode: String(r[`${p}_barcode`] ?? ""),
  solutionType: (r[`${p}_solution_type`] as string | null) ?? null,
  ballSize: (r[`${p}_ball_size`] as string | null) ?? null,
  drilling: String(r[`${p}_drilling`] ?? ""),
  isLegacy: r[`${p}_is_legacy`] === 1,
  partTypes: (r[`${p}_part_types`] as string | null) ?? null,
  holePatterns: (r[`${p}_hole_patterns`] as string | null) ?? null,
  mountMethods: (r[`${p}_mount_methods`] as string | null) ?? null,
  armLength: (r[`${p}_arm_length`] as string | null) ?? null,
  devices: Number(r[`${p}_devices`] ?? 0),
  vehicles: Number(r[`${p}_vehicles`] ?? 0),
  locations: Number(r[`${p}_locations`] ?? 0),
  parts: Number(r[`${p}_parts`] ?? 0),
});

const versionColumns = (p: "o" | "n", v: string, hash: string) => `
  ${v}.title AS ${p}_title, ${v}.barcode AS ${p}_barcode, ${v}.solution_type AS ${p}_solution_type, ${v}.ball_size AS ${p}_ball_size,
  ${v}.drilling AS ${p}_drilling, ${v}.is_legacy AS ${p}_is_legacy,
  json_extract(${v}.data_json, '$.partTypes') AS ${p}_part_types, json_extract(${v}.data_json, '$.holePatterns') AS ${p}_hole_patterns,
  json_extract(${v}.data_json, '$.mountMethods') AS ${p}_mount_methods, json_extract(${v}.data_json, '$.armLength') AS ${p}_arm_length,
  (SELECT count(*) FROM ram_version_devices x WHERE x.hash = ${hash}) AS ${p}_devices,
  (SELECT count(*) FROM ram_version_vehicles x WHERE x.hash = ${hash}) AS ${p}_vehicles,
  (SELECT count(*) FROM ram_version_locations x WHERE x.hash = ${hash}) AS ${p}_locations,
  (SELECT count(*) FROM ram_version_parts x WHERE x.hash = ${hash}) AS ${p}_parts`;

/** Statements writing the RAM history lines for this switch. Add them to the switch's own batch. */
export async function ramHistoryStatements(db: D1Database, input: RamHistoryInput): Promise<D1PreparedStatement[]> {
  const { newImportId, oldImportId, actor, at, mode } = input;
  const rolled = mode === "rollback";
  const stmts: D1PreparedStatement[] = [];

  // Added or back (the old import may be null: then every SKU is new).
  stmts.push(
    db
      .prepare(
        `INSERT INTO product_history (id, at, kind, ram_sku, import_id, actor, summary)
         SELECT lower(hex(randomblob(16))), ?1, x.kind, x.sku, ?2, ?4,
                CASE x.kind WHEN 'ram_back' THEN ?5 ELSE ?6 END
         FROM (
           SELECT n.sku AS sku,
                  CASE WHEN EXISTS (SELECT 1 FROM product_history h WHERE h.ram_sku = n.sku AND h.kind IN ('ram_added', 'ram_back'))
                       THEN 'ram_back' ELSE 'ram_added' END AS kind
           FROM import_products n
           WHERE n.import_id = ?2 AND NOT EXISTS (SELECT 1 FROM import_products o WHERE o.import_id = ?3 AND o.sku = n.sku)
         ) x`,
      )
      .bind(
        at,
        newImportId,
        oldImportId,
        actor,
        rolled ? "Back in RAM's data: staff rolled back to an earlier update" : "Back in RAM's file",
        rolled ? "Back in RAM's data: staff rolled back to an earlier update" : "Added by a RAM update",
      ),
  );

  if (!oldImportId) return stmts;

  // Removed.
  stmts.push(
    db
      .prepare(
        `INSERT INTO product_history (id, at, kind, ram_sku, import_id, actor, summary)
         SELECT lower(hex(randomblob(16))), ?1, 'ram_removed', o.sku, ?2, ?4, ?5
         FROM import_products o
         WHERE o.import_id = ?3 AND NOT EXISTS (SELECT 1 FROM import_products n WHERE n.import_id = ?2 AND n.sku = o.sku)`,
      )
      .bind(at, newImportId, oldImportId, actor, rolled ? "Not in RAM's data after staff rolled back to an earlier update" : "No longer in RAM's file"),
  );

  // Changed: worded one by one (normally a few dozen a night).
  const changed = await db
    .prepare(
      `SELECT n.sku AS sku, o.hash AS old_hash, n.hash AS new_hash, ${versionColumns("o", "ov", "o.hash")}, ${versionColumns("n", "nv", "n.hash")}
       FROM import_products n
       JOIN import_products o ON o.import_id = ?2 AND o.sku = n.sku
       JOIN ram_product_versions ov ON ov.hash = o.hash
       JOIN ram_product_versions nv ON nv.hash = n.hash
       WHERE n.import_id = ?1 AND n.hash <> o.hash
       ORDER BY n.sku`,
    )
    .bind(newImportId, oldImportId)
    .all<ChangedRow>();

  const events: HistoryEvent[] = changed.results.map((r) => {
    const words = ramChanges(facts(r, "o"), facts(r, "n"));
    const what = words.length ? words.join(", ") : "other details";
    return {
      at,
      kind: "ram_changed",
      ramSku: r.sku,
      importId: newImportId,
      actor,
      summary: rolled ? `Rolled back by staff: ${what}` : `RAM changed: ${what}`,
      details: { oldVersion: r.old_hash, newVersion: r.new_hash, title: r.o_title !== r.n_title ? { from: r.o_title, to: r.n_title } : undefined },
    };
  });
  stmts.push(...historyStatements(db, null, events));
  return stmts;
}
