// Migration 0011 gives every existing row to the one store in the database
// without losing or changing anything else, and STOPS before changing anything
// when it isn't clear whose the rows are. Local D1, MADE-UP data. The same check
// on a copy of the real test database is run by hand (it never goes in this repo).
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { applyMigration, migrationFiles, openLocalDb, type LocalDb } from "../test-support/local-db";

const M11 = migrationFiles().find((f) => f.startsWith("0011_"))!;
const V = (n: number) => `gid://shopify/ProductVariant/${n}`;
const P = (n: number) => `gid://shopify/Product/${n}`;
type Row = Record<string, unknown>;

const run = (db: D1Database, sql: string, ...b: unknown[]) => db.prepare(sql).bind(...b).run();
const all = async (db: D1Database, sql: string) => (await db.prepare(sql).all<Row>()).results;
const addStore = (db: D1Database, id: string) => run(db, "INSERT INTO shops (id, domain, access_token) VALUES (?, ?, 'made-up')", id, `store-${id}.myshopify.com`);

/** How the code from before 0011 saved a setting (it knew one store only). */
const oldSave = (db: D1Database, key: string) =>
  run(db, "INSERT INTO settings (key, value_json, updated_by, updated_at) VALUES (?, '{\"new\":1}', 'system', 3000) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json", key);

const STORE_TABLES = [
  "shopify_products", "shopify_variants", "product_links", "manual_links", "product_syncs", "pins_hides", "corrections",
  "question_flow_versions", "question_flow_draft", "question_flow_checks", "settings", "audit_log", "product_history",
];

const APP_KEYS = ["live_import:shopify", "ram_etag:shopify", "import_limits", "token_lock:store-1001.myshopify.com"];
const STORE_KEYS = ["connection_rules", "engine_settings", "matching_summary", "nightly_last", "ram_vendors", "ranking"];

/** One of everything, in the layout before 0011. */
async function oldData(db: D1Database) {
  await run(db, "INSERT INTO feed_imports (id, feed_type, source, status, started_by, started_at) VALUES ('imp1', 'shopify', 'file', 'live', 'schedule', 1000)");
  for (const sku of ["RAM-A", "RAM-B"]) {
    await run(db, "INSERT INTO ram_products (sku, first_seen_at) VALUES (?, 1000)", sku);
    await run(db, "INSERT INTO ram_product_versions (hash, sku, barcode, title, drilling, data_json) VALUES (?, ?, ?, ?, 'unknown', '{}')", `h-${sku}`, sku, `bc-${sku}`, sku);
    await run(db, "INSERT INTO import_products (import_id, sku, hash) VALUES ('imp1', ?, ?)", sku, `h-${sku}`);
  }
  for (const n of [1, 2]) {
    await run(db, "INSERT INTO shopify_products (id, handle, title, vendor, status, mpn, synced_at) VALUES (?, ?, ?, 'RAM Mount', 'ACTIVE', ?, 2000)", P(n), `h-${n}`, `Product ${n}`, n === 1 ? "RAM-A" : null);
    await run(db, "INSERT INTO shopify_variants (variant_id, product_id, sku, barcode, synced_at) VALUES (?, ?, ?, ?, 2000)", V(n), P(n), `S${n}`, `x${n}`);
    await run(db, "INSERT INTO product_links (variant_id, ram_sku, method, computed_at) VALUES (?, ?, ?, 2100)", V(n), n === 1 ? "RAM-A" : "RAM-B", n === 1 ? "mpn" : "manual");
  }
  await run(db, "INSERT INTO manual_links (variant_id, ram_sku, reason, created_by, created_at) VALUES (?, 'RAM-B', 'same part', 'staff-1', 2050)", V(2));
  await run(db, "INSERT INTO product_syncs (id, kind, status, started_at) VALUES ('sync1', 'bulk', 'completed', 1900)");
  await run(db, "INSERT INTO pins_hides (id, kit_sku, action, created_by, created_at) VALUES ('pin1', 'RAM-A', 'hide', 'staff-1', 2200)");
  await run(db, "INSERT INTO corrections (id, sku, field, value_json, created_by, created_at) VALUES ('c1', 'RAM-A', 'ballSize', '\"C\"', 'staff-1', 2300)");
  for (const v of [1, 2]) await run(db, "INSERT INTO question_flow_versions (version, flow_json, summary, published_by, published_at) VALUES (?, '{}', 'made up', 'staff-1', ?)", v, 2400 + v);
  await run(db, "INSERT INTO question_flow_draft (id, flow_json, based_on_version, revision, updated_by, updated_at) VALUES (1, '{}', 2, 7, 'staff-1', 2500)");
  await run(db, "INSERT INTO question_flow_checks (id, flow_hash, data_fingerprint, enabled_paths, ok, report_json, checked_by, checked_at) VALUES (1, 'fh', 'df', '[]', 1, '{}', 'staff-1', 2600)");
  for (const k of [...APP_KEYS, ...STORE_KEYS]) await run(db, "INSERT INTO settings (key, value_json, updated_by, updated_at) VALUES (?, ?, 'staff-1', 2700)", k, k === "live_import:shopify" ? '"imp1"' : k === "ram_vendors" ? '["RAM Mount"]' : "{}");
  for (const a of ["import.live", "import.rollback", "matching.manual_link", "rules.hide", "settings.save", "nightly.run"]) {
    await run(db, "INSERT INTO audit_log (id, actor, action, at) VALUES (?, 'staff-1', ?, 2800)", `a-${a}`, a);
  }
  for (const k of ["ram_added", "ram_changed", "ram_removed", "ram_back"]) await run(db, "INSERT INTO product_history (id, at, kind, ram_sku, import_id, actor, summary) VALUES (?, 1000, ?, 'RAM-A', 'imp1', 'schedule', 'made up')", `h-${k}`, k);
  for (const k of ["shopify_added", "link_changed", "manual_link", "hidden", "correction_added"]) {
    await run(db, "INSERT INTO product_history (id, at, kind, ram_sku, variant_id, sync_id, actor, summary) VALUES (?, 2900, ?, 'RAM-A', ?, 'sync1', 'staff-1', 'made up')", `h-${k}`, k, V(1));
  }
}

