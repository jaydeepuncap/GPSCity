// Two made-up stores in one database (see two-stores.test.ts): the work that isn't one store's own. The nightly job, a new RAM file
// (RAM's data is common to all stores), and who gets in.

import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { runNightly } from "./nightly";
import { ALPHA, BRAVO, expectStatus, mixed, NEXT_RAM_FILE, ok, PAGES, Staff, STRANGER, TwoStores, variantId, type Store } from "./test-support/two-stores";

const two = new TwoStores();
const alpha = new Staff(two, ALPHA);
const bravo = new Staff(two, BRAVO);
beforeAll(() => two.open(), 60_000);
afterAll(() => two.close());
beforeEach(() => two.reset(), 30_000);

describe("the nightly job re-reads every installed store's products", () => {
  const night = () => runNightly(two.env(null));
  const asked = () => two.readQueries.map((q) => q.store).sort();
  test("both stores, each with its own vendors", async () => {
    ok(await alpha.settings({ ramVendors: ["Alpha Vendor"] }));
    await night();
    expect(asked(), mixed("a store was skipped")).toEqual(["alpha", "bravo"]);
    expect(two.readQueries.find((q) => q.store === "bravo")!.query.includes("RAM Mount"), mixed("the other store's vendors were asked for")).toBe(true);
  });
  test("one store whose access has run out doesn't stop the other, and only its own staff are told", async () => {
    await two.db.prepare("UPDATE shops SET token_expires_at = 0, refresh_token = NULL WHERE id = ?").bind(ALPHA.id).run();
    await night();
    expect(asked(), mixed("the other store was skipped")).toEqual(["bravo"]);
    const told = async (s: Staff) => ok(await s.ask("/api/overview")).json.nightly?.products.status;
    expect([await told(alpha), await told(bravo)], mixed("one result for both stores")).toEqual(["error", "started"]);
  });
  test("a store that uninstalled is left alone", async () => {
    await two.webhook(BRAVO, "app/uninstalled");
    await night();
    expect(asked()).not.toContain("bravo");
  });
});

describe("the door: installed stores only", () => {
  const shop = async (s: Store) => (await two.shopper(s, "/builder/paths")).status;
  test("storefront: an installed store works; one that never installed, or uninstalled, is refused", async () => {
    await two.webhook(BRAVO, "app/uninstalled");
    expect([await shop(ALPHA), await shop(BRAVO), await shop(STRANGER)], mixed("who gets in")).toEqual([200, 403, 403]);
  });
  test("staff of an installed store get in", async () => {
    expectStatus(await two.staff(ALPHA, "/api/shop"), 200, 403, "an installed store is refused");
  });
  // Shopify itself decides which stores can install the app (one organization's).
  test("staff of a third store that opens the app: installed as itself, with none of the others' products", async () => {
    const a = await two.staff(STRANGER, "/api/shop");
    expectStatus(a, 200, 403, "a new store is refused");
    expect(a.json.shop).toMatchObject({ id: STRANGER.id, domain: STRANGER.domain });
    const products = ok(await two.staff(STRANGER, "/api/products?search=product")).text;
    expect(/alpha|bravo/i.test(products), mixed("sees other stores' products")).toBe(false);
    expect(await shop(STRANGER)).toBe(200);
  });
  test("a new store's first day: every page answers before any product is read, and Overview says what to do", async () => {
    ok(await two.staff(STRANGER, "/api/shop"));
    for (const [name, get] of PAGES.filter(([n]) => n.startsWith("staff: "))) {
      const a = await get(two, STRANGER);
      expect([name, a.status < 500]).toEqual([name, true]);
      // Not the repeated search word, nor the internal field names (gpsCity, soldByGpsCity).
      const words = a.text.replace('"search":"alpha"', "").match(/.{0,40}(alpha|bravo|GPS City).{0,40}/i)?.[0] ?? null;
      expect([name, words], mixed("another store's words")).toEqual([name, null]);
    }
    const o = ok(await two.staff(STRANGER, "/api/overview")).json;
    expect(o.setup).toEqual({ vendors: ["RAM Mount"], read: false, products: 0, matched: 0 });
    // Shoppers get a plain answer, never an error.
    for (const [name, get] of PAGES.filter(([n]) => n.startsWith("shopper: "))) expect([name, (await get(two, STRANGER)).status < 500]).toEqual([name, true]);
  });
  test("Shopify's messages: an installed store's are used, an unknown store's change nothing", async () => {
    const before = [await two.rowsOf(ALPHA), await two.rowsOf(BRAVO)];
    await two.webhook(STRANGER, "shop/redact", { shop_domain: STRANGER.domain });
    expect([await two.rowsOf(ALPHA), await two.rowsOf(BRAVO)]).toEqual(before);
    await two.webhook(ALPHA, "app/uninstalled", {});
    expect(await two.db.prepare("SELECT is_active FROM shops WHERE id = ?").bind(ALPHA.id).first(), mixed("an installed store's message was ignored")).toEqual({ is_active: 0 });
  });
});

