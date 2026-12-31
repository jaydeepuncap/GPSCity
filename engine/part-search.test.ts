import { createReadStream, existsSync } from "node:fs";
import { Readable } from "node:stream";
import { beforeAll, describe, expect, test } from "vitest";
import { normaliseProduct } from "../worker/import/normalise";
import { readFeed } from "../worker/import/read-feed";
import { realExpected } from "../worker/test-support/real-expected";
import { buildSearchIndex, normalisePartNumber, searchPartNumbers, type SearchEntry } from "./part-search";

// P10 part-number search. MADE-UP part numbers in the same shapes as the
// acceptance tests (the repository is public); the real examples run at the
// end, only with RAM's real file and the private answers file.

const entries: SearchEntry[] = [
  { sku: "ACME-B-166U", gpsSkus: [] },
  { sku: "ACME-B-166-UN10U", gpsSkus: [] },
  { sku: "ACME-B-166-UN7U", gpsSkus: [] },
  ...Array.from({ length: 12 }, (_, i) => ({ sku: `ACME-B-166-X${String(i).padStart(2, "0")}U`, gpsSkus: [] })),
  { sku: "ACME-108BU", gpsSkus: [] },
  { sku: "ACME-108-BU", gpsSkus: [] },
  { sku: "ACME-201U", gpsSkus: ["GPS-77001"] },
  { sku: "ACME-202", gpsSkus: [] },
];
const index = buildSearchIndex(entries);
const skus = (q: string) => searchPartNumbers(index, q).hits.map((h) => h.sku);

describe("part-number search", () => {
  test("capitals, spaces and dashes are ignored", () => {
    expect(normalisePartNumber("acme b-166 – un10")).toBe("ACMEB166UN10");
  });

  test("acceptance test 8 (shape): an exact part number comes first; a short prefix gives up to 10 of all matches", () => {
    expect(skus("ACME-B-166U")[0]).toBe("ACME-B-166U");
    const r = searchPartNumbers(index, "acme-b-166");
    expect(r.hits).toHaveLength(10);
    expect(r.total).toBe(15);
    expect(r.hits.every((h) => h.sku.startsWith("ACME-B-166"))).toBe(true);
  });

  test("acceptance test 9 (shape): three spellings find the same part", () => {
    for (const q of ["ACME-B-166-UN10", "acme b 166 un10", "ACMEB166UN10"]) expect(skus(q), q).toContain("ACME-B-166-UN10U");
  });

  test("acceptance test 10 (shape): two part numbers that differ only by a dash are both found", () => {
    expect(skus("ACME-108BU").sort()).toEqual(["ACME-108-BU", "ACME-108BU"]);
    expect(searchPartNumbers(index, "ACME-108BU").hits.every((h) => h.match === "exact")).toBe(true);
  });

  test("acceptance test 11 (shape): an unknown part number finds nothing", () => {
    expect(searchPartNumbers(index, "ZZZ-999")).toEqual({ hits: [], total: 0, tooShort: false });
  });

  test("a final U is ignored only when nothing else matches", () => {
    const r = searchPartNumbers(index, "ACME-202U");
    expect(r.hits).toEqual([{ sku: "ACME-202", match: "exact", byGpsSku: false, ignoredFinalU: true }]);
    expect(searchPartNumbers(index, "ACME-201U").hits[0]).toMatchObject({ sku: "ACME-201U", ignoredFinalU: false });
  });

  test("Your store's own SKU finds the RAM part (results show RAM's number)", () => {
    expect(searchPartNumbers(index, "gps 77001").hits).toEqual([{ sku: "ACME-201U", match: "exact", byGpsSku: true, ignoredFinalU: false }]);
  });

  test("at least 3 characters; the same order every time", () => {
    expect(searchPartNumbers(index, "a-c")).toEqual({ hits: [], total: 0, tooShort: true });
    expect(searchPartNumbers(index, " - ")).toMatchObject({ tooShort: true });
    expect(skus("acme")).toEqual(skus("ACME"));
  });
});

// ---- The acceptance tests' real examples (local only) ----
const ramFile = process.env.RAM_FEED_FILE;
describe.skipIf(!ramFile || !existsSync(ramFile))("acceptance tests 8–10 on RAM's real file (RAM_FEED_FILE)", () => {
  let real: ReturnType<typeof buildSearchIndex>;
  beforeAll(async () => {
    const list: SearchEntry[] = [];
    await readFeed(Readable.toWeb(createReadStream(ramFile!)) as ReadableStream<Uint8Array>, (raw) => {
      const n = normaliseProduct(raw);
      if (n.ok) list.push({ sku: n.product.sku, gpsSkus: [] });
    });
    real = buildSearchIndex(list);
  }, 120_000);

  test("8: an exact part number first; a prefix gives up to 10 of the expected number of matches", () => {
    const e = realExpected<{ exact: string; prefix: string; prefixMatches: number }>("search.test8");
    expect(searchPartNumbers(real, e.exact).hits[0].sku).toBe(e.exact);
    const r = searchPartNumbers(real, e.prefix);
    expect([r.hits.length, r.total]).toEqual([10, e.prefixMatches]);
  });

  test("9: each spelling finds the part", () => {
    const e = realExpected<{ queries: string[]; finds: string }>("search.test9");
    for (const q of e.queries) expect(searchPartNumbers(real, q).hits.map((h) => h.sku), q).toContain(e.finds);
  });

  test("10: both part numbers are found", () => {
    const e = realExpected<{ query: string; finds: string[] }>("search.test10");
    expect(searchPartNumbers(real, e.query).hits.map((h) => h.sku)).toEqual(expect.arrayContaining(e.finds));
  });
});
