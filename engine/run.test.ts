import { createReadStream, existsSync, readFileSync } from "node:fs";
import { Readable } from "node:stream";
import { beforeAll, describe, expect, test } from "vitest";
import { normaliseProduct, type CleanProduct } from "../worker/import/normalise";
import { readFeed } from "../worker/import/read-feed";
import { gpsVariantsFromCsv } from "../worker/matching/gps-csv";
import { matchProducts } from "../worker/matching/match";
import { buildCatalog } from "./catalog";
import { runEngine } from "./run";
import { DEFAULT_SETTINGS, type Answers, type PinHide, type SaleInfo } from "./types";

// MADE-UP data first; acceptance test K on the real files at the end.

function product(sku: string, over: Partial<CleanProduct> = {}): CleanProduct {
  return {
    sku, barcode: `bc-${sku}`, handle: sku, title: sku, isLegacy: false, productType: null, solutionType: "Components",
    partTypes: [], ballSize: null, ballSizeSource: null, armLength: null, holePatterns: [], mountMethods: [], drilling: "unknown",
    locations: [], deviceTypes: [], devices: [], vehicles: [], components: [], rawComponentCount: 0, partVariations: [], tags: [],
    ramBestTag: false, threeMonth: null, threeYear: null, ramPrice: null, warnings: [], ...over,
  };
}
const phone = (best = false) => ({ make: "Acme", model: "Phone 11", types: ["Phone"], best, listed: true, sources: [] as never[] });
const kit = (sku: string, components: string[], best = false, over: Partial<CleanProduct> = {}) =>
  product(sku, { solutionType: "Complete kits", components, devices: [phone(best)], mountMethods: ["Suction Cup"], drilling: "not_needed", ...over });
const parts = [
  product("BASE-1", { partTypes: ["Base"], ballSize: "B" }),
  product("BASE-2", { partTypes: ["Base"], ballSize: "B" }),
  product("BASE-3", { partTypes: ["Base"], ballSize: "B" }),
  product("ARM-S", { partTypes: ["Socket Arm"], ballSize: "B" }),
  product("ARM-L", { partTypes: ["Socket Arm"], ballSize: "B" }),
  product("HOLDER-1", { solutionType: "Holders", ballSize: "B" }),
];
const sale = (variant: string, over: Partial<SaleInfo> = {}): SaleInfo => ({ variantIds: [variant], availability: null, availableForSale: true, soldIn: { US: true }, price: { US: 50 }, ...over });
const ask: Answers = { path: "device", device: { make: "Acme", model: "Phone 11" }, market: "US" };

