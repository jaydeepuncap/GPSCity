// P.1: migration 0004 copies the OLD layout into the new one without losing a
// row, fills the history from what was already kept, and STOPS (rather than
// copying without a link) if an old row points at something that doesn't exist.
// Local D1, MADE-UP data. The same check on the real files is run by hand
// (see the P.1 notes): it needs the real files, which never go in this repo.
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { addStore, applyMigration, migrationFiles, openLocalDb, type LocalDb } from "../test-support/local-db";
import { relinkAll } from "../matching/relink";

const M4 = migrationFiles().find((f) => f.startsWith("0004_"))!;
const V = (n: string) => `gid://shopify/ProductVariant/${n}`;
const P = (n: string) => `gid://shopify/Product/${n}`;

/** Fill a database that stops at migration 0003 with old-layout rows. */
async function oldData(db: D1Database) {
  const run = (sql: string, ...b: unknown[]) => db.prepare(sql).bind(...b).run();
  // Night 1 (went live, later archived), night 2 (live), night 3 (rejected).
  await run("INSERT INTO feed_imports (id, feed_type, source, status, started_by, started_at) VALUES ('imp1', 'shopify', 'file', 'archived', 'schedule', 1000)");
  await run("INSERT INTO feed_imports (id, feed_type, source, status, started_by, started_at) VALUES ('imp2', 'shopify', 'file', 'live', 'staff-7', 2000)");
  await run("INSERT INTO feed_imports (id, feed_type, source, status, started_by, started_at) VALUES ('imp3', 'shopify', 'file', 'rejected', 'schedule', 3000)");
  for (const sku of ["RAM-A", "RAM-B", "RAM-C", "RAM-NEW"]) {
    await run("INSERT INTO ram_product_versions (hash, sku, barcode, title, drilling, data_json) VALUES (?, ?, ?, ?, 'unknown', '{}')", `h-${sku}`, sku, `bc-${sku}`, sku);
  }
  for (const [imp, sku] of [["imp1", "RAM-A"], ["imp1", "RAM-B"], ["imp2", "RAM-A"], ["imp2", "RAM-B"], ["imp2", "RAM-C"], ["imp3", "RAM-A"], ["imp3", "RAM-NEW"]]) {
    await run("INSERT INTO import_products (import_id, sku, hash) VALUES (?, ?, ?)", imp, sku, `h-${sku}`);
  }
  await run(`INSERT INTO settings (key, value_json) VALUES ('live_import:shopify', '"imp2"')`);
  // A staff edit on a SKU whose import was tidied away long ago, undone later.
  await run("INSERT INTO corrections (id, sku, field, value_json, reason, created_by, created_at, undone_by, undone_at) VALUES ('c-old', 'RAM-GONE', 'drilling', '\"required\"', 'old', 'staff-1', 500, 'staff-2', 600)");
  await run("INSERT INTO corrections (id, sku, field, value_json, reason, created_by, created_at) VALUES ('c-a', 'RAM-A', 'ballSize', '\"C\"', 'wrong in feed', 'staff-1', 2500)");
  // Old one-row-per-variant table: product 1 has a live variant (read recently)
  // and a deleted one (read long ago, stale title); product 3 is fully deleted.
  const old = "INSERT INTO shopify_products (variant_id, product_id, handle, title, vendor, status, sku, barcode, mpn, availability, available_for_sale, price_us, price_ca, shopify_updated_at, deleted, synced_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)";
  await run(old, V("11"), P("1"), "h-1", "New title", "RAM Mount", "ACTIVE", "G11", "b11", "RAM-A", null, 1, "10.00", "13.00", "2026-12-01", 0, 2000);
  await run(old, V("12"), P("1"), "h-1", "Stale title", "RAM Mount", "ACTIVE", "G12", "b12", "RAM-A", null, 0, null, null, null, 1, 1000);
  await run(old, V("21"), P("2"), "h-2", "Two", "RAM Mount", "ACTIVE", "G21", "b21", null, "special_order", 1, null, null, null, 0, 2000);
  await run(old, V("31"), P("3"), "h-3", "Three", "RAM Mount", "ARCHIVED", "G31", null, null, null, 0, null, null, null, 1, 900);
  await run("INSERT INTO product_links (variant_id, ram_sku, method, problems, computed_at) VALUES (?, 'RAM-A', 'mpn', '', 2100)", V("11"));
  await run("INSERT INTO product_links (variant_id, ram_sku, method, problems, computed_at) VALUES (?, 'RAM-B', 'manual', '', 2100)", V("21"));
  await run("INSERT INTO manual_links (variant_id, ram_sku, reason, created_by, created_at) VALUES (?, 'RAM-B', 'same part, new box', 'staff-3', 2050)", V("21"));
  const audit = "INSERT INTO audit_log (id, actor, action, target, details_json, at) VALUES (?, ?, ?, ?, ?, ?)";
  await run(audit, "a1", "staff-3", "matching.manual_link", V("21"), JSON.stringify({ ramSku: "RAM-B", reason: "same part, new box", before: null }), 2050);
  await run(audit, "a2", "staff-3", "matching.manual_link_removed", V("11"), JSON.stringify({ before: { ram_sku: "RAM-C", reason: "x" } }), 2060);
  await run(audit, "a3", "staff-4", "rules.hide", "RAM-A", JSON.stringify({ id: "p1", device: { make: "Apple", model: "iPhone 15" }, reason: "r" }), 2070);
  await run(audit, "a4", "staff-4", "rules.unpin", "RAM-A", JSON.stringify({ id: "p1", removed: { action: "hide" } }), 2080);
  await run(audit, "a5", "staff-4", "rules.pin", "RAM-C", JSON.stringify({ id: "p2", position: 1, reason: "top" }), 2090);
}