// Last: it changes RAM's data, which the tests above share.
describe("a new RAM file, and going back to the old one, reach every store", () => {
  /** RAM part → the store's own products linked to it. */
  const links = async (s: Staff) => {
    const list = ok(await s.ask("/api/matching/products")).json.products as Array<{ variantId: string; ramSku: string | null }>;
    return (n: number) => list.find((p) => p.variantId === variantId(n))?.ramSku ?? null;
  };
  test("both stores' links follow, and a link made by hand stays", async () => {
    const live = (await two.db.prepare("SELECT id FROM feed_imports WHERE status = 'live'").first<{ id: string }>())!;
    ok(await alpha.link(102, "KIT-4"));
    await two.local.feeds.put("feeds/shopify/next.json", NEXT_RAM_FILE);
    const run = ok(await alpha.ask("/api/imports/run", { body: { feedType: "shopify", fileKey: "feeds/shopify/next.json" } })).json;
    expect(run, run.blocking?.join()).toMatchObject({ status: "live", added: 1, removed: 1 });
    let [a, b] = [await links(alpha), await links(bravo)];
    expect([a(101), a(102), a(103)]).toEqual([null, "KIT-4", "LATE-KIT"]);
    expect([b(201), b(202), b(203)]).toEqual([null, "KIT-3", "LATE-KIT"]);

    ok(await alpha.ask(`/api/imports/${live.id}/rollback`, { body: {} }));
    [a, b] = [await links(alpha), await links(bravo)];
    expect([a(101), a(102), a(103)]).toEqual(["KIT-1", "KIT-4", null]);
    expect([b(201), b(202), b(203)]).toEqual(["KIT-1", "KIT-3", null]);
  });

  test("erasing the store whose staff started the update: its staff IDs are gone from RAM's shared records too, the other store's rows stay", async () => {
    const imp = (await two.db.prepare("SELECT id, status FROM feed_imports ORDER BY started_at DESC, rowid DESC").all<{ id: string }>()).results;
    ok(await alpha.settings({ importLimits: { keepImports: 9 } }));
    ok(await alpha.ask("/api/imports/run", { body: { feedType: "shopify", fileKey: "feeds/shopify/next.json" } }));
    ok(await alpha.ask(`/api/imports/${imp.at(-1)!.id}/rollback`, { body: {} }));
    const tables = (await two.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_cf%' ESCAPE '\\' AND name NOT LIKE 'sqlite%'").all<{ name: string }>()).results.map((t) => t.name);
    const naming = async (s: Store) => {
      const found: string[] = [];
      for (const t of tables) if ((await two.db.prepare(`SELECT * FROM "${t}"`).all<Record<string, unknown>>()).results.some((r) => Object.values(r).includes(s.staff))) found.push(t);
      return found;
    };
    for (const t of ["feed_imports", "product_history", "settings", "audit_log"]) expect(await naming(ALPHA)).toContain(t);
    const rows = await two.rowsWithId(BRAVO);
    expect(rows.join("\n")).not.toContain(ALPHA.staff);
    await two.webhook(ALPHA, "app/uninstalled");
    await two.webhook(ALPHA, "shop/redact", { shop_domain: ALPHA.domain });
    expect(await naming(ALPHA)).toEqual([]);
    expect(await two.rowsWithId(BRAVO)).toEqual(rows);
  });
});