describe("ranking and the final answer (made-up data)", () => {
  // Five kits that differ in exactly one ranking fact each.
  const products = [
    ...parts,
    kit("K-KIT", ["BASE-1", "ARM-S", "HOLDER-1"]), // sold as a kit, in stock, $50
    kit("K-PARTS", ["BASE-2", "ARM-S", "HOLDER-1"]), // sold as parts
    kit("K-OUT", ["BASE-3", "ARM-S", "HOLDER-1"]), // sold as a kit, out of stock
    kit("K-BEST", ["BASE-3", "ARM-L", "HOLDER-1"], true), // sold as a kit, RAM best fit, $80
    kit("K-CHEAP", ["BASE-2", "ARM-L", "HOLDER-1"]), // sold as a kit, $20
  ];
  const sales = new Map<string, SaleInfo>([
    ["K-KIT", sale("v1")],
    ["K-OUT", sale("v2", { availableForSale: false })],
    ["K-BEST", sale("v3", { price: { US: 80 } })],
    ["K-CHEAP", sale("v4", { price: { US: 20 } })],
    ["BASE-2", sale("p1")], ["ARM-S", sale("p2")], ["HOLDER-1", sale("p3")],
  ]);
  const catalog = buildCatalog(products);
  const order = (o: ReturnType<typeof runEngine>) => o.ranked.map((c) => c.sku);
  const noDup = { ...DEFAULT_SETTINGS, nearDuplicateByArm: false };

  test("default order: sold as a kit → in stock → RAM best fit → lower price → SKU; top three labelled", () => {
    const o = runEngine({ catalog, sales, answers: ask, audience: "shopper", settings: noDup });
    expect(order(o)).toEqual(["K-BEST", "K-CHEAP", "K-KIT", "K-OUT", "K-PARTS"]);
    expect(o.options.map((x) => [x.label, x.sku])).toEqual([
      ["Best Option", "K-BEST"],
      ["Option 2", "K-CHEAP"],
      ["Option 3", "K-KIT"],
    ]);
    expect(o.noMatch).toBeNull();
  });

  test("staff can reorder the ranking: price before best fit", () => {
    const o = runEngine({ catalog, sales, answers: ask, audience: "shopper", settings: noDup, ranking: ["pinned", "source", "in_stock", "lower_price", "ram_best_fit"] });
    expect(order(o).slice(0, 3)).toEqual(["K-CHEAP", "K-KIT", "K-BEST"]);
  });

  test("a pin wins; a pin for another device does nothing", () => {
    const pin = (device: PinHide["device"]): PinHide[] => [{ id: "p", kitSku: "K-PARTS", action: "pin", device, position: 1 }];
    expect(order(runEngine({ catalog, sales, answers: ask, audience: "shopper", settings: noDup, pins: pin(null) }))[0]).toBe("K-PARTS");
    expect(order(runEngine({ catalog, sales, answers: ask, audience: "shopper", settings: noDup, pins: pin({ make: "Acme", model: "Phone 11" }) }))[0]).toBe("K-PARTS");
    expect(order(runEngine({ catalog, sales, answers: ask, audience: "shopper", settings: noDup, pins: pin({ make: "Acme", model: "Other" }) }))[0]).toBe("K-BEST");
  });

  test("a hidden kit moves to rejected with 'Hidden by staff'", () => {
    const o = runEngine({ catalog, sales, answers: ask, audience: "shopper", settings: noDup, pins: [{ id: "h", kitSku: "K-BEST", action: "hide", device: null }] });
    expect(order(o)).not.toContain("K-BEST");
    expect(o.rejected.find((r) => r.sku === "K-BEST")?.reasons[0].text).toBe("Hidden by staff.");
  });

  test("near-duplicates: same parts except the arm count as one; the kept option names the alternative", () => {
    const o = runEngine({ catalog, sales, answers: ask, audience: "shopper" });
    // K-KIT (BASE-1, ARM-S) is unique. K-CHEAP (BASE-2+ARM-L) ~ K-PARTS (BASE-2+ARM-S). K-BEST (BASE-3+ARM-L) ~ K-OUT (BASE-3+ARM-S).
    expect(order(o)).toEqual(["K-BEST", "K-CHEAP", "K-KIT"]);
    expect(o.duplicates).toEqual([
      { sku: "K-OUT", title: "K-OUT", duplicateOf: "K-BEST", why: "Same parts as K-BEST except the arm." },
      { sku: "K-PARTS", title: "K-PARTS", duplicateOf: "K-CHEAP", why: "Same parts as K-CHEAP except the arm." },
    ]);
    expect(o.options[0].reasons.at(-1)?.text).toBe("Also available with a different arm: K-OUT (arm ARM-S).");
  });

  test("near-duplicates with exactly the same parts are removed even with the arm setting off", () => {
    const twin = buildCatalog([...products, kit("K-TWIN", ["BASE-1", "ARM-S", "HOLDER-1"])]);
    const o = runEngine({ catalog: twin, sales: new Map([...sales, ["K-TWIN", sale("v9")]]), answers: ask, audience: "shopper", settings: noDup });
    expect(o.duplicates).toContainEqual({ sku: "K-TWIN", title: "K-TWIN", duplicateOf: "K-KIT", why: "Same parts as K-KIT." });
  });

  test("arm-only variants: the standard (medium) arm is shown first (Nil, 18 Dec 2026), and the long one is named", () => {
    const cat = buildCatalog([
      ...parts,
      kit("MOUNT-LONG", ["BASE-1", "ARM-L", "HOLDER-1"], false, { armLength: "Long" }),
      kit("MOUNT-MED", ["BASE-1", "ARM-S", "HOLDER-1"], false, { armLength: "Medium" }),
    ]);
    const s = new Map([["MOUNT-LONG", sale("v1")], ["MOUNT-MED", sale("v2")]]);
    const o = runEngine({ catalog: cat, sales: s, answers: ask, audience: "shopper" });
    expect(o.options.map((x) => x.sku)).toEqual(["MOUNT-MED"]);
    expect(o.options[0].reasons.slice(-2).map((r) => r.text)).toEqual([
      "Shown with the standard (medium) arm instead of MOUNT-LONG.",
      "Also available with a long arm: MOUNT-LONG (arm ARM-L).",
    ]);
    expect(o.duplicates).toEqual([{ sku: "MOUNT-LONG", title: "MOUNT-LONG", duplicateOf: "MOUNT-MED", why: "Same parts as MOUNT-MED except the arm." }]);
  });

  test("…but never swaps an in-stock option for an out-of-stock medium one", () => {
    const cat = buildCatalog([
      ...parts,
      kit("MOUNT-LONG", ["BASE-1", "ARM-L", "HOLDER-1"], false, { armLength: "Long" }),
      kit("MOUNT-MED", ["BASE-1", "ARM-S", "HOLDER-1"], false, { armLength: "Medium" }),
    ]);
    const s = new Map([["MOUNT-LONG", sale("v1")], ["MOUNT-MED", sale("v2", { availableForSale: false })]]);
    expect(runEngine({ catalog: cat, sales: s, answers: ask, audience: "shopper" }).options.map((x) => x.sku)).toEqual(["MOUNT-LONG"]);
  });

  test("kits with no parts listed are never near-duplicates of each other", () => {
    const cat = buildCatalog([kit("NOPARTS-1", []), kit("NOPARTS-2", [])]);
    const o = runEngine({ catalog: cat, sales: new Map([["NOPARTS-1", sale("v1")], ["NOPARTS-2", sale("v2")]]), answers: ask, audience: "shopper" });
    expect(o.options.map((x) => x.sku)).toEqual(["NOPARTS-1", "NOPARTS-2"]);
    expect(o.duplicates).toEqual([]);
  });

  test("no match: a clear reason, never a guess", () => {
    const none = runEngine({ catalog, sales, answers: { ...ask, device: { make: "Acme", model: "Radio 9" } }, audience: "tester" });
    expect(none.options).toEqual([]);
    expect(none.noMatch).toBe("No RAM kit lists the Acme Radio 9, and no kit could be assembled with every connection proven.");
    const drillOnly = runEngine({ catalog, sales: new Map(), answers: ask, audience: "shopper" });
    expect(drillOnly.noMatch).toBe("5 RAM kits list the Acme Phone 11, but none can be offered: 5 include parts GPS City doesn't sell.");
  });

  test("every option carries reasons", () => {
    for (const c of runEngine({ catalog, sales, answers: ask, audience: "shopper" }).options) expect(c.reasons.length).toBeGreaterThan(0);
  });
});

