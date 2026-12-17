import { createReadStream, existsSync, readFileSync } from "node:fs";
import { Readable } from "node:stream";
import { beforeAll, describe, expect, test } from "vitest";
import { normaliseProduct, type CleanProduct } from "../worker/import/normalise";
import { readFeed } from "../worker/import/read-feed";
import { gpsVariantsFromCsv } from "../worker/matching/gps-csv";
import { matchProducts } from "../worker/matching/match";
import { buildCatalog, type Catalog } from "./catalog";
import { selectCandidates } from "./select";
import { DEFAULT_SETTINGS, type Answers, type SaleInfo } from "./types";

// MADE-UP data first; acceptance tests A, C, D, E, G on the real files
// (RAM_FEED_FILE + GPS_PRODUCTS_FILE, local only) at the end.

function product(sku: string, over: Partial<CleanProduct> = {}): CleanProduct {
  return {
    sku, barcode: `bc-${sku}`, handle: sku, title: sku, isLegacy: false, productType: null, solutionType: "Components",
    partTypes: [], ballSize: null, ballSizeSource: null, armLength: null, holePatterns: [], mountMethods: [], drilling: "unknown",
    locations: [], deviceTypes: [], devices: [], vehicles: [], components: [], rawComponentCount: 0, partVariations: [], tags: [],
    ramBestTag: false, threeMonth: null, threeYear: null, ramPrice: null, warnings: [], ...over,
  };
}
const dev = (make: string, model: string, best = false) => ({ make, model, types: ["Phone"], best, listed: true, sources: [] as never[] });
const windshield = { area: "Car & Truck", spot: "Windshield" };
const suctionKit = (sku: string, over: Partial<CleanProduct> = {}) =>
  product(sku, {
    solutionType: "Complete kits", components: ["BASE-1", "ARM-1", "HOLDER-1"], devices: [dev("Acme", "Phone 11")],
    locations: [windshield], mountMethods: ["Suction Cup"], drilling: "not_needed", ...over,
  });
const sold = (variant: string, over: Partial<SaleInfo> = {}): SaleInfo => ({ variantIds: [variant], availability: null, availableForSale: true, soldIn: { US: true, CA: true }, ...over });
const phone11: Answers = { path: "device", device: { make: "acme", model: "phone 11" }, location: windshield, drillingOk: false, market: "US" };

function catalogOf(...p: CleanProduct[]) {
  return buildCatalog([...p, product("BASE-1"), product("ARM-1"), product("HOLDER-1", { solutionType: "Holders" })]);
}

