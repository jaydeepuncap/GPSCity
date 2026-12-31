import { describe, expect, test } from "vitest";
import type { CleanProduct } from "../../worker/import/normalise";
import { buildCatalog } from "../catalog";
import { runEngine } from "../run";
import { same } from "../select";
import { DEFAULT_SETTINGS, type Answers, type Market, type PinHide, type SaleInfo } from "../types";
import { buildFactsList, type FactsList, type KitFacts } from "./facts";

// MADE-UP data only.

function product(sku: string, over: Partial<CleanProduct> = {}): CleanProduct {
  return {
    sku, barcode: `bc-${sku}`, handle: sku, title: sku, isLegacy: false, productType: null, solutionType: "Components",
    partTypes: [], ballSize: null, ballSizeSource: null, armLength: null, holePatterns: [], mountMethods: [], drilling: "unknown",
    locations: [], deviceTypes: [], devices: [], vehicles: [], components: [], rawComponentCount: 0, partVariations: [], tags: [],
    ramBestTag: false, threeMonth: null, threeYear: null, ramPrice: null, warnings: [], ...over,
  };
}
const phone = { make: "Acme", model: "Phone 11", types: ["Phone"], best: false, listed: true, sources: [] as never[] };
const kit = (sku: string, over: Partial<CleanProduct> = {}) =>
  product(sku, {
    solutionType: "Complete kits", components: ["BASE-1"], devices: [phone], deviceTypes: ["Phone"],
    locations: [{ area: "Car & Truck", spot: "Dashboard" }], mountMethods: ["Suction Cup"], drilling: "not_needed", ...over,
  });

const products: CleanProduct[] = [
  product("HOLDER-P", { solutionType: "Holders", ballSize: "B", devices: [phone], deviceTypes: ["Phone"] }),
  product("ARM-1", { partTypes: ["Socket Arm"], ballSize: "B", armLength: "Medium" }),
  product("BASE-1", { partTypes: ["Base"], ballSize: "B", locations: [{ area: "Boat", spot: "Rail" }] }),
  product("BASE-L", { partTypes: ["Base"], ballSize: "B", isLegacy: true }),
  product("PART-H", { partTypes: ["Base"], ballSize: "B" }),
  kit("K-OWN"),
  // No device list, no location, no device type of its own: borrows them from its parts.
  kit("K-INHERIT", { devices: [], deviceTypes: [], locations: [], components: ["HOLDER-P", "ARM-1", "BASE-1"], mountMethods: ["Drill-Down"], drilling: "required" }),
  kit("K-UNKNOWN", { mountMethods: [], drilling: "unknown", locations: [] }),
  kit("K-NOTSOLD", { components: ["MISSING-PART"] }),
  kit("K-LEGACY", { isLegacy: true }),
  kit("K-DISC"),
  kit("K-CA-NO"),
  kit("K-HIDDEN"),
  kit("K-USES-HIDDEN", { components: ["PART-H"] }),
  kit("K-DEVHIDE"),
  kit("K-VEH", { devices: [], deviceTypes: ["Laptop"], vehicles: [{ make: "Ford", model: "F-150", yearFrom: 2020, yearTo: 2022, kind: "car_truck", best: false }] }),
  kit("K-SPECIAL", { locations: [{ area: "Car & Truck", spot: "Windshield" }] }),
];
const sale = (variant: string, over: Partial<SaleInfo> = {}): SaleInfo => ({
  variantIds: [variant], availability: null, availableForSale: true, soldIn: { US: true, CA: true }, price: { US: 50, CA: 60 }, ...over,
});
const sales = new Map<string, SaleInfo>([
  ["K-OWN", sale("v1")],
  ["HOLDER-P", sale("p1")], ["ARM-1", sale("p2")], ["BASE-1", sale("p3")], ["BASE-L", sale("p4")], ["PART-H", sale("p5")],
  ["K-UNKNOWN", sale("v2")],
  ["K-LEGACY", sale("v3")],
  ["K-DISC", sale("v4", { availability: "discontinued" })],
  ["K-CA-NO", sale("v5", { soldIn: { US: true, CA: false } })],
  ["K-HIDDEN", sale("v6")],
  ["K-USES-HIDDEN", sale("v7")],
  ["K-DEVHIDE", sale("v8")],
  ["K-VEH", sale("v9")],
  ["K-SPECIAL", sale("v10", { availability: "special_order" })],
]);
const pins: PinHide[] = [
  { id: "h1", kitSku: "K-HIDDEN", action: "hide", device: null },
  { id: "h2", kitSku: "PART-H", action: "hide", device: null },
  { id: "h3", kitSku: "K-DEVHIDE", action: "hide", device: { make: "Acme", model: "Phone 11" } },
  { id: "p1", kitSku: "K-OWN", action: "pin", device: null, position: 1 },
];
const catalog = buildCatalog(products);
const facts = (market: Market = "US") => buildFactsList(catalog, sales, DEFAULT_SETTINGS, pins, market);
const bySku = (f: FactsList, sku: string) => f.kits.find((k) => k.sku === sku)!;

