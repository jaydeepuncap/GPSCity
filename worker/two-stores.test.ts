// Several stores of one organization, one app, one database: each store must
// see and change ONLY its own data (Nil, 30 Dec 2026). RAM's catalogue is
// common to all of them. Made-up stores and products; see test-support/two-stores.ts.
//
// A failure that starts with "MIXED:" means one store's data reached the other.
// See also two-stores-changes.test.ts (saving) and two-stores-jobs.test.ts (the
// nightly job, and which stores are let in).
//   TWO_STORES_SEPARATE=1: each store with its own
//   database, so every check in this file must hold (run it after changing them)

import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { ALPHA, BRAVO, difference, expectStatus, look, mixed, NEW_PRODUCT, ok, PAGES, Staff, steady, TwoStores, variantId, type Store } from "./test-support/two-stores";

const two = new TwoStores();
const alpha = new Staff(two, ALPHA);
const bravo = new Staff(two, BRAVO);
beforeAll(() => two.open(), 60_000);
afterAll(() => two.close());

const search = (s: Store, sku: string) => two.shopper(s, "/parts/search", { query: `q=${sku}` });

describe("the test set-up itself", () => {
  beforeEach(() => two.reset(), 30_000);
  test("both stores' staff and shoppers get in", async () => {
    for (const s of [ALPHA, BRAVO]) {
      expect(ok(await two.staff(s, "/api/shop")).json.shop.domain).toBe(s.domain);
      ok(await two.shopper(s, "/builder/paths"));
    }
  });
  test("a store that sells a kit alone can sell it: search and cart", async () => {
    expect(ok(await search(ALPHA, "KIT-2")).json.results[0].lines).toEqual([{ sku: "KIT-2", variantId: variantId(102), handle: "alpha-102" }]);
    two.forget();
    expect(ok(await search(BRAVO, "KIT-3")).json.results[0].lines).toEqual([{ sku: "KIT-3", variantId: variantId(202), handle: "bravo-202" }]);
    expect(ok(await two.shopper(BRAVO, "/cart/check", { body: { kind: "part", sku: "KIT-3" } })).json).toMatchObject({ ok: true, lines: [{ id: 202 }] });
  });
});

// Every page is compared, letter by letter, with what Bravo sees when it is the
// only store: a leaked number or missing kit counts, not only a leaked name.
describe("Bravo sees the same as if it were the only store, straight after Alpha asked the same", () => {
  let alone: Map<string, string>;
  const beside = new Map<string, string>();
  beforeAll(async () => {
    await two.situation("only Bravo", () => two.install(BRAVO));
    alone = await look(two, BRAVO);
    await two.reset();
    await alpha.everything();
    two.holdReads = true;
    ok(await alpha.ask("/api/matching/sync", { body: {} })); // Alpha is reading its products from Shopify
    for (const [name, get] of PAGES) {
      two.forget();
      await get(two, ALPHA); // fills the Worker's memory
      beside.set(name, steady(await get(two, BRAVO)));
    }
  }, 60_000);

  test("alone, Bravo's pages answer, and show Bravo's own products", () => {
    // Without a saved check or any mistake, every page answers 200.
    expect([...alone].filter(([, a]) => !a.startsWith("200 ")).map(([name, a]) => `${name}: ${a.slice(0, 80)}`)).toEqual([]);
    expect(alone.get("staff: /api/products")).toContain("BRAVO product 201");
    expect(alone.get("shopper: search KIT-1")).toContain(variantId(201));
    expect(alone.get("shopper: search KIT-2")).toContain('"sold":false');
    expect(alone.get("shopper: the first question")).toContain("phone-11");
    expect(alone.get("shopper: kits for Phone 11")).toContain('"KIT-3"');
    expect(alone.get("shopper: a kit sold as its parts")).toContain(variantId(208));
    expect(alone.get("shopper: a kit in parts to the cart")).toContain('"ok":true');
    expect([...alone.values()].join().toLowerCase()).not.toContain("alpha product");
  });

  for (const [name] of PAGES) {
    test(name, async () => {
      const is = beside.get(name)!;
      if (is.startsWith("5")) throw new Error(is.slice(0, 300));
      expect(difference(is, alone.get(name)!), mixed("not what Bravo sees alone")).toBeNull();
    });
  }
});

