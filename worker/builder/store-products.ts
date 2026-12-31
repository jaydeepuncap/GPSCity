// What the storefront needs to show a RAM SKU as the store's own product: name,
// product address (handle), picture, and the variant when it can be bought on
// its own. Prices and stock are not here: they come from Shopify, for the
// shopper's own country and account.

import { notActiveStatus } from "./engine-data";

export interface StoreProduct {
  /**
   * Null when the product comes in several variants (such as lengths): its name
   * then doesn't say which one this is, and we don't keep the variants' names.
   */
  title: string | null;
  handle: string;
  /** A small copy (max 160×160) on Shopify's own servers */
  image: string | null;
  /** Null when it can't be bought on its own (discontinued) */
  variantId: string | null;
  labels: string[];
}

/** D1 allows 100 values per query. */
const MAX_SKUS = 90; // and the store

/**
 * This store's product for each RAM SKU. A SKU is left out when no ACTIVE product
 * is linked to it, or more than one (staff must choose).
 */
export async function storeProducts(db: D1Database, shopId: string | null, skus: string[]): Promise<Map<string, StoreProduct>> {
  const all = [...new Set(skus)];
  const found = new Map<string, StoreProduct | null>();
  for (let at = 0; at < all.length; at += MAX_SKUS) {
    const some = all.slice(at, at + MAX_SKUS);
    const rows = await db
      .prepare(
        `SELECT l.ram_sku AS ram_sku, v.variant_id AS variant_id, v.image_url AS variant_image, p.title AS title, p.handle AS handle,
                p.image_url AS image, p.status AS status, p.availability AS availability,
                (SELECT COUNT(*) FROM shopify_variants o WHERE o.product_id = p.id AND o.deleted = 0) AS variants
         FROM product_links l JOIN shopify_variants v ON v.variant_id = l.variant_id JOIN shopify_products p ON p.id = v.product_id
         WHERE l.shop_id = ? AND v.deleted = 0 AND l.ram_sku IN (${some.map(() => "?").join(", ")})`,
      )
      .bind(shopId, ...some)
      .all<{ ram_sku: string; variant_id: string; variant_image: string | null; title: string | null; handle: string; image: string | null; status: string | null; availability: string | null; variants: number }>();
    for (const r of rows.results) {
      if (notActiveStatus(r.status)) continue;
      const availability = (r.availability ?? "").trim().toLowerCase();
      found.set(
        r.ram_sku,
        found.has(r.ram_sku)
          ? null
          : {
              title: r.variants > 1 ? null : r.title?.trim() || null,
              handle: r.handle,
              image: r.variant_image ?? r.image,
              variantId: availability === "discontinued" ? null : r.variant_id,
              labels: availability === "special_order" ? ["Special order"] : [],
            },
      );
    }
  }
  return new Map([...found].filter((one): one is [string, StoreProduct] => one[1] !== null));
}
