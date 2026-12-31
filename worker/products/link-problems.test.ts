// P.6 (approved by Nil): the "Link problems" filter on the Products screen, the
// matching summary line, and a staff link to a SKU RAM has dropped. MADE-UP data.
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { addStore, openLocalDb, type LocalDb } from "../test-support/local-db";
import { runImport } from "../import/run";
import { upsertVariantRows } from "../matching/bulk";
import { relinkAll } from "../matching/relink";
import { gpsProductDetail } from "./detail";
import { listProducts } from "./list";

const mf = (key: string, value: unknown) => ({ namespace: key.startsWith("@") ? "variant_attrs" : "ss_context", key: key.replace("@", ""), value });
const p = (sku: string, metafields: unknown[]) => ({ handle: sku, title: `Title ${sku}`, tags: [], variants: [{ sku, barcode: `bc-${sku}`, price: "1", metafields }] });
const products = [
  p("KIT-1", [mf("solution_type", "Complete kits"), mf("device_make_model", "Phone>Acme>Phone 11")]),
  p("PART-1", [mf("solution_type", "Components"), mf("part_type", "Base")]),
  p("PART-2", [mf("solution_type", "Components"), mf("part_type", "Base")]),
];
const V = (n: number) => `gid://shopify/ProductVariant/${n}`;
// variant, product, handle, title, vendor, status, GPS SKU, barcode, MPN, availability, afs, priceUs, priceCa, updatedAt
const row = (n: number, sku: string, barcode: string | null, mpn: string | null) => [V(n), `gid://shopify/Product/${n}`, `h-${n}`, `GPS ${n}`, "RAM Mount", "ACTIVE", sku, barcode, mpn, null, 1, null, null, null];

let local: LocalDb;
beforeAll(async () => {
  local = await openLocalDb();
  await addStore(local.db);
  const feed = JSON.stringify({ metadata: { generated_at: "2026-12-18T02:00:00-08:00", total_products: products.length }, products });
  expect((await runImport(local.db, new Response(feed).body as ReadableStream<Uint8Array>, { feedType: "shopify", source: "file", startedBy: "schedule" })).status).toBe("live");
  await upsertVariantRows(
    local.db,
    [
      row(1, "G1", "b1", "KIT-1"), // KIT-1 linked twice, same MPN on two products → link problem
      row(2, "G2", "b2", "KIT-1"),
      row(3, "G3", null, "PART-1"), // no barcode only → information, not a link problem
      row(4, "G4", "b4", "NOPE-1"), // no RAM match → its own filter, not a link problem
      row(5, "G5", "b5", null), // staff link to a SKU RAM has dropped (below)
    ],
    Date.now(),
    { shopId: "1", actor: "schedule" },
  );
  // GONE-1 was in an earlier RAM file (every SKU ever seen stays in ram_products) but not in the live one.
  await local.db.prepare("INSERT INTO ram_products (sku, first_seen_at) VALUES ('GONE-1', 1)").run();
  await local.db.prepare("INSERT INTO manual_links (shop_id, variant_id, ram_sku, reason, created_by) VALUES ('1', ?, 'GONE-1', 'old part number', 'staff-1')").bind(V(5)).run();
  await relinkAll(local.db, "1", "system");
}, 60_000);
afterAll(async () => {
  await local?.close();
});

describe("Link problems (P.6)", () => {
  test("lists RAM products linked twice / with a duplicate MPN, and a staff link to a dropped SKU; not 'no barcode' or 'no RAM match'", async () => {
    const r = await listProducts(local.db, "1", { filter: "problems" });
    expect(r.counts.problems).toBe(2);
    expect(r.rows.map((x) => [x.kind, x.sku ?? x.variantId])).toEqual([
      ["ram", "KIT-1"],
      ["gps", V(5)],
    ]);
    expect(r.rows[0].linked.map((l) => [l.variantId, l.problems])).toEqual([
      [V(1), ["duplicate_mpn", "ram_sku_linked_twice"]],
      [V(2), ["duplicate_mpn", "ram_sku_linked_twice"]],
    ]);
    expect(r.rows[1]).toMatchObject({ kind: "gps", availability: "no_ram_match", linked: [{ variantId: V(5), method: "manual", problems: ["manual_sku_not_in_feed"] }] });
  });

  test("a staff link to a dropped SKU is listed as store-only (it was in neither list before) and has a details page", async () => {
    const all = await listProducts(local.db, "1", {});
    expect(all.counts).toMatchObject({ all: 5, gps_only: 2, problems: 2 }); // 3 RAM + V(4) + V(5)
    expect((await listProducts(local.db, "1", { filter: "gps_only" })).rows.map((x) => x.variantId)).toEqual([V(4), V(5)]);
    const d = await gpsProductDetail(local.db, "1", V(5));
    expect(d?.product).toMatchObject({ variantId: V(5), manual: { ramSku: "GONE-1", reason: "old part number" } });
    expect(await gpsProductDetail(local.db, "1", V(1))).toBeNull(); // linked to a live RAM product
  });

  test("the filter follows the search; the matching summary comes with the list", async () => {
    expect((await listProducts(local.db, "1", { filter: "problems", search: "G5" })).rows.map((x) => x.variantId)).toEqual([V(5)]);
    expect((await listProducts(local.db, "1", { search: "PART-1" })).counts.problems).toBe(0);
    const r = await listProducts(local.db, "1", {});
    expect(r.matching).toMatchObject({ gpsRamProducts: 5, matched: 4, byMethod: { manual: 1, mpn: 3, barcode: 0 }, unmatched: 1, ramSkusLinkedTwice: 1 });
  });
});
