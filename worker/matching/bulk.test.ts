import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { openLocalDb, type LocalDb } from "../test-support/local-db";
import { checkProductExport, productsBulkQuery, startProductExport, vendorSearch, type AdminGql } from "./bulk";

// Shopify is SIMULATED with made-up answers (no store, no internet). Results
// are saved to a real local D1.

let local: LocalDb;
beforeAll(async () => {
  local = await openLocalDb();
}, 60_000);
afterAll(async () => {
  await local?.close();
});

const P = (n: number) => `gid://shopify/Product/${n}`;
const V = (n: number) => `gid://shopify/ProductVariant/${n}`;

function jsonl(products: Array<{ n: number; mpn?: string; barcode?: string; availability?: string; price?: string }>): string {
  return products
    .flatMap((p) => [
      JSON.stringify({
        id: P(p.n),
        handle: `ram-mount-${p.n}`,
        title: `RAM Mount ${p.n}`,
        vendor: "RAM Mount",
        status: "ACTIVE",
        updatedAt: "2026-12-16T00:00:00Z",
        mpn: p.mpn ? { value: p.mpn } : null,
        availability: p.availability ? { value: p.availability } : null,
      }),
      JSON.stringify({
        id: V(p.n),
        sku: `RAMSKU${p.n}`,
        barcode: p.barcode ?? null,
        availableForSale: true,
        updatedAt: "2026-12-16T00:00:00Z",
        priceUs: p.price ? { price: { amount: p.price } } : undefined,
        priceCa: p.price ? { price: { amount: "99.00" } } : undefined,
        __parentId: P(p.n),
      }),
    ])
    .join("\n");
}

/** A simulated Shopify: records calls, answers from a script. */
function fakeShopify(script: { runErrors?: string[]; runErrorsOnlyWithPrices?: boolean; status: string[]; url?: string | null; errorCode?: string }) {
  const calls: Array<{ query: string; variables?: Record<string, unknown> }> = [];
  let statusCall = 0;
  const gql: AdminGql = async <T>(query: string, variables?: Record<string, unknown>) => {
    calls.push({ query, variables });
    if (query.includes("bulkOperationRunQuery")) {
      const withPrices = String(variables?.query).includes("contextualPricing");
      const errors = script.runErrors && (!script.runErrorsOnlyWithPrices || withPrices) ? script.runErrors : [];
      return {
        bulkOperationRunQuery: {
          bulkOperation: errors.length ? null : { id: "gid://shopify/BulkOperation/1", status: "CREATED" },
          userErrors: errors.map((message) => ({ field: null, message, code: "INVALID" })),
        },
      } as T;
    }
    const status = script.status[Math.min(statusCall++, script.status.length - 1)];
    return {
      bulkOperation: {
        id: "gid://shopify/BulkOperation/1",
        status,
        errorCode: script.errorCode ?? null,
        objectCount: "6",
        url: status === "COMPLETED" ? (script.url === undefined ? "https://storage.example/result.jsonl" : script.url) : null,
        partialDataUrl: null,
      },
    } as T;
  };
  return { gql, calls };
}

const fetchReturning = (body: string, status = 200) => (async () => new Response(body, { status })) as unknown as typeof fetch;
const rows = async () =>
  (await local.db.prepare("SELECT v.variant_id, v.product_id, p.handle, p.mpn, v.barcode, p.availability, v.available_for_sale, v.price_us, v.price_ca, v.deleted FROM shopify_variants v JOIN shopify_products p ON p.id = v.product_id ORDER BY v.variant_id").all()).results;

describe("query building", () => {
  test("vendor search is quoted and strips quote characters", () => {
    expect(vendorSearch(["RAM Mount"])).toBe("vendor:'RAM Mount'");
    expect(vendorSearch(["RAM Mount", "R'AM\"x"])).toBe("vendor:'RAM Mount' OR vendor:'RAMx'");
  });
  test("query asks for the MPN and availability fields, variants, and (optionally) market prices", () => {
    const q = productsBulkQuery(["RAM Mount"], true);
    expect(q).toContain('metafield(namespace: "mm-google-shopping", key: "mpn")');
    expect(q).toContain('metafield(namespace: "custom", key: "availability_type")');
    expect(q).toContain("contextualPricing(context: { country: CA })");
    expect(productsBulkQuery(["RAM Mount"], false)).not.toContain("contextualPricing");
    // Bulk rules: no more than 2 connection levels (products > variants).
    expect(q.match(/edges/g)).toHaveLength(2);
  });
});