const sorted = (rows: Row[]) => rows.map((r) => JSON.stringify(Object.fromEntries(Object.entries(r).sort(([a], [b]) => (a < b ? -1 : 1))))).sort();
const tableNames = async (db: D1Database) =>
  (await all(db, "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '\\_cf%' ESCAPE '\\' ORDER BY name")).map((r) => String(r.name));
async function everything(db: D1Database, withStore = true) {
  const out: Record<string, string[]> = {};
  for (const t of await tableNames(db)) {
    const rows = await all(db, `SELECT * FROM ${t}`);
    out[t] = sorted(withStore || !STORE_TABLES.includes(t) ? rows : rows.map(({ shop_id: _, ...r }) => r));
  }
  return out;
}

describe("migration 0011 with one store", () => {
  let local: LocalDb;
  let before: Record<string, string[]>;
  beforeAll(async () => {
    local = await openLocalDb({ stopBefore: "0011" });
    await addStore(local.db, "1001");
    await oldData(local.db);
    before = await everything(local.db);
    await applyMigration(local.db, M11);
  }, 60_000);
  afterAll(async () => { await local?.close(); });

  test("every row is still there, with the same values", async () => {
    for (const t of STORE_TABLES) expect(before[t]?.length, `made-up rows in ${t}`).toBeGreaterThan(0);
    expect(await everything(local.db, false)).toEqual(before);
    expect(await all(local.db, "PRAGMA foreign_key_check")).toEqual([]);
  });

  test("every store row belongs to the store; RAM's data belongs to none", async () => {
    for (const t of STORE_TABLES.filter((t) => !["settings", "audit_log", "product_history"].includes(t))) {
      expect(await all(local.db, `SELECT DISTINCT shop_id FROM ${t}`), t).toEqual([{ shop_id: "1001" }]);
    }
    const keys = async (id: string) => (await all(local.db, `SELECT key FROM settings WHERE shop_id = '${id}' ORDER BY key`)).map((r) => r.key);
    expect(await keys("")).toEqual([...APP_KEYS].sort());
    expect(await keys("1001")).toEqual([...STORE_KEYS].sort());
    expect(await all(local.db, "SELECT action FROM audit_log WHERE shop_id IS NULL ORDER BY action")).toEqual([{ action: "import.live" }, { action: "import.rollback" }]);
    expect(await all(local.db, "SELECT kind FROM product_history WHERE shop_id IS NULL ORDER BY kind")).toEqual(["ram_added", "ram_back", "ram_changed", "ram_removed"].map((kind) => ({ kind })));
    expect(await all(local.db, "SELECT DISTINCT shop_id FROM audit_log WHERE shop_id IS NOT NULL UNION SELECT DISTINCT shop_id FROM product_history WHERE shop_id IS NOT NULL")).toEqual([{ shop_id: "1001" }]);
  });

  test("the code from before it still saves over the same rows instead of adding second ones", async () => {
    const count = async () => (await all(local.db, "SELECT (SELECT count(*) FROM settings) s, (SELECT count(*) FROM question_flow_checks) c, (SELECT count(*) FROM product_links) l"))[0];
    const was = await count();
    await oldSave(local.db, "matching_summary");
    await run(local.db, "INSERT INTO question_flow_checks (id, flow_hash, data_fingerprint, enabled_paths, ok, report_json, checked_by, checked_at) VALUES (1, 'new', 'df', '[]', 1, '{}', 'staff-2', 3000) ON CONFLICT (id) DO UPDATE SET flow_hash = excluded.flow_hash");
    expect(await count()).toEqual(was);
    expect(await all(local.db, "SELECT shop_id, flow_hash FROM question_flow_checks")).toEqual([{ shop_id: "1001", flow_hash: "new" }]);
    expect(await all(local.db, "SELECT shop_id FROM settings WHERE key = 'matching_summary'")).toEqual([{ shop_id: "1001" }]);
    await expect(run(local.db, "INSERT INTO question_flow_versions (version, flow_json, summary, published_by) VALUES (2, '{}', 'again', 'staff-2')")).rejects.toThrow(/UNIQUE/);
  });

  test("removing the store's own row takes nothing else with it", async () => {
    const was = await everything(local.db);
    await run(local.db, "DELETE FROM shops");
    expect({ ...(await everything(local.db)), shops: was.shops }).toEqual(was);
  });
});

