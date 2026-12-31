import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { openLocalDb, type LocalDb } from "../test-support/local-db";
import { getDb } from "../lib/db";
import { handleWebhook } from "../lib/webhook-handlers";
import type { ShopRow } from "../lib/schema";
import { runImport } from "../import/run";
import { upsertVariantRows, type AdminGql } from "./bulk";
import { handleBulkFinishWebhook, handleProductWebhook, productGid } from "./product-webhooks";

// Simulated Shopify + local D1, MADE-UP products. (Webhook signature checking
// happens before these handlers, in worker/routes/webhooks.ts, unchanged.)

let local: LocalDb;
beforeAll(async () => {
  local = await openLocalDb();
  // A live RAM import so links can form.
  const feed = JSON.stringify({
    metadata: { generated_at: "2026-12-16T02:00:00-08:00", total_products: 2 },
    products: [
      { handle: "RAM-A-1U", title: "A", tags: [], variants: [{ sku: "RAM-A-1U", barcode: "111", price: "1", metafields: [] }] },
      { handle: "RAM-B-1U", title: "B", tags: [], variants: [{ sku: "RAM-B-1U", barcode: "222", price: "1", metafields: [] }] },
    ],
  });
  await runImport(local.db, new Response(feed).body as ReadableStream<Uint8Array>, { feedType: "shopify", source: "file", startedBy: "test" });
  await upsertVariantRows(
    local.db,
    [["gid://shopify/ProductVariant/10", "gid://shopify/Product/1", "ram-a", "RAM A", "RAM Mount", "ACTIVE", "RAMA1", "111", "RAM-A-1U", null, 1, null, null, null]],
    Date.now() - 1000,
    { shopId: "1", actor: "system" },
  );
}, 60_000);
afterAll(async () => {
  await local?.close();
});

/** Simulated Shopify returning one product (or null), counting calls. */
function shopifyWith(product: Record<string, unknown> | null) {
  let calls = 0;
  const gql: AdminGql = async <T>() => {
    calls++;
    return { product } as T;
  };
  return { gql, calls: () => calls };
}
const productA = (over: { mpn?: string; barcode?: string; available?: boolean; variants?: number[] } = {}) => ({
  id: "gid://shopify/Product/1",
  handle: "ram-a",
  title: "RAM A",
  vendor: "RAM Mount",
  status: "ACTIVE",
  mpn: { value: over.mpn ?? "RAM-A-1U" },
  availability: null,
  variants: {
    nodes: (over.variants ?? [10]).map((n) => ({
      id: `gid://shopify/ProductVariant/${n}`,
      sku: "RAMA1",
      barcode: over.barcode ?? "111",
      availableForSale: over.available ?? true,
      updatedAt: "2026-12-16T10:00:00Z",
      priceUs: { price: { amount: "19.99" } },
      priceCa: { price: { amount: "26.99" } },
    })),
  },
});
const variant = (n: number) =>
  local.db.prepare("SELECT p.mpn, v.available_for_sale, v.price_us, v.deleted FROM shopify_variants v JOIN shopify_products p ON p.id = v.product_id WHERE v.variant_id = ?").bind(`gid://shopify/ProductVariant/${n}`).first();