describe("selectCandidates: made-up data", () => {
  test("(a) a kit sold as a kit is eligible, with its parts, one cart line and plain-English reasons", () => {
    const r = selectCandidates(catalogOf(suctionKit("KIT-1")), new Map([["KIT-1", sold("v-kit")]]), phone11, DEFAULT_SETTINGS);
    expect(r.eligible).toHaveLength(1);
    const c = r.eligible[0];
    expect(c).toMatchObject({ sku: "KIT-1", source: "sold_as_kit", lines: [{ sku: "KIT-1", variantId: "v-kit" }], labels: [] });
    expect(c.parts.map((p) => p.sku).sort()).toEqual(["ARM-1", "BASE-1", "HOLDER-1"]);
    expect(c.reasons.map((x) => x.text)).toEqual([
      "Lists the acme phone 11.",
      "Mounts on Car & Truck › Windshield.",
      "No drilling needed (mounting: Suction Cup).",
      "GPS City sells this RAM kit as one product.",
    ]);
  });

  test("(b) a kit whose parts are all sold is eligible with one cart line per part", () => {
    const sales = new Map([["BASE-1", sold("v1")], ["ARM-1", sold("v2")], ["HOLDER-1", sold("v3")]]);
    const r = selectCandidates(catalogOf(suctionKit("KIT-1")), sales, phone11, DEFAULT_SETTINGS);
    expect(r.eligible[0]).toMatchObject({ source: "sold_as_parts", lines: [{ variantId: "v1" }, { variantId: "v2" }, { variantId: "v3" }] });
  });

  test("a kit inside a kit counts if the inner kit is sold as a kit OR as its parts", () => {
    const outer = product("OUTER", { ...suctionKit("OUTER"), components: ["INNER", "HOLDER-1"] });
    const inner = product("INNER", { solutionType: "Complete kits", components: ["BASE-1", "ARM-1"] });
    const asKit = selectCandidates(catalogOf(outer, inner), new Map([["INNER", sold("v-inner")], ["HOLDER-1", sold("v3")]]), phone11, DEFAULT_SETTINGS);
    expect(asKit.eligible.find((c) => c.sku === "OUTER")?.lines.map((l) => l.sku)).toEqual(["INNER", "HOLDER-1"]);
    const asParts = selectCandidates(catalogOf(outer, inner), new Map([["BASE-1", sold("v1")], ["ARM-1", sold("v2")], ["HOLDER-1", sold("v3")]]), phone11, DEFAULT_SETTINGS);
    expect(asParts.eligible.find((c) => c.sku === "OUTER")?.lines.map((l) => l.sku)).toEqual(["BASE-1", "ARM-1", "HOLDER-1"]);
  });

  test("a part GPS City doesn't sell rejects the kit, naming the part", () => {
    const r = selectCandidates(catalogOf(suctionKit("KIT-1")), new Map([["BASE-1", sold("v1")], ["ARM-1", sold("v2")]]), phone11, DEFAULT_SETTINGS);
    expect(r.eligible).toEqual([]);
    expect(r.rejected[0].reasons.map((x) => x.text)).toEqual(["GPS City doesn't sell this kit, nor these parts: HOLDER-1."]);
  });

  test("wrong device: skipped quietly (not listed as a rejection)", () => {
    const r = selectCandidates(catalogOf(suctionKit("KIT-1")), new Map([["KIT-1", sold("v")]]), { ...phone11, device: { make: "Acme", model: "Phone 99" } }, DEFAULT_SETTINGS);
    expect(r).toMatchObject({ eligible: [], rejected: [] });
  });

  test("wrong location is rejected with the reason; whole-area answers match any spot", () => {
    const sales = new Map([["KIT-1", sold("v")]]);
    const r = selectCandidates(catalogOf(suctionKit("KIT-1")), sales, { ...phone11, location: { area: "Boat", spot: "Rail" } }, DEFAULT_SETTINGS);
    expect(r.rejected[0].reasons.map((x) => x.text)).toEqual(["Isn't for Boat › Rail."]);
    expect(selectCandidates(catalogOf(suctionKit("KIT-1")), sales, { ...phone11, location: { area: "car & truck", spot: null } }, DEFAULT_SETTINGS).eligible).toHaveLength(1);
  });

  test("drilling: Drill-Down and UNKNOWN are rejected when drilling isn't OK; both pass when it is", () => {
    const sales = new Map([["DRILL", sold("v1")], ["UNKNOWN", sold("v2")]]);
    const cat = catalogOf(suctionKit("DRILL", { mountMethods: ["Drill-Down"], drilling: "required" }), suctionKit("UNKNOWN", { mountMethods: [], drilling: "unknown" }));
    const no = selectCandidates(cat, sales, phone11, DEFAULT_SETTINGS);
    expect(no.eligible).toEqual([]);
    expect(no.rejected.map((x) => x.reasons[0].text)).toEqual(["Needs drilling (mounting: Drill-Down).", "RAM doesn't say how it mounts, so it may need drilling."]);
    expect(selectCandidates(cat, sales, { ...phone11, drillingOk: true }, DEFAULT_SETTINGS).eligible).toHaveLength(2);
  });

  test("a staff drilling correction wins over RAM's mount method", () => {
    const cat = buildCatalog(
      [suctionKit("KIT-1", { mountMethods: ["Drill-Down"], drilling: "required" }), product("BASE-1"), product("ARM-1"), product("HOLDER-1", { solutionType: "Holders" })],
      [{ id: "c1", sku: "KIT-1", field: "drilling", value: "not_needed" }],
    );
    const r = selectCandidates(cat, new Map([["KIT-1", sold("v")]]), phone11, DEFAULT_SETTINGS);
    expect(r.eligible).toHaveLength(1);
  });

  test("legacy hidden by default; discontinued, linked twice and not sold in the market are rejected; special order is labelled", () => {
    const cat = catalogOf(
      suctionKit("LEGACY", { title: "Old Mount (Legacy)", isLegacy: true }),
      suctionKit("DISC"),
      suctionKit("TWICE"),
      suctionKit("NOTCA"),
      suctionKit("SPECIAL"),
    );
    const sales = new Map([
      ["LEGACY", sold("v1")],
      ["DISC", sold("v2", { availability: "discontinued" })],
      ["TWICE", { ...sold("v3"), variantIds: ["v3", "v3b"] }],
      ["NOTCA", sold("v4", { soldIn: { US: true, CA: false } })],
      ["SPECIAL", sold("v5", { availability: "special_order" })],
    ]);
    const r = selectCandidates(cat, sales, { ...phone11, market: "CA" }, DEFAULT_SETTINGS);
    expect(r.eligible.map((c) => [c.sku, c.labels])).toEqual([["SPECIAL", ["Special order"]]]);
    const why = Object.fromEntries(r.rejected.map((x) => [x.sku, x.reasons.map((y) => y.rule)]));
    expect(why).toEqual({ DISC: ["discontinued"], LEGACY: ["legacy"], NOTCA: ["market"], TWICE: ["duplicate_link"] });
    expect(selectCandidates(cat, sales, { ...phone11, market: "CA" }, { ...DEFAULT_SETTINGS, hideLegacy: false, specialOrder: "hide" }).eligible.map((c) => c.sku)).toEqual(["LEGACY"]);
  });

  test("an unknown market is not hidden, but noted", () => {
    const r = selectCandidates(catalogOf(suctionKit("KIT-1")), new Map([["KIT-1", { ...sold("v"), soldIn: undefined }]]), phone11, DEFAULT_SETTINGS);
    expect(r.eligible).toHaveLength(1);
    expect(r.notes).toEqual(["Market not checked: whether products are sold in the US isn't known yet."]);
  });

  test("vehicle: year must be inside RAM's range; 'All <brand>' entries cover every model of that brand", () => {
    const laptopKit = suctionKit("POLE-KIT", {
      devices: [], deviceTypes: ["Laptop"], locations: [{ area: "Car & Truck", spot: "Floor" }],
      vehicles: [{ make: "Ford", model: "F-150", yearFrom: 2015, yearTo: 2027, kind: "car_truck", best: false }, { make: "Kenworth", model: "All Kenworth Trucks", yearFrom: 2000, yearTo: 2024, kind: "car_truck", best: false }],
    });
    const sales = new Map([["POLE-KIT", sold("v")]]);
    const ask = (year: number, make: string, model: string) =>
      selectCandidates(catalogOf(laptopKit), sales, { path: "vehicle", deviceType: "Laptop", vehicle: { year, make, model }, market: "US" }, DEFAULT_SETTINGS).eligible.length;
    expect(ask(2022, "Ford", "F-150")).toBe(1);
    expect(ask(2014, "Ford", "F-150")).toBe(0);
    expect(ask(2020, "Kenworth", "T680")).toBe(1);
  });

  test("a switched-off path returns nothing, with the reason", () => {
    const r = selectCandidates(catalogOf(suctionKit("KIT-1")), new Map(), { ...phone11, path: "component" }, DEFAULT_SETTINGS);
    expect(r.notes).toEqual(['The "component" path is switched off in Settings.']);
  });
});