const all = async (db: D1Database, sql: string) => (await db.prepare(sql).all()).results;

describe("migration 0004 on old-layout data (local D1, made-up data)", () => {
  let local: LocalDb;
  const before: Record<string, unknown[]> = {};

  beforeAll(async () => {
    local = await openLocalDb({ stopBefore: "0004" });
    await oldData(local.db);
    before.links = await all(local.db, "SELECT * FROM product_links ORDER BY variant_id");
    before.manual = await all(local.db, "SELECT * FROM manual_links ORDER BY variant_id");
    before.corrections = await all(local.db, "SELECT * FROM corrections ORDER BY id");
    before.imports = await all(local.db, "SELECT * FROM import_products ORDER BY import_id, sku");
    before.variants = await all(
      local.db,
      "SELECT variant_id, product_id, sku, barcode, available_for_sale, price_us, price_ca, shopify_updated_at, deleted, synced_at FROM shopify_products ORDER BY variant_id",
    );
    await applyMigration(local.db, M4);
  }, 60_000);
  afterAll(async () => {
    await local?.close();
  });

  test("no row is lost and every link holds", async () => {
    expect(await all(local.db, "SELECT * FROM product_links ORDER BY variant_id")).toEqual(before.links);
    expect(await all(local.db, "SELECT * FROM manual_links ORDER BY variant_id")).toEqual(before.manual);
    expect(await all(local.db, "SELECT * FROM corrections ORDER BY id")).toEqual(before.corrections);
    expect(await all(local.db, "SELECT * FROM import_products ORDER BY import_id, sku")).toEqual(before.imports);
    expect(await all(local.db, "SELECT * FROM shopify_variants ORDER BY variant_id")).toEqual(before.variants);
    expect(await all(local.db, "PRAGMA foreign_key_check")).toEqual([]);
    expect(await all(local.db, "SELECT name FROM sqlite_master WHERE name LIKE '%_old' OR name LIKE '__new_%'")).toEqual([]);
  });

  test("one RAM row per SKU, including SKUs only kept alive by a staff edit", async () => {
    expect(await all(local.db, "SELECT sku, first_seen_at FROM ram_products ORDER BY sku")).toEqual([
      { sku: "RAM-A", first_seen_at: 1000 },
      { sku: "RAM-B", first_seen_at: 1000 },
      { sku: "RAM-C", first_seen_at: 2000 },
      { sku: "RAM-GONE", first_seen_at: 500 },
      { sku: "RAM-NEW", first_seen_at: 3000 },
    ]);
  });

  test("one product row per Shopify product, from its most recently read live variant", async () => {
    expect(await all(local.db, "SELECT id, numeric_id, handle, title, status, mpn, availability, deleted, synced_at FROM shopify_products ORDER BY id")).toEqual([
      { id: P("1"), numeric_id: "1", handle: "h-1", title: "New title", status: "ACTIVE", mpn: "RAM-A", availability: null, deleted: 0, synced_at: 2000 },
      { id: P("2"), numeric_id: "2", handle: "h-2", title: "Two", status: "ACTIVE", mpn: null, availability: "special_order", deleted: 0, synced_at: 2000 },
      { id: P("3"), numeric_id: "3", handle: "h-3", title: "Three", status: "ARCHIVED", mpn: null, availability: null, deleted: 1, synced_at: 900 },
    ]);
  });

  test("history is filled from what was already kept", async () => {
    const h = await all(local.db, "SELECT at, kind, ram_sku, variant_id, import_id, actor, summary FROM product_history ORDER BY at, kind, ram_sku");
    expect(h).toEqual([
      { at: 500, kind: "correction_added", ram_sku: "RAM-GONE", variant_id: null, import_id: null, actor: "staff-1", summary: "Staff changed the mounting (drilling)" },
      { at: 600, kind: "correction_undone", ram_sku: "RAM-GONE", variant_id: null, import_id: null, actor: "staff-2", summary: "Staff edit undone or replaced" },
      { at: 1000, kind: "ram_added", ram_sku: "RAM-A", variant_id: null, import_id: "imp1", actor: "schedule", summary: "Added by a RAM update" },
      { at: 1000, kind: "ram_added", ram_sku: "RAM-B", variant_id: null, import_id: "imp1", actor: "schedule", summary: "Added by a RAM update" },
      { at: 2000, kind: "ram_added", ram_sku: "RAM-C", variant_id: null, import_id: "imp2", actor: "staff-7", summary: "Added by a RAM update" },
      { at: 2050, kind: "manual_link", ram_sku: "RAM-B", variant_id: V("21"), import_id: null, actor: "staff-3", summary: "Staff linked this product to RAM-B" },
      { at: 2060, kind: "manual_link_removed", ram_sku: "RAM-C", variant_id: V("11"), import_id: null, actor: "staff-3", summary: "Staff removed the manual link" },
      { at: 2070, kind: "hidden", ram_sku: "RAM-A", variant_id: null, import_id: null, actor: "staff-4", summary: "Staff hid this kit for Apple iPhone 15" },
      { at: 2080, kind: "unhidden", ram_sku: "RAM-A", variant_id: null, import_id: null, actor: "staff-4", summary: "Staff unhid this kit" },
      { at: 2090, kind: "pinned", ram_sku: "RAM-C", variant_id: null, import_id: null, actor: "staff-4", summary: "Staff pinned this kit" },
      { at: 2500, kind: "correction_added", ram_sku: "RAM-A", variant_id: null, import_id: null, actor: "staff-1", summary: "Staff changed the ball size" },
    ]);
    // RAM-NEW was only in a REJECTED file: it never went live, so no "added" event.
  });

  test("the app works on the copied data: links are worked out again, manual link still wins", async () => {
    await addStore(local.db); // the later migrations give every row to this one store
    for (const later of migrationFiles().filter((m) => m > M4)) await applyMigration(local.db, later);
    const s = await relinkAll(local.db, "1");
    expect(s).toMatchObject({ gpsRamProducts: 2, matched: 2, byMethod: { manual: 1, mpn: 1 } });
    expect(await all(local.db, "SELECT variant_id, ram_sku, method FROM product_links ORDER BY variant_id")).toEqual([
      { variant_id: V("11"), ram_sku: "RAM-A", method: "mpn" },
      { variant_id: V("21"), ram_sku: "RAM-B", method: "manual" },
    ]);
  });
});

describe("migration 0004 stops on bad old data instead of copying it without its link", () => {
  let local: LocalDb;
  beforeAll(async () => {
    local = await openLocalDb({ stopBefore: "0004" });
  }, 60_000);
  afterAll(async () => {
    await local?.close();
  });

  test("a match pointing at a GPS City variant that doesn't exist", async () => {
    await local.db.prepare("INSERT INTO product_links (variant_id, ram_sku, method) VALUES (?, NULL, NULL)").bind(V("404")).run();
    await expect(applyMigration(local.db, M4)).rejects.toThrow(/FOREIGN KEY constraint failed/);
  });
});
