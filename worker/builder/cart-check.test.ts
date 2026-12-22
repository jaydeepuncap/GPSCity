import { describe, expect, test } from "vitest";
import { shopifyLiveVariants } from "./cart-check";

// P11: reading Shopify's live answer (Admin API 2026-10, nodes query). Made-up IDs.
describe("the live check with Shopify", () => {
  test("one request for every line; Active + for sale, sold out, Draft, deleted", async () => {
    const asked: unknown[] = [];
    const gql = async <T,>(query: string, variables?: Record<string, unknown>) => {
      asked.push({ query, variables });
      return {
        nodes: [
          { id: "gid://shopify/ProductVariant/1", availableForSale: true, product: { status: "ACTIVE" } },
          { id: "gid://shopify/ProductVariant/2", availableForSale: false, product: { status: "ACTIVE" } },
          { id: "gid://shopify/ProductVariant/3", availableForSale: true, product: { status: "DRAFT" } },
          null,
        ],
      } as T;
    };
    const ids = [1, 2, 3, 4].map((n) => `gid://shopify/ProductVariant/${n}`);
    const r = await shopifyLiveVariants(gql)(ids);
    expect(asked).toHaveLength(1);
    expect((asked[0] as { query: string }).query).toContain("nodes(ids: $ids)");
    expect([...r.values()]).toEqual([
      { exists: true, active: true, availableForSale: true },
      { exists: true, active: true, availableForSale: false },
      { exists: true, active: false, availableForSale: true },
      { exists: false, active: false, availableForSale: false },
    ]);
  });
});
