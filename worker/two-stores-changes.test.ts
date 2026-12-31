// Two made-up stores in one database (see two-stores.test.ts): nothing one store does may change the other's rows or pages.

import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { ALPHA, BRAVO, difference, look, mixed, NEW_PRODUCT, ok, Staff, TwoStores, variantId } from "./test-support/two-stores";

const two = new TwoStores();
const alpha = new Staff(two, ALPHA);
const bravo = new Staff(two, BRAVO);
beforeAll(() => two.open(), 60_000);
afterAll(() => two.close());

describe("nothing Bravo does changes what Alpha sees", () => {
  const worked = () =>
    two.situation("Alpha has worked", async () => {
      await two.install(ALPHA, BRAVO);
      await alpha.everything();
    });
  const readAll = async () => {
    const { syncId } = ok(await bravo.ask("/api/matching/sync", { body: {} })).json;
    expect(ok(await bravo.ask(`/api/matching/sync/${syncId}`)).json).toMatchObject({ status: "completed", variantsSaved: BRAVO.products.length });
  };
  let before: Map<string, string>;
  beforeAll(async () => {
    await worked();
    before = await look(two, ALPHA);
  }, 60_000);
  beforeEach(worked, 30_000);

  const acts: Array<{ name: string; act: () => Promise<unknown> }> = [
    { name: "saves its settings", act: async () => ok(await bravo.settings({ builder: { specialOrder: "show", hideLegacy: false }, ramVendors: ["RAM Mount"] })) },
    { name: "saves its rules and ranking", act: async () => ok(await bravo.rules({ ranking: ["in_stock", "pinned"] })) },
    { name: "hides a kit", act: async () => ok(await bravo.pin("KIT-1", "hide")) },
    { name: "corrects a part", act: async () => ok(await bravo.correct("KIT-1", "ballSize", "D")) },
    { name: "updates a product: a correction, and shown again", act: async () => ok(await bravo.update("KIT-3", { fields: { ballSize: "D" }, showInBuilder: true })) },
    { name: "updates a product: another linked product", act: async () => ok(await bravo.update("KIT-1", { link: { variantId: variantId(203) } })) },
    { name: "updates a product: the link removed", act: async () => ok(await bravo.update("KIT-1", { link: { remove: true } })) },
    { name: "links a product by hand", act: async () => ok(await bravo.link(203, "KIT-1")) },
    { name: "saves a question draft", act: async () => ok(await bravo.draft()) },
    { name: "saves and discards a question draft", act: async () => (ok(await bravo.draft()), ok(await bravo.ask("/api/question-flow/discard", { body: { expectedRevision: await bravo.revision() } }))) },
    { name: "publishes its questions", act: async () => (ok(await bravo.draft()), ok(await bravo.publish())) },
    { name: "restores its first questions", act: async () => ok(await bravo.ask("/api/question-flow/restore", { body: { version: 1, expectedRevision: await bravo.revision() } })) },
    { name: "runs the dead-end check", act: async () => ok(await bravo.ask("/api/question-flow/check", { body: {} })) },
    { name: "reads all its products from Shopify", act: readAll },
    { name: "gets a new product", act: () => two.webhook(BRAVO, "products/create", { id: NEW_PRODUCT.bravo.n, vendor: "RAM Mount" }) },
    { name: "deletes one of its products", act: () => two.webhook(BRAVO, "products/delete", { id: 201 }) },
    { name: "uninstalls the app", act: () => two.webhook(BRAVO, "app/uninstalled") },
  ];
  for (const { name, act } of acts) {
    // Everything saved for Alpha, row by row (its products are read from Shopify
    // at the start, so there is a row of every kind).
    test(`Bravo ${name}: every row of Alpha stays as it was`, async () => {
      ok(await alpha.ask("/api/matching/sync", { body: {} }));
      const rows = await two.rowsWithId(ALPHA);
      expect(new Set(rows.map((r) => r.split(":")[0])).size).toBeGreaterThanOrEqual(14);
      await act();
      const after = await two.rowsWithId(ALPHA);
      expect(difference(after.join("\n"), rows.join("\n")), mixed("rows of Alpha were changed")).toBeNull();
    }, 30_000);
    const pages = async () => {
      await act();
      two.forget(); // as another Cloudflare machine would answer
      const after = await look(two, ALPHA);
      const changed = [...before].map(([page, a]) => [page, difference(after.get(page)!, a)]).filter(([, d]) => d);
      expect(changed.slice(0, 3), mixed(`${changed.length} of Alpha's pages changed`)).toEqual([]);
    };
    test(`Bravo ${name}: Alpha's pages`, pages, 30_000);
  }

  // Compared row by row: this can't be undone.
  test("Bravo uninstalls and Shopify asks to erase its data: every row of Alpha stays as it was", async () => {
    ok(await alpha.ask("/api/matching/sync", { body: {} }));
    const rows = await two.rowsOf(ALPHA);
    for (const table of ["shops", "settings", "audit_log", "shopify_products", "shopify_variants", "manual_links", "product_syncs", "pins_hides", "product_history", "corrections", "question_flow_versions", "question_flow_draft"]) {
      if (!rows.some((r) => r.startsWith(`${table}: `))) throw new Error(`the test needs a row of Alpha in ${table}`);
    }
    await two.webhook(BRAVO, "app/uninstalled");
    await two.webhook(BRAVO, "shop/redact", { shop_domain: BRAVO.domain });
    const after = new Set(await two.rowsOf(ALPHA));
    expect(rows.filter((r) => !after.has(r)).map((r) => r.slice(0, 120)), mixed("rows of Alpha were deleted or changed")).toEqual([]);
  });
  test("...and Bravo's own store, products, links, pins and history are gone", async () => {
    ok(await bravo.pin("KIT-1", "hide"));
    ok(await bravo.link(203, "KIT-1"));
    await two.webhook(BRAVO, "app/uninstalled");
    await two.webhook(BRAVO, "shop/redact", { shop_domain: BRAVO.domain });
    const left = (await two.rowsOf(BRAVO)).filter((r) => /^(shops|shopify_products|shopify_variants|manual_links|product_links|product_syncs|pins_hides|product_history): /.test(r));
    expect(left).toEqual([]);
  });
});