// ---- Acceptance tests on the real files (local only) ----
const ramFile = process.env.RAM_FEED_FILE;
const gpsFile = process.env.GPS_PRODUCTS_FILE;
const haveReal = !!ramFile && existsSync(ramFile) && !!gpsFile && existsSync(gpsFile);

describe.skipIf(!haveReal)("acceptance tests on the real files (RAM_FEED_FILE + GPS_PRODUCTS_FILE)", () => {
  let catalog: Catalog;
  let sales: Map<string, SaleInfo>;
  beforeAll(async () => {
    const products: CleanProduct[] = [];
    await readFeed(Readable.toWeb(createReadStream(ramFile!)) as ReadableStream<Uint8Array>, (raw) => {
      const n = normaliseProduct(raw);
      if (n.ok) products.push(n.product);
    });
    catalog = buildCatalog(products);
    const m = matchProducts(products.map((p) => ({ sku: p.sku, barcode: p.barcode })), gpsVariantsFromCsv(readFileSync(gpsFile!, "utf8")));
    sales = new Map();
    for (const [sku, list] of m.byRamSku) {
      const availability = list.map((x) => x.variant.availability).find((a) => a === "discontinued" || a === "special_order") ?? null;
      // The CSV has no stock or market data: unknown.
      sales.set(sku, { variantIds: list.map((x) => x.variant.variantId), availability: availability as SaleInfo["availability"], availableForSale: null });
    }
  }, 120_000);

  const run = (a: Answers) => selectCandidates(catalog, sales, a, DEFAULT_SETTINGS);
  const partsOf = (r: ReturnType<typeof run>, sku: string) => r.eligible.find((c) => c.sku === sku)?.parts.map((p) => p.sku).sort();

  test("A: iPhone 11, car windshield, no drilling → RAM-B-166-UN10U with its 3 parts", () => {
    const r = run({ path: "device", device: { make: "Apple", model: "iPhone 11" }, location: { area: "Car & Truck", spot: "Windshield" }, drillingOk: false, market: "US" });
    expect(partsOf(r, "RAM-B-166-UN10U")).toEqual(["RAM-B-201U", "RAM-B-224-1U", "RAM-HOL-UN10BU"]);
    console.log(`[A] eligible ${r.eligible.length}, stages ${JSON.stringify(r.stages)}`);
  });

  test("C: Garmin ECHOMAP Ultra 12\", boat flat surface, drilling OK → RAM-D-111U (no holder); with no drilling it disappears", () => {
    const a: Answers = { path: "device", device: { make: "Garmin", model: 'ECHOMAP Ultra 12"' }, location: { area: "Boat", spot: "Flat Surface" }, drillingOk: true, market: "US" };
    const r = run(a);
    expect(partsOf(r, "RAM-D-111U")).toEqual(["RAM-D-111BU", "RAM-D-201U", "RAM-D-202U"]);
    expect(r.eligible.find((c) => c.sku === "RAM-D-111U")!.parts.some((p) => p.roles.includes("holder"))).toBe(false);
    const noDrill = run({ ...a, drillingOk: false });
    expect(noDrill.eligible.map((c) => c.sku)).not.toContain("RAM-D-111U");
    expect(noDrill.rejected.find((x) => x.sku === "RAM-D-111U")?.reasons.map((x) => x.rule)).toContain("drilling");
  });

  test("D: Laptop, 2022 Ford F-150 → RAM-VB-195-SW3 with its 4 pole parts; RAM-VB-195-SW1 hidden as (Legacy)", () => {
    const r = run({ path: "vehicle", deviceType: "Laptop", vehicle: { year: 2022, make: "Ford", model: "F-150" }, market: "US" });
    const sw3 = r.eligible.find((c) => c.sku === "RAM-VB-195-SW3");
    expect(sw3?.parts.map((p) => p.sku).sort()).toEqual(["RAM-234-7", "RAM-VB-195", "RAM-VP-SW1-8", "RAM-VP-TBF12U"]);
    expect(sw3?.facts.isPoleKit).toBe(true);
    expect(r.rejected.find((x) => x.sku === "RAM-VB-195-SW1")?.reasons.map((x) => x.rule)).toEqual(["legacy"]);
  });

  // E: the brief's figures were 15 / 2 / 5 (kits' own device lists only). Nil decided on
  // 17 Dec 2026 to keep borrowing a kit's device list from its holder when the kit has
  // none, which adds RAM-GDS-U4-SAM90-KIT2 (sold as parts): 16 / 2 / 6.
  test("E: Galaxy Tab Active5, car dashboard, drilling OK → 16 RAM kits (1 via its holder's list); 2 sold as a kit, 6 as a kit or as parts", () => {
    const r = run({ path: "device", device: { make: "Samsung", model: "Galaxy Tab Active5" }, location: { area: "Car & Truck", spot: "Dashboard" }, drillingOk: true, market: "US" });
    console.log(`[E] stages ${JSON.stringify(r.stages)}; eligible ${r.eligible.map((c) => `${c.sku}(${c.source})`).join(", ")}`);
    expect(r.stages.fitting).toBe(16);
    expect(r.stages.fittingSoldAsKit).toBe(2);
    expect(r.stages.fittingSoldAsKitOrParts).toBe(6);
    const kit2 = r.eligible.find((c) => c.sku === "RAM-GDS-U4-SAM90-KIT2");
    expect(kit2?.source).toBe("sold_as_parts");
    expect(kit2?.reasons[0].text).toBe("Lists the Samsung Galaxy Tab Active5 (taken from its holder).");
  });

  test("G: no kit with an unknown mount method is ever eligible when drilling isn't OK (checked for 200 devices)", () => {
    const devices = new Map<string, { make: string; model: string }>();
    for (const k of catalog.kits.values()) for (const d of k.devices.value) if (devices.size < 200) devices.set(`${d.make}|${d.model}`, { make: d.make, model: d.model });
    let checked = 0;
    for (const d of devices.values()) {
      const r = run({ path: "device", device: d, drillingOk: false, market: "US" });
      for (const c of r.eligible) {
        const kit = catalog.kits.get(c.sku)!;
        expect(kit.drilling.value, c.sku).toBe("not_needed");
        expect(kit.mountMethods, c.sku).not.toContain("Drill-Down");
        checked++;
      }
    }
    console.log(`[G] ${devices.size} devices, ${checked} eligible kits checked`);
    expect(checked).toBeGreaterThan(0);
  });
});
