// Migration 0012 lets two stores use the same setting names, and gives rows that
// were written between 0011 and the new code to the one store. It STOPS before
// changing anything when it isn't clear whose such rows are. MADE-UP data.
import { afterEach, describe, expect, test } from "vitest";
import { upsertVariantRows } from "../matching/bulk";
import { relinkAll } from "../matching/relink";
import { addStore, applyMigration, migrationFiles, openLocalDb, type LocalDb } from "../test-support/local-db";

const M12 = migrationFiles().find((f) => f.startsWith("0012_"))!;
type Row = Record<string, unknown>;
let local: LocalDb;
afterEach(() => local?.close());
const run = (sql: string, ...b: unknown[]) => local.db.prepare(sql).bind(...b).run();
const all = async (sql: string) => (await local.db.prepare(sql).all<Row>()).results;
const TABLES = [
  "shops", "feed_imports", "ram_products", "shopify_products", "shopify_variants", "product_links", "manual_links", "product_syncs", "pins_hides", "corrections",
  "question_flow_versions", "question_flow_draft", "question_flow_checks", "settings", "audit_log", "product_history",
];
async function everything(withStore = true) {
  const out: Record<string, string[]> = {};
  for (const t of TABLES) out[t] = (await all(`SELECT * FROM ${t}`)).map((r) => JSON.stringify(withStore ? r : { ...r, shop_id: null })).sort();
  return out;
}

const V = "gid://shopify/ProductVariant/1";
/** One of everything, as code that doesn't name the store writes it after 0011. */
async function unnamedRows() {
  await run("INSERT INTO ram_products (sku) VALUES ('RAM-A')");
  await run("INSERT INTO shopify_products (id, handle, title) VALUES ('p1', 'h', 't')");
  await run("INSERT INTO shopify_variants (variant_id, product_id) VALUES (?, 'p1')", V);
  await run("INSERT INTO product_links (variant_id, ram_sku) VALUES (?, 'RAM-A')", V);
  await run("INSERT INTO manual_links (variant_id, ram_sku, created_by) VALUES (?, 'RAM-A', '101')", V);
  await run("INSERT INTO product_syncs (id, kind, status) VALUES ('s1', 'bulk', 'completed')");
  await run("INSERT INTO pins_hides (id, kit_sku, action, created_by) VALUES ('h1', 'RAM-A', 'hide', '101')");
  await run("INSERT INTO corrections (id, sku, field, value_json, created_by) VALUES ('c1', 'RAM-A', 'ballSize', '\"C\"', '101')");
  await run("INSERT INTO question_flow_versions (version, flow_json, summary, published_by) VALUES (1, '{}', 'x', 'system'), (2, '{}', 'x', '101')");
  await run("INSERT INTO question_flow_draft (flow_json, based_on_version, updated_by) VALUES ('{}', 2, '101')");
  await run("INSERT INTO question_flow_checks (flow_hash, data_fingerprint, enabled_paths, ok, report_json, checked_by) VALUES ('h', 'd', '[]', 1, '{}', '101')");
  await run("INSERT INTO settings (key, value_json) VALUES ('ranking', '[]'), ('nightly_last', '{}'), ('live_import:shopify', '\"i1\"'), ('import_limits', '{}'), ('ram_etag:shopify', '\"e\"'), ('token_lock:x', '1')");
  await run("INSERT INTO audit_log (id, actor, action) VALUES ('a1', '101', 'rules.hide'), ('a2', '101', 'import.rollback'), ('a3', 'schedule', 'import.live'), ('a4', 'cli:local', 'import.live'), ('a5', 'schedule', 'nightly.run')");
  await run("INSERT INTO product_history (id, kind, ram_sku, actor, summary) VALUES ('x1', 'hidden', 'RAM-A', '101', 'x'), ('x2', 'ram_added', 'RAM-A', 'schedule', 'x')");
}