describe("migration 0011 when it isn't clear whose the rows are", () => {
  let local: LocalDb | undefined;
  afterEach(async () => { await local?.close(); local = undefined; });
  const open = async () => (local = await openLocalDb({ stopBefore: "0011" })).db;
  /** The migration must fail at its check, with nothing changed but the empty check table. */
  async function refuses(db: D1Database) {
    const was = await everything(db);
    await expect(applyMigration(db, M11)).rejects.toThrow(/expected_exactly_one_store/);
    const { __store_check, ...now } = await everything(db);
    expect(__store_check).toEqual([]);
    expect(now).toEqual(was);
  }

  test("two stores: stops, nothing changed", async () => {
    const db = await open();
    await addStore(db, "1001");
    await addStore(db, "2002");
    await oldData(db);
    await refuses(db);
  }, 60_000);

  test("two stores and no rows yet: stops too", async () => {
    const db = await open();
    await addStore(db, "1001");
    await addStore(db, "2002");
    await refuses(db);
  }, 60_000);

  test("store rows but no store: stops, nothing changed", async () => {
    const db = await open();
    await oldData(db);
    await refuses(db);
  }, 60_000);

  test("no store, only RAM's data and the app's own notes: goes ahead", async () => {
    const db = await open();
    await run(db, "INSERT INTO feed_imports (id, feed_type, source, status, started_by) VALUES ('imp1', 'shopify', 'file', 'live', 'schedule')");
    await run(db, `INSERT INTO settings (key, value_json) VALUES ('live_import:shopify', '"imp1"')`);
    await run(db, "INSERT INTO audit_log (id, actor, action) VALUES ('a', 'schedule', 'import.live'), ('b', 'schedule', 'nightly.run'), ('c', 'system', 'matching.relink_failed')");
    await oldSave(db, "matching_summary"); // what every RAM update does
    await run(db, "INSERT INTO settings (key, value_json) VALUES ('nightly_last', '{}')");
    await run(db, "INSERT INTO question_flow_versions (version, flow_json, summary, published_by) VALUES (1, '{}', 'made up', 'system')");
    expect(await all(db, "SELECT key FROM settings WHERE key = 'matching_summary'")).toHaveLength(1);
    const was = await everything(db);
    await applyMigration(db, M11);
    expect(await everything(db, false)).toEqual(was);
  }, 60_000);
});