describe("bulk export (simulated Shopify, local D1)", () => {
  test("starts the export and records it", async () => {
    const shop = fakeShopify({ status: ["RUNNING"] });
    const r = await startProductExport(local.db, shop.gql, { startedBy: "staff-1" });
    expect(r).toMatchObject({ bulkOperationId: "gid://shopify/BulkOperation/1", pricesIncluded: true });
    const sync = await local.db.prepare("SELECT kind, status, started_by FROM product_syncs WHERE id = ?").bind(r.syncId).first();
    expect(sync).toEqual({ kind: "bulk", status: "running", started_by: "staff-1" });
    // Still running: nothing saved yet.
    expect(await checkProductExport(local.db, shop.gql, r.syncId, fetchReturning(""))).toEqual({ status: "running" });
    expect(await rows()).toEqual([]);
  });

  test("a finished export is read and every variant saved, joined to its product", async () => {
    const shop = fakeShopify({ status: ["COMPLETED"] });
    const { syncId } = await startProductExport(local.db, shop.gql, { startedBy: "staff-1" });
    const file = jsonl([
      { n: 1, mpn: "RAM-B-101-G1U", barcode: "111", price: "24.99" },
      { n: 2, mpn: "RAM-B-138-UN5", barcode: "222", availability: "special_order" },
      { n: 3, barcode: "333", availability: "discontinued" },
    ]);
    const r = await checkProductExport(local.db, shop.gql, syncId, fetchReturning(file));
    expect(r).toMatchObject({ status: "completed", variantsSaved: 3, markedDeleted: 0 });
    expect(await rows()).toEqual([
      { variant_id: V(1), product_id: P(1), handle: "ram-mount-1", mpn: "RAM-B-101-G1U", barcode: "111", availability: null, available_for_sale: 1, price_us: "24.99", price_ca: "99.00", deleted: 0 },
      { variant_id: V(2), product_id: P(2), handle: "ram-mount-2", mpn: "RAM-B-138-UN5", barcode: "222", availability: "special_order", available_for_sale: 1, price_us: null, price_ca: null, deleted: 0 },
      { variant_id: V(3), product_id: P(3), handle: "ram-mount-3", mpn: null, barcode: "333", availability: "discontinued", available_for_sale: 1, price_us: null, price_ca: null, deleted: 0 },
    ]);
    // Checking again doesn't read the file twice.
    expect(await checkProductExport(local.db, shop.gql, syncId, fetchReturning("broken"))).toMatchObject({ status: "completed", variantsSaved: 3 });
  });

  test("a product missing from the next COMPLETE export is marked deleted (not removed)", async () => {
    const shop = fakeShopify({ status: ["COMPLETED"] });
    const { syncId } = await startProductExport(local.db, shop.gql, { startedBy: "schedule" });
    const r = await checkProductExport(local.db, shop.gql, syncId, fetchReturning(jsonl([{ n: 1, mpn: "RAM-B-101-G1U" }, { n: 2 }])));
    expect(r).toMatchObject({ status: "completed", variantsSaved: 2, markedDeleted: 1 });
    expect((await rows()).map((x) => [x.variant_id, x.deleted])).toEqual([
      [V(1), 0],
      [V(2), 0],
      [V(3), 1],
    ]);
  });

  test("a FAILED export changes nothing", async () => {
    const before = await rows();
    const shop = fakeShopify({ status: ["FAILED"], errorCode: "INTERNAL_SERVER_ERROR" });
    const { syncId } = await startProductExport(local.db, shop.gql, { startedBy: "schedule" });
    const r = await checkProductExport(local.db, shop.gql, syncId, fetchReturning(""));
    expect(r.status).toBe("failed");
    expect(r.message).toMatch(/FAILED \(INTERNAL_SERVER_ERROR\)\. Nothing was changed\./);
    expect(await rows()).toEqual(before);
  });

  test("a suspiciously small export does not mark everything deleted", async () => {
    const shop = fakeShopify({ status: ["COMPLETED"] });
    const { syncId } = await startProductExport(local.db, shop.gql, { startedBy: "schedule" });
    const r = await checkProductExport(local.db, shop.gql, syncId, fetchReturning(jsonl([])));
    // Empty file: completed, but the safety rule keeps the 2 live products.
    expect(r.markedDeleted).toBe(0);
    expect((await rows()).filter((x) => x.deleted === 0)).toHaveLength(2);
  });

  test("a completed export with no result file marks nothing deleted", async () => {
    const shop = fakeShopify({ status: ["COMPLETED"], url: null });
    const { syncId } = await startProductExport(local.db, shop.gql, { startedBy: "schedule" });
    expect(await checkProductExport(local.db, shop.gql, syncId)).toMatchObject({ status: "completed", variantsSaved: 0, markedDeleted: 0 });
  });

  test("if Shopify refuses market prices in a bulk export, it retries without them and says so", async () => {
    const shop = fakeShopify({ status: ["RUNNING"], runErrors: ["Field contextualPricing is not supported"], runErrorsOnlyWithPrices: true });
    const r = await startProductExport(local.db, shop.gql, { startedBy: "staff-1" });
    expect(r.pricesIncluded).toBe(false);
    expect(shop.calls.filter((c) => c.query.includes("bulkOperationRunQuery"))).toHaveLength(2);
    const sync = await local.db.prepare("SELECT error FROM product_syncs WHERE id = ?").bind(r.syncId).first<{ error: string }>();
    expect(sync?.error).toMatch(/Market prices left out/);
  });

  test("Shopify's refusal (e.g. bulk operations not switched on) comes back in plain English", async () => {
    const shop = fakeShopify({ status: ["RUNNING"], runErrors: ["Bulk operations are not enabled for this app"] });
    await expect(startProductExport(local.db, shop.gql, { startedBy: "staff-1" })).rejects.toThrow(
      "Shopify refused the product export: Bulk operations are not enabled for this app",
    );
  });

  test("a result file that can't be downloaded fails the sync without changes", async () => {
    const before = await rows();
    const shop = fakeShopify({ status: ["COMPLETED"] });
    const { syncId } = await startProductExport(local.db, shop.gql, { startedBy: "schedule" });
    const r = await checkProductExport(local.db, shop.gql, syncId, fetchReturning("gone", 403));
    expect(r).toMatchObject({ status: "failed", message: "Could not download the export result (HTTP 403)." });
    expect(await rows()).toEqual(before);
  });
});
