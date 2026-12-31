import { createReadStream, existsSync, readFileSync } from "node:fs";
import { Readable } from "node:stream";
import { describe, expect, test } from "vitest";
import { normaliseProduct } from "../import/normalise";
import { readFeed } from "../import/read-feed";
import { gpsVariantsFromCsv, parseCsv } from "./gps-csv";
import { realExpected } from "../test-support/real-expected";
import { matchProducts, type GpsVariant, type RamKey } from "./match";

// MADE-UP products, except the last block, which reads GPS City's real product
// file (GPS_PRODUCTS_FILE) and RAM's real feed (RAM_FEED_FILE) from paths on
// the developer's computer and is skipped when they aren't there.

const ram: RamKey[] = [
  { sku: "RAM-B-101-G1U", barcode: "111111111111" },
  { sku: "RAM-B-138-UN5U", barcode: "222222222222" },
  { sku: "RAM-B-316-1U", barcode: "333333333333" },
  { sku: "RAM-HOL-X1U", barcode: "444444444444" },
];

let n = 0;
const gps = (over: Partial<GpsVariant>): GpsVariant => {
  n++;
  return {
    productId: `gid://shopify/Product/${n}`,
    variantId: `gid://shopify/ProductVariant/${n}`,
    handle: `handle-${n}`,
    title: null,
    vendor: "RAM Mount",
    sku: null,
    barcode: null,
    mpn: null,
    availability: null,
    status: "ACTIVE",
    ...over,
  };
};

describe("matchProducts", () => {
  test("matches on MPN = RAM SKU", () => {
    const g = gps({ mpn: "RAM-B-101-G1U", barcode: "111111111111", sku: "RAMB101G1" });
    const r = matchProducts(ram, [g]);
    expect(r.matches[0]).toMatchObject({ ramSku: "RAM-B-101-G1U", method: "mpn", problems: [] });
  });

  test("falls back to barcode when the MPN has a small difference (missing 'U')", () => {
    const r = matchProducts(ram, [gps({ mpn: "RAM-B-138-UN5", barcode: "222222222222" })]);
    expect(r.matches[0]).toMatchObject({ ramSku: "RAM-B-138-UN5U", method: "barcode" });
  });

  test("NEVER matches on your store's own SKU", () => {
    // GPS City SKU looks like RAM's without dashes/U; MPN and barcode are empty.
    const r = matchProducts(ram, [gps({ sku: "RAM-B-101-G1U" })]);
    expect(r.matches[0]).toMatchObject({ ramSku: null, method: null });
    expect(r.matches[0].problems).toEqual(["no_barcode", "no_match"]);
  });

  test("a manual link beats MPN and barcode; a manual 'no match' is respected", () => {
    const a = gps({ mpn: "RAM-B-101-G1U", barcode: "111111111111" });
    const b = gps({ mpn: "RAM-HOL-X1U", barcode: "444444444444" });
    const r = matchProducts(ram, [a, b], {
      manualLinks: [
        { variantId: a.variantId, ramSku: "RAM-B-316-1U" },
        { variantId: b.variantId, ramSku: null },
      ],
    });
    expect(r.matches[0]).toMatchObject({ ramSku: "RAM-B-316-1U", method: "manual" });
    expect(r.matches[1]).toMatchObject({ ramSku: null, method: "manual" });
  });

  test("a manual link to a SKU not in RAM's feed is flagged", () => {
    const a = gps({ mpn: "X" });
    const r = matchProducts(ram, [a], { manualLinks: [{ variantId: a.variantId, ramSku: "RAM-OLD-1U" }] });
    expect(r.matches[0].problems).toContain("manual_sku_not_in_feed");
  });

  test("duplicate MPN: both products flagged, and the RAM SKU is flagged as linked twice (not picked silently)", () => {
    const a = gps({ mpn: "RAM-B-316-1U", barcode: "333333333333", sku: "RAMB316-1" });
    const b = gps({ mpn: "RAM-B-316-1U", barcode: "999999999999", sku: "RAMB316-1-DF" });
    const r = matchProducts(ram, [a, b]);
    for (const m of r.matches) {
      expect(m.ramSku).toBe("RAM-B-316-1U");
      expect(m.problems).toEqual(["duplicate_mpn", "ram_sku_linked_twice"]);
    }
    expect(r.byRamSku.get("RAM-B-316-1U")).toHaveLength(2);
    expect(r.stats).toMatchObject({ ramSkusCarried: 1, ramSkusLinkedTwice: 1 });
  });

  test("duplicate barcode and missing barcode are flagged", () => {
    const r = matchProducts(ram, [gps({ mpn: "RAM-B-101-G1U", barcode: "555" }), gps({ mpn: "RAM-HOL-X1U", barcode: "555" }), gps({ mpn: "RAM-B-138-UN5U" })]);
    expect(r.matches[0].problems).toContain("duplicate_barcode");
    expect(r.matches[1].problems).toContain("duplicate_barcode");
    expect(r.matches[2].problems).toEqual(["no_barcode"]);
  });

  test("MPN and barcode pointing at different RAM products: MPN wins, conflict flagged", () => {
    const r = matchProducts(ram, [gps({ mpn: "RAM-B-101-G1U", barcode: "444444444444" })]);
    expect(r.matches[0]).toMatchObject({ ramSku: "RAM-B-101-G1U", method: "mpn" });
    expect(r.matches[0].problems).toContain("mpn_barcode_conflict");
  });

  test("only RAM vendor products are considered; unmatched are counted by availability", () => {
    const r = matchProducts(ram, [
      gps({ vendor: "Garmin", mpn: "RAM-B-101-G1U" }),
      gps({ mpn: "OLD-1", availability: "discontinued" }),
      gps({ mpn: "OLD-2", availability: "special_order" }),
      gps({ mpn: "OLD-3" }),
    ]);
    expect(r.stats).toMatchObject({
      gpsRamProducts: 3,
      matched: 0,
      unmatched: 3,
      unmatchedByAvailability: { discontinued: 1, special_order: 1, regular: 1 },
      ramSkusNotCarried: 4,
    });
  });
});