/** What the questions will do in change 2b, written out here to compare with the Builder's results. */
function narrow(f: FactsList, a: Answers): string[] {
  const hiddenHere = new Set(
    f.deviceHides.filter((h) => a.device && h.device && same(h.device.make, a.device.make) && same(h.device.model, a.device.model)).map((h) => h.kitSku),
  );
  const ok = (k: KitFacts) =>
    !hiddenHere.has(k.sku) &&
    !k.parts.some((p) => hiddenHere.has(p)) &&
    (!a.device || k.devices.some((d) => same(d.make, a.device!.make) && same(d.model, a.device!.model))) &&
    (!a.deviceType || a.device || k.deviceTypes.some((t) => same(t, a.deviceType))) &&
    (!a.vehicle || k.vehicles.some((v) => same(v.make, a.vehicle!.make) && same(v.model, a.vehicle!.model) && v.yearFrom !== null && v.yearTo !== null && a.vehicle!.year >= v.yearFrom && a.vehicle!.year <= v.yearTo)) &&
    (!a.location || k.locations.some((l) => same(l.area, a.location!.area) && (a.location!.spot === null || same(l.spot, a.location!.spot)))) &&
    (a.drillingOk !== false || k.noDrilling);
  return f.kits.filter(ok).map((k) => k.sku).sort();
}
/** Every kit the Builder can offer for these answers: the ranked ones plus the near-duplicates it folded away. */
const builder = (a: Answers) => {
  const out = runEngine({ catalog, sales, answers: a, pins, audience: "shopper" });
  return [...out.ranked.map((c) => c.sku), ...out.duplicates.map((d) => d.sku)].sort();
};

describe("the kit facts list (made-up data)", () => {
  test("has exactly the kits the Builder could offer: sold, not Legacy, not discontinued, not hidden everywhere", () => {
    expect(facts("US").kits.map((k) => k.sku)).toEqual(["K-CA-NO", "K-DEVHIDE", "K-INHERIT", "K-OWN", "K-SPECIAL", "K-UNKNOWN", "K-VEH"]);
  });

  test("is per market: a kit not sold in Canada is left out of the Canada list", () => {
    expect(facts("CA").kits.map((k) => k.sku)).not.toContain("K-CA-NO");
    expect(facts("CA").kits.length).toBe(facts("US").kits.length - 1);
  });

  test("marks borrowed facts as inherited (decision D1)", () => {
    const f = facts();
    expect(bySku(f, "K-INHERIT")).toMatchObject({
      source: "sold_as_parts",
      devices: [{ make: "Acme", model: "Phone 11", types: ["Phone"] }],
      devicesFrom: "inherited",
      deviceTypes: ["Phone"],
      deviceTypesFrom: "inherited",
      locations: [{ area: "Boat", spot: "Rail" }],
      locationsFrom: "inherited",
    });
    expect(bySku(f, "K-OWN")).toMatchObject({ source: "sold_as_kit", devicesFrom: "ram", deviceTypesFrom: "ram", locationsFrom: "ram" });
  });

  test("knows which kits can go up without drilling (unknown mounting counts as drilling)", () => {
    const f = facts();
    expect([bySku(f, "K-OWN").noDrilling, bySku(f, "K-INHERIT").noDrilling, bySku(f, "K-UNKNOWN").noDrilling]).toEqual([true, false, false]);
  });

  test("keeps the special-order label, the hides for one device, and the market note", () => {
    const f = facts();
    expect(bySku(f, "K-SPECIAL").labels).toEqual(["Special order"]);
    expect(f.deviceHides.map((h) => h.kitSku)).toEqual(["K-DEVHIDE"]);
    expect(f.notes).toEqual([]);
    const unknownMarket = buildFactsList(catalog, new Map([["K-OWN", sale("v1", { soldIn: {} })]]), DEFAULT_SETTINGS, [], "US");
    expect(unknownMarket.kits.map((k) => k.sku)).toEqual(["K-OWN"]);
    expect(unknownMarket.notes[0]).toMatch(/Market not checked/);
  });

  test("lists the loose parts your store sells for the Component path, without Legacy or hidden parts", () => {
    expect(facts().components.map((c) => c.sku)).toEqual(["ARM-1", "BASE-1", "HOLDER-P"]);
    expect(facts().components[0]).toMatchObject({ partTypes: ["Socket Arm"], ballSize: "B", armLength: "Medium" });
  });

  test("never contains kits the Builder assembles from loose parts", () => {
    const live = buildFactsList(catalog, sales, { ...DEFAULT_SETTINGS, assembledKits: "live" }, pins, "US");
    expect(live.kits.every((k) => k.source !== ("assembled" as string))).toBe(true);
    expect(live.kits.length).toBe(facts().kits.length);
  });
});