describe("product webhooks", () => {
  test("product ids from the message are turned into Shopify IDs; junk is refused", () => {
    expect(productGid(1)).toBe("gid://shopify/Product/1");
    expect(productGid("42")).toBe("gid://shopify/Product/42");
    expect(productGid("gid://shopify/Product/7")).toBe("gid://shopify/Product/7");
    expect(productGid("1; DROP TABLE")).toBeNull();
    expect(productGid(undefined)).toBeNull();
  });

  test("a stock-only update re-reads and saves the product but does NOT relink", async () => {
    const shop = shopifyWith(productA({ available: false }));
    const r = await handleProductWebhook(local.db, shop.gql, "1", "PRODUCTS_UPDATE", { id: 1, vendor: "RAM Mount" });
    expect(r).toEqual({ action: "saved", productId: "gid://shopify/Product/1", relinkNeeded: false });
    expect(shop.calls()).toBe(1);
    expect(await variant(10)).toEqual({ mpn: "RAM-A-1U", available_for_sale: 0, price_us: "19.99", deleted: 0 });
  });

  test("a changed MPN DOES ask for a relink", async () => {
    const r = await handleProductWebhook(local.db, shopifyWith(productA({ mpn: "RAM-B-1U" })).gql, "1", "PRODUCTS_UPDATE", { id: 1, vendor: "RAM Mount" });
    expect(r).toMatchObject({ action: "saved", relinkNeeded: true });
    expect(await variant(10)).toMatchObject({ mpn: "RAM-B-1U" });
  });

  test("the product's main image link is saved; an image-only change doesn't relink or add a History line", async () => {
    const image = (url: string | null) => ({ ...productA({ mpn: "RAM-B-1U" }), image: url === null ? null : { preview: { image: { url } } } });
    const imageOf = () => local.db.prepare("SELECT image_url FROM shopify_products WHERE id = 'gid://shopify/Product/1'").first<{ image_url: string | null }>();
    const historyLines = async () => (await local.db.prepare("SELECT COUNT(*) AS n FROM product_history WHERE variant_id = 'gid://shopify/ProductVariant/10'").first<{ n: number }>())!.n;
    const shop = { calls: [] as string[] };
    const gql: AdminGql = async <T>(query: string) => {
      shop.calls.push(query);
      return { product: image("https://cdn.example.test/made-up.jpg?width=160") } as T;
    };
    const lines = await historyLines();
    expect(await handleProductWebhook(local.db, gql, "1", "PRODUCTS_UPDATE", { id: 1, vendor: "RAM Mount" })).toMatchObject({ action: "saved", relinkNeeded: false });
    expect(shop.calls[0]).toContain("featuredMedia { preview { image { url(transform: { maxWidth: 160, maxHeight: 160 }) } } }");
    expect(await imageOf()).toEqual({ image_url: "https://cdn.example.test/made-up.jpg?width=160" });
    expect(await historyLines()).toBe(lines);
    // Image removed in Shopify → back to no image; a non-https link is never saved.
    await handleProductWebhook(local.db, shopifyWith(image(null)).gql, "1", "PRODUCTS_UPDATE", { id: 1, vendor: "RAM Mount" });
    expect(await imageOf()).toEqual({ image_url: null });
    await handleProductWebhook(local.db, shopifyWith(image("javascript:alert(1)")).gql, "1", "PRODUCTS_UPDATE", { id: 1, vendor: "RAM Mount" });
    expect(await imageOf()).toEqual({ image_url: null });
  });

  test("each variant's own first picture is saved too (none → empty)", async () => {
    const withVariantPicture = (url: string | null) => {
      const prod = productA({ mpn: "RAM-B-1U" });
      prod.variants.nodes = prod.variants.nodes.map((v) => ({ ...v, media: { nodes: url ? [{ preview: { image: { url } } }, { preview: { image: { url: "https://cdn.example.test/second.jpg" } } }] : [] } }));
      return prod;
    };
    const variantImage = () => local.db.prepare("SELECT image_url FROM shopify_variants WHERE variant_id = 'gid://shopify/ProductVariant/10'").first<{ image_url: string | null }>();
    const calls: string[] = [];
    const gql: AdminGql = async <T>(query: string) => {
      calls.push(query);
      return { product: withVariantPicture("https://cdn.example.test/variant-10.jpg") } as T;
    };
    expect(await handleProductWebhook(local.db, gql, "1", "PRODUCTS_UPDATE", { id: 1, vendor: "RAM Mount" })).toMatchObject({ action: "saved", relinkNeeded: false });
    expect(calls[0]).toContain("media(first: 1) { nodes { preview { image { url(transform: { maxWidth: 160, maxHeight: 160 }) } } } }");
    expect(await variantImage()).toEqual({ image_url: "https://cdn.example.test/variant-10.jpg" });
    await handleProductWebhook(local.db, shopifyWith(withVariantPicture(null)).gql, "1", "PRODUCTS_UPDATE", { id: 1, vendor: "RAM Mount" });
    expect(await variantImage()).toEqual({ image_url: null });
  });

  test("an update to an unknown non-RAM product is ignored without calling Shopify", async () => {
    const shop = shopifyWith(null);
    const r = await handleProductWebhook(local.db, shop.gql, "1", "PRODUCTS_UPDATE", { id: 999, vendor: "Garmin" });
    expect(r).toEqual({ action: "ignored", reason: "not a RAM product" });
    expect(shop.calls()).toBe(0);
  });

  test("a new RAM product is saved; a variant removed in Shopify is marked deleted", async () => {
    await handleProductWebhook(local.db, shopifyWith(productA({ variants: [10, 11] })).gql, "1", "PRODUCTS_CREATE", { id: 1, vendor: "RAM Mount" });
    expect(await variant(11)).toMatchObject({ deleted: 0 });
    const r = await handleProductWebhook(local.db, shopifyWith(productA({ variants: [10] })).gql, "1", "PRODUCTS_UPDATE", { id: 1, vendor: "RAM Mount" });
    expect(r).toMatchObject({ relinkNeeded: true });
    expect(await variant(11)).toMatchObject({ deleted: 1 });
  });

  test("products/delete marks the product's variants deleted (not removed)", async () => {
    const r = await handleProductWebhook(local.db, shopifyWith(null).gql, "1", "PRODUCTS_DELETE", { id: 1 });
    expect(r).toEqual({ action: "deleted", productId: "gid://shopify/Product/1", relinkNeeded: true });
    expect(await variant(10)).toMatchObject({ deleted: 1 });
  });

  test("bulk_operations/finish for a sync we don't know is ignored", async () => {
    expect(await handleBulkFinishWebhook(local.db, shopifyWith(null).gql, "1", { admin_graphql_api_id: "gid://shopify/BulkOperation/404" })).toBe(
      "ignored: not one of our product syncs",
    );
    expect(await handleBulkFinishWebhook(local.db, shopifyWith(null).gql, "1", {})).toBe("ignored: no bulk operation id");
  });

  test("shop/redact erases your store's product data and links, but keeps RAM's feed data", async () => {
    await local.db
      .prepare("INSERT INTO shops (id, domain, access_token) VALUES ('1', 'gpscity-dev.myshopify.com', 'REVOKED')")
      .run();
    await local.db.prepare("INSERT INTO manual_links (shop_id, variant_id, ram_sku, created_by) VALUES ('1', 'gid://shopify/ProductVariant/10', 'RAM-A-1U', 'staff-1')").run();
    const shop = (await getDb({ DB: local.db }).query.shops.findFirst()) as ShopRow;
    await handleWebhook(getDb({ DB: local.db }), "SHOP_REDACT", shop);
    const count = async (t: string) => (await local.db.prepare(`SELECT count(*) n FROM ${t}`).first<{ n: number }>())!.n;
    expect(await count("shops")).toBe(0);
    expect(await count("shopify_products")).toBe(0);
    expect(await count("product_links")).toBe(0);
    expect(await count("manual_links")).toBe(0);
    expect(await count("product_syncs")).toBe(0);
    expect(await count("ram_product_versions")).toBe(2); // RAM's data isn't the shop's
  });
});