describe("GPS City CSV reader", () => {
  test("parses quotes, commas, doubled quotes and newlines inside quotes", () => {
    expect(parseCsv('a,"b,c","say ""hi""","line1\nline2"\r\nx,y,,z\n')).toEqual([
      ["a", "b,c", 'say "hi"', "line1\nline2"],
      ["x", "y", "", "z"],
    ]);
  });

  test("one record per handle; image rows fill nothing in", () => {
    const header =
      "Handle,Title,Vendor,Status,Variant SKU,Variant Barcode,Metafield: mm-google-shopping.mpn [single_line_text_field],Metafield: custom.availability_type [single_line_text_field]";
    const csv = `${header}\nh1,Mount,RAM Mount,Active,RAMB1,123,RAM-B-1U,\nh1,,,,,,,\nh2,Other,Garmin,Active,G1,456,,\n`;
    expect(gpsVariantsFromCsv(csv)).toEqual([
      { productId: "h1", variantId: "h1", handle: "h1", title: "Mount", vendor: "RAM Mount", sku: "RAMB1", barcode: "123", mpn: "RAM-B-1U", availability: null, status: "Active" },
      { productId: "h2", variantId: "h2", handle: "h2", title: "Other", vendor: "Garmin", sku: "G1", barcode: "456", mpn: null, availability: null, status: "Active" },
    ]);
  });

  test("a file missing a needed column is refused with its name", () => {
    expect(() => gpsVariantsFromCsv("Handle,Title\nh1,x\n")).toThrow(/Vendor/);
  });
});

// ---- Real files (local only) ----
const gpsFile = process.env.GPS_PRODUCTS_FILE;
const ramFile = process.env.RAM_FEED_FILE;
const haveReal = !!gpsFile && existsSync(gpsFile) && !!ramFile && existsSync(ramFile);

describe.skipIf(!haveReal)("Your store's real product file vs RAM's real feed (GPS_PRODUCTS_FILE + RAM_FEED_FILE)", () => {
  test(
    "acceptance counts: RAM products in your store, RAM SKUs carried, matched and unmatched (answers in the private file)",
    async () => {
      const ramKeys: RamKey[] = [];
      const body = Readable.toWeb(createReadStream(ramFile!)) as ReadableStream<Uint8Array>;
      await readFeed(body, (raw) => {
        const n = normaliseProduct(raw);
        if (n.ok) ramKeys.push({ sku: n.product.sku, barcode: n.product.barcode });
      });
      const variants = gpsVariantsFromCsv(readFileSync(gpsFile!, "utf8"));
      const r = matchProducts(ramKeys, variants);
      const problemCount = (p: string) => r.matches.filter((m) => m.problems.includes(p as never)).length;
      console.log("[real match] stats:", JSON.stringify(r.stats));
      console.log(
        `[real match] products flagged: duplicate MPN ${problemCount("duplicate_mpn")}, no barcode ${problemCount("no_barcode")}, ` +
          `duplicate barcode ${problemCount("duplicate_barcode")}, MPN/barcode conflict ${problemCount("mpn_barcode_conflict")}`,
      );

      // Acceptance counts (brief), from the private expected-answers file.
      const m = (k: string) => realExpected(`matching.${k}`);
      expect(r.stats.gpsRamProducts).toBe(m("gpsRamProducts"));
      expect(r.stats.ramSkusCarried).toBe(m("ramSkusCarried"));
      expect(r.stats.matched).toBe(m("matched"));
      expect(r.stats.byMethod).toEqual(realExpected("matching.byMethod"));
      expect(r.stats.ramSkusLinkedTwice).toBe(m("ramSkusLinkedTwice"));
      expect(r.stats.unmatched).toBe(m("unmatched"));
      expect(r.stats.unmatchedByAvailability).toEqual(realExpected("matching.unmatchedByAvailability"));
      expect(r.stats.ramSkusNotCarried).toBe(m("ramSkusNotCarried"));
    },
    120_000,
  );
});