test("every row staff, shoppers and Shopify's messages leave behind says whose it is", async () => {
  await two.reset();
  for (const s of [alpha, bravo]) {
    await s.everything();
    const { syncId } = ok(await s.ask("/api/matching/sync", { body: {} })).json;
    ok(await s.ask(`/api/matching/sync/${syncId}`));
  }
  const without = (table: string, but = "0") => two.db.prepare(`SELECT * FROM ${table} WHERE coalesce(shop_id, '') = '' AND NOT (${but})`).all().then((r) => r.results.map((x) => `${table}: ${JSON.stringify(x).slice(0, 120)}`));
  const loose = (
    await Promise.all([
      ...["shopify_products", "shopify_variants", "product_links", "manual_links", "product_syncs", "pins_hides", "corrections", "question_flow_versions", "question_flow_draft", "question_flow_checks", "webhook_events"].map((t) => without(t)),
      without("settings", "key LIKE 'live_import:%' OR key LIKE 'token_lock:%' OR key = 'import_limits'"),
      without("audit_log", "action LIKE 'import.%' AND actor = 'schedule'"),
      without("product_history", "kind LIKE 'ram_%'"),
    ])
  ).flat();
  expect(loose).toEqual([]);
  if (two.separate) return;
  // And both stores have their own of everything.
  for (const t of ["settings", "question_flow_draft", "question_flow_checks", "question_flow_versions", "corrections", "pins_hides", "manual_links", "product_history", "audit_log"]) {
    expect([t, (await two.db.prepare(`SELECT count(DISTINCT shop_id) AS n FROM ${t} WHERE shop_id <> ''`).first<{ n: number }>())!.n]).toEqual([t, 2]);
  }
}, 60_000);