test("rows the older code wrote just after 0012 go to their store at the next product read, and links work again", async () => {
  local = await openLocalDb();
  await addStore(local.db, "1001");
  await run("INSERT INTO shopify_products (id, handle, title, vendor) VALUES ('p1', 'h', 'old', 'RAM Mount')");
  await run("INSERT INTO shopify_variants (variant_id, product_id) VALUES (?, 'p1')", V);
  await run("INSERT INTO product_links (variant_id) VALUES (?)", V);
  await upsertVariantRows(local.db, [[V, "p1", "h", "new", "RAM Mount", "ACTIVE", "S", null, null, null, 1, null, null, null]], Date.now(), { shopId: "1001", actor: "schedule" });
  await relinkAll(local.db, "1001");
  for (const t of ["shopify_products", "shopify_variants", "product_links"]) expect([t, await all(`SELECT shop_id FROM ${t}`)]).toEqual([t, [{ shop_id: "1001" }]]);
  // Another store's row is never taken over.
  await upsertVariantRows(local.db, [[V, "p1", "h", "taken", "RAM Mount", "ACTIVE", "S", null, null, null, 1, null, null, null]], Date.now(), { shopId: "2002", actor: "schedule" });
  expect(await all("SELECT shop_id, title FROM shopify_products")).toEqual([{ shop_id: "1001", title: "new" }]);
}, 60_000);

describe("migration 0012", () => {
  test("one store: rows without a store become its own, nothing else changes, and a second store can then save the same names", async () => {
    local = await openLocalDb({ stopBefore: "0012" });
    await addStore(local.db, "1001");
    await unnamedRows();
    const before = await everything(false);
    await applyMigration(local.db, M12);
    expect(await everything(false)).toEqual(before);
    expect(await all("PRAGMA foreign_key_check")).toEqual([]);
    for (const t of TABLES.filter((t) => !["shops", "feed_imports", "ram_products", "settings", "audit_log", "product_history"].includes(t))) {
      expect([t, await all(`SELECT DISTINCT shop_id FROM ${t}`)]).toEqual([t, [{ shop_id: "1001" }]]);
    }
    expect((await all("SELECT key FROM settings WHERE shop_id = '' ORDER BY key")).map((r) => r.key)).toEqual(["import_limits", "live_import:shopify", "ram_etag:shopify", "token_lock:x"]);
    expect((await all("SELECT id FROM audit_log WHERE shop_id IS NULL ORDER BY id")).map((r) => r.id)).toEqual(["a3", "a4"]);
    expect(await all("SELECT id FROM product_history WHERE shop_id IS NULL")).toEqual([{ id: "x2" }]);

    await run("INSERT INTO settings (shop_id, key, value_json) VALUES ('2002', 'ranking', '[]')");
    await run("INSERT INTO question_flow_versions (shop_id, version, flow_json, summary, published_by) VALUES ('2002', 1, '{}', 'x', 'system')");
    await run("INSERT INTO question_flow_draft (shop_id, flow_json, based_on_version, updated_by) VALUES ('2002', '{}', 1, '202')");
    await run("INSERT INTO question_flow_checks (shop_id, flow_hash, data_fingerprint, enabled_paths, ok, report_json, checked_by) VALUES ('2002', 'h', 'd', '[]', 1, '{}', '202')");
    await expect(run("INSERT INTO settings (shop_id, key, value_json) VALUES ('2002', 'ranking', '[]')")).rejects.toThrow(/UNIQUE/);
  }, 60_000);

  for (const stores of [["1001", "2002"], []]) {
    test(`${stores.length ? "two stores" : "no store"} and rows that don't say whose they are: stops, nothing changed`, async () => {
      local = await openLocalDb({ stopBefore: "0012" });
      for (const id of stores) await addStore(local.db, id, `store-${id}.myshopify.com`);
      await unnamedRows();
      const before = await everything();
      await expect(applyMigration(local.db, M12)).rejects.toThrow(/expected_exactly_one_store/);
      expect(await everything()).toEqual(before);
    }, 60_000);
  }

  test("two stores whose rows all say whose they are: goes ahead, and gives nothing to either", async () => {
    local = await openLocalDb({ stopBefore: "0012" });
    for (const id of ["1001", "2002"]) await addStore(local.db, id, `store-${id}.myshopify.com`);
    await run("INSERT INTO settings (shop_id, key, value_json) VALUES ('1001', 'ranking', '[]'), ('', 'nightly_last', '{}'), ('', 'matching_summary', '{}'), ('', 'live_import:shopify', '\"i1\"')");
    await run("INSERT INTO audit_log (id, actor, action) VALUES ('a5', 'schedule', 'nightly.run'), ('a4', 'cli:local', 'import.live')");
    await run("INSERT INTO pins_hides (shop_id, id, kit_sku, action, created_by) VALUES ('2002', 'h1', 'RAM-A', 'hide', '202')").catch(() => {});
    const before = await everything();
    before.settings = before.settings.filter((r) => !r.includes("matching_summary")); // no store's: made again by each store
    await applyMigration(local.db, M12);
    expect(await everything()).toEqual(before);
  }, 60_000);
});