describe("staff IDs on RAM's updates, which are common to both stores", () => {
  const WORDS = "other-store"; // shown as "Staff of another store"
  test("the store whose staff did it sees who; the other one doesn't", async () => {
    await two.reset();
    const latest = "SELECT id FROM feed_imports ORDER BY started_at DESC LIMIT 1";
    const { id } = (await two.dbOf(ALPHA).prepare(latest).first<{ id: string }>())!;
    // As an update started by Alpha's staff leaves it.
    const byAlpha = (db: D1Database) => [
      db.prepare(`UPDATE feed_imports SET started_by = ? WHERE id = (${latest})`).bind(ALPHA.staff),
      db.prepare("INSERT INTO product_history (id, at, kind, ram_sku, actor, summary) VALUES ('ram-line', 1, 'ram_changed', 'KIT-1', ?, 'made up')").bind(ALPHA.staff),
    ];
    await two.dbOf(ALPHA).batch([...byAlpha(two.dbOf(ALPHA)), two.dbOf(ALPHA).prepare("INSERT INTO audit_log (id, shop_id, actor, action, at) VALUES ('a', ?, ?, 'import.start', 1)").bind(ALPHA.id, ALPHA.staff)]);
    if (two.separate) return;
    try {
      const pages = ["/api/imports", `/api/imports/${id}`, "/api/overview", "/api/products/history?ramSku=KIT-1", "/api/products/ram/KIT-1"];
      for (const p of pages) {
        expect(ok(await alpha.ask(p)).text, p).toContain(`"${ALPHA.staff}"`);
        const b = ok(await bravo.ask(p)).text;
        expect(b, mixed(`${p} shows the other store's staff ID`)).not.toContain(ALPHA.staff);
        expect(b, p).toContain(`"${WORDS}"`);
      }
    } finally {
      await two.db.prepare("UPDATE feed_imports SET started_by = 'schedule'").run();
    }
  });
});

describe("Bravo can't reach Alpha's data by its ID", () => {
  beforeEach(() => two.reset(), 30_000);

  test("a product", async () => {
    const path = `/api/products/gps/${encodeURIComponent(variantId(103))}`;
    ok(await alpha.ask(path));
    expectStatus(await bravo.ask(path), 404, 200, "the other store's product opens");
  });
  test("a product's history", async () => {
    expect(ok(await bravo.ask(`/api/products/history?variantId=${encodeURIComponent(variantId(103))}`)).json.lines, mixed("the other store's history opens")).toEqual([]);
  });
  test("a pin", async () => {
    const { id } = ok(await alpha.pin("KIT-1", "pin")).json;
    expectStatus(await bravo.ask(`/api/rules/pins/${id}`, { method: "DELETE" }), 404, 200, "the other store's pin was removed");
    expect(ok(await alpha.ask("/api/rules")).text).toContain(id);
  });
  test("a correction", async () => {
    const { correctionId } = ok(await alpha.correct("KIT-1", "ballSize", "C")).json;
    expectStatus(await bravo.ask(`/api/parts/KIT-1/corrections/${correctionId}`, { method: "DELETE" }), 404, 200, "the other store's correction was undone");
  });
  test("linking a product by hand", async () => {
    expectStatus(await bravo.link(103, "KIT-4"), 404, 200, "the other store's product was linked");
  });
  test("linking a product with Update", async () => {
    expectStatus(await bravo.update("KIT-4", { link: { variantId: variantId(103) } }), 400, 200, "the other store's product was linked");
  });
  test("unlinking a product", async () => {
    ok(await alpha.link(103, "KIT-4"));
    expectStatus(await bravo.ask(`/api/matching/manual-link/${encodeURIComponent(variantId(103))}`, { method: "DELETE" }), 404, 200, "the other store's link was removed");
  });
  test("discarding a question draft", async () => {
    ok(await alpha.draft());
    expectStatus(await bravo.ask("/api/question-flow/discard", { body: { expectedRevision: await alpha.revision() } }), 409, 200, "the other store's draft was discarded");
  });
  test("restoring a published version", async () => {
    ok(await alpha.draft());
    ok(await alpha.publish());
    expectStatus(await bravo.ask("/api/question-flow/restore", { body: { version: 2, expectedRevision: 0 } }), 404, 200, "the other store's version was copied");
  });
  test("a product read, which then still finishes", async () => {
    two.holdReads = true;
    const { syncId } = ok(await alpha.ask("/api/matching/sync", { body: {} })).json;
    const b = await bravo.ask(`/api/matching/sync/${syncId}`);
    two.finishReads();
    expect(ok(await alpha.ask(`/api/matching/sync/${syncId}`)).json.status, mixed("the other store's look-up broke the read")).toBe("completed");
    expectStatus(b, 404, 200, "the other store's read was found");
  });
});

describe("each store reads its own products from Shopify, with its own vendor names", () => {
  beforeEach(() => two.reset(), 30_000);

  test("Bravo can start a read while Alpha's is running", async () => {
    two.holdReads = true;
    ok(await alpha.ask("/api/matching/sync", { body: {} }));
    expectStatus(await bravo.ask("/api/matching/sync", { body: {} }), 200, 409, "blocked by the other store's read");
  });
  test("a read asks for the store's own vendors", async () => {
    ok(await alpha.settings({ ramVendors: ["Alpha Vendor"] }));
    ok(await bravo.ask("/api/matching/sync", { body: {} }));
    expect(two.readQueries[0].query.includes("RAM Mount"), mixed("the other store's vendors were asked for")).toBe(true);
  });
  test("a new product of the store's own vendor is saved", async () => {
    ok(await alpha.settings({ ramVendors: ["Alpha Vendor"] }));
    await two.webhook(BRAVO, "products/create", { id: NEW_PRODUCT.bravo.n, vendor: "RAM Mount" });
    expect(await two.rowsOf(BRAVO).then((rows) => rows.some((r) => r.includes(`BRAVO product ${NEW_PRODUCT.bravo.n}`))), mixed("ignored because of the other store's vendors")).toBe(true);
  });
});