// ---- K on the real files (local only) ----
const ramFile = process.env.RAM_FEED_FILE;
const gpsFile = process.env.GPS_PRODUCTS_FILE;
describe.skipIf(!ramFile || !existsSync(ramFile) || !gpsFile || !existsSync(gpsFile))("acceptance K (RAM_FEED_FILE + GPS_PRODUCTS_FILE)", () => {
  let products: CleanProduct[] = [];
  let sales: Map<string, SaleInfo>;
  beforeAll(async () => {
    products = [];
    await readFeed(Readable.toWeb(createReadStream(ramFile!)) as ReadableStream<Uint8Array>, (raw) => {
      const n = normaliseProduct(raw);
      if (n.ok) products.push(n.product);
    });
    const m = matchProducts(products.map((p) => ({ sku: p.sku, barcode: p.barcode })), gpsVariantsFromCsv(readFileSync(gpsFile!, "utf8")));
    sales = new Map();
    for (const [sku, list] of m.byRamSku) {
      const availability = list.map((x) => x.variant.availability).find((a) => a === "discontinued" || a === "special_order") ?? null;
      sales.set(sku, { variantIds: list.map((x) => x.variant.variantId), availability: availability as SaleInfo["availability"], availableForSale: null });
    }
  }, 120_000);

  /** Deterministic shuffle (seeded), so a failure can be reproduced. */
  function shuffled<T>(items: T[], seed: number): T[] {
    const a = [...items];
    let s = seed;
    for (let i = a.length - 1; i > 0; i--) {
      s = (s * 1103515245 + 12345) % 2147483648;
      const j = s % (i + 1);
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  // Nil (18 Dec 2026): prefer the standard medium arm, so test A's own kit is now the one shown.
  test("A in the final answer: RAM-B-166-UN10U (medium arm) is shown; its long-arm version is folded in", () => {
    const o = runEngine({
      catalog: buildCatalog(products),
      sales,
      answers: { path: "device", device: { make: "Apple", model: "iPhone 11" }, location: { area: "Car & Truck", spot: "Windshield" }, drillingOk: false, market: "US" },
      audience: "tester",
    });
    const ranked = o.ranked.some((c) => c.sku === "RAM-B-166-UN10U");
    const dup = o.duplicates.find((d) => d.sku === "RAM-B-166-UN10U");
    console.log(`[A final] top 3: ${o.options.map((x) => x.sku).join(", ")}; RAM-B-166-UN10U ${ranked ? "ranked" : `near-duplicate of ${dup?.duplicateOf}`}`);
    expect(ranked).toBe(true);
    expect(dup).toBeUndefined();
    expect(o.duplicates.find((d) => d.sku === "RAM-B-166-C-UN10U")?.duplicateOf).toBe("RAM-B-166-UN10U");
  });

  test("K: the same answers always give the same order (data shuffled 5 times), and every option shows its reasons", () => {
    const baseline = buildCatalog(products);
    const askList: Answers[] = [
      { path: "device", device: { make: "Apple", model: "iPhone 11" }, location: { area: "Car & Truck", spot: "Windshield" }, drillingOk: false, market: "US" },
      { path: "device", device: { make: "Samsung", model: "Galaxy Tab Active5" }, location: { area: "Car & Truck", spot: "Dashboard" }, drillingOk: true, market: "US" },
      { path: "device", device: { make: "Garmin", model: 'ECHOMAP Ultra 12"' }, location: { area: "Boat", spot: "Flat Surface" }, drillingOk: true, market: "US" },
      { path: "vehicle", deviceType: "Laptop", vehicle: { year: 2022, make: "Ford", model: "F-150" }, market: "US" },
    ];
    // Plus 40 more devices from the data.
    const extra = new Map<string, Answers>();
    for (const k of baseline.kits.values()) for (const d of k.devices.value) if (extra.size < 40) extra.set(`${d.make}|${d.model}`, { path: "device", device: { make: d.make, model: d.model }, market: "US" });
    askList.push(...extra.values());

    let optionsChecked = 0;
    for (const a of askList) {
      const first = runEngine({ catalog: baseline, sales, answers: a, audience: "tester" });
      const want = first.ranked.map((c) => c.sku);
      for (const seed of [1, 2, 3, 4, 5]) {
        const cat = buildCatalog(shuffled(products, seed));
        const sal = new Map(shuffled([...sales.entries()], seed));
        const again = runEngine({ catalog: cat, sales: sal, answers: a, audience: "tester" });
        expect(again.ranked.map((c) => c.sku), JSON.stringify(a)).toEqual(want);
        expect(again.options.map((c) => c.label)).toEqual(first.options.map((c) => c.label));
      }
      for (const o of first.options) {
        expect(o.reasons.length, o.sku).toBeGreaterThan(0);
        optionsChecked++;
      }
      if (!first.options.length) expect(first.noMatch).toMatch(/\S/);
    }
    console.log(`[K] ${askList.length} sets of answers × 5 shuffles: same order every time; ${optionsChecked} options, all with reasons`);
  }, 300_000);
});