describe("narrowing the facts list gives the same kits as the Builder's results", () => {
  const phone11 = { make: "Acme", model: "Phone 11" };
  const cases: Array<[string, Answers]> = [
    ["a device", { path: "device", device: phone11, market: "US" }],
    ["a device, in Canada", { path: "device", device: phone11, market: "CA" }],
    ["a device + a place", { path: "device", device: phone11, location: { area: "Car & Truck", spot: null }, market: "US" }],
    ["a device + a place + an exact spot", { path: "device", device: phone11, location: { area: "Car & Truck", spot: "Dashboard" }, market: "US" }],
    ["a device + a borrowed place", { path: "device", device: phone11, location: { area: "Boat", spot: null }, market: "US" }],
    ["a device + no drilling", { path: "device", device: phone11, drillingOk: false, market: "US" }],
    ["a device + drilling OK", { path: "device", device: phone11, drillingOk: true, market: "US" }],
    ["a vehicle", { path: "vehicle", vehicle: { year: 2021, make: "Ford", model: "F-150" }, market: "US" }],
    ["a vehicle + a device type", { path: "vehicle", vehicle: { year: 2021, make: "Ford", model: "F-150" }, deviceType: "Laptop", market: "US" }],
    ["a vehicle out of its years", { path: "vehicle", vehicle: { year: 2019, make: "Ford", model: "F-150" }, market: "US" }],
    ["a device type only", { path: "device", deviceType: "Phone", market: "US" }],
  ];
  for (const [name, a] of cases) {
    test(name, () => {
      expect(narrow(facts(a.market), a)).toEqual(builder(a));
    });
  }

  test("the device-only hide applies to that device", () => {
    const a: Answers = { path: "device", device: phone11, market: "US" };
    expect(builder(a)).not.toContain("K-DEVHIDE");
    expect(narrow(facts(), a)).not.toContain("K-DEVHIDE");
  });
});

describe('a "with Case" version RAM gives no type (decision D10)', () => {
  const dev = (model: string, types: string[]) => ({ make: "Acme", model, types, best: false, listed: true, sources: [] as never[] });
  const cat = buildCatalog([
    product("BASE-1", { partTypes: ["Base"], ballSize: "B" }),
    kit("K-BARE", { devices: [dev("Tab 5", ["Tablet"])] }),
    kit("K-CASE", { devices: [dev("Tab 5 with Case", [])] }),
    kit("K-OWN", { devices: [dev("Tab 6 with Case", ["Rugged Tablet"])] }),
    kit("K-ORPHAN", { devices: [dev("Thing 1 with Case", []), dev("Gadget", [])] }),
    // The type can come from any RAM product, even one GPS City doesn't sell.
    product("HOLDER-X", { solutionType: "Holders", devices: [dev("Tab 6", ["Tablet"]), dev("Tab 7", ["Tablet", "Scanner"])] }),
    kit("K-CASE7", { devices: [dev("Tab 7 with Case", [])] }),
  ]);
  const sold = new Map<string, SaleInfo>(["BASE-1", "K-BARE", "K-CASE", "K-OWN", "K-ORPHAN", "K-CASE7"].map((s) => [s, sale(s)]));
  const list = buildFactsList(cat, sold, DEFAULT_SETTINGS, [], "US");
  const devicesOf = (sku: string) => list.kits.find((k) => k.sku === sku)!.devices;

  test("takes the type RAM gives the same device without case, and says so", () => {
    expect(devicesOf("K-CASE")).toEqual([{ make: "Acme", model: "Tab 5 with Case", types: ["Tablet"], typesFrom: "without_case" }]);
    expect(devicesOf("K-CASE7")).toEqual([{ make: "Acme", model: "Tab 7 with Case", types: ["Scanner", "Tablet"], typesFrom: "without_case" }]);
  });

  test("keeps its own type when RAM gives one; never guesses when the device without case has none either", () => {
    expect(devicesOf("K-OWN")).toEqual([{ make: "Acme", model: "Tab 6 with Case", types: ["Rugged Tablet"] }]);
    expect(devicesOf("K-ORPHAN")).toEqual([
      { make: "Acme", model: "Thing 1 with Case", types: [] },
      { make: "Acme", model: "Gadget", types: [] },
    ]);
    expect(devicesOf("K-BARE")).toEqual([{ make: "Acme", model: "Tab 5", types: ["Tablet"] }]);
  });
});
