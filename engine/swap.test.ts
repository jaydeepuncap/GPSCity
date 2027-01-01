import { describe, expect, test } from "vitest";
import type { CleanProduct } from "../worker/import/normalise";
import { buildCatalog } from "./catalog";
import { DEFAULT_RULES, joinBetween } from "./rules";
import { otherOptions, MAX_SWAPS, type KeptDetail, type SwapInput } from "./swap";
import { DEFAULT_SETTINGS, type Answers, type Candidate, type SaleInfo } from "./types";

// P9 "See other options", MADE-UP data. Acceptance test 7: every part offered
// passes the connection rules.

function product(sku: string, over: Partial<CleanProduct> = {}): CleanProduct {
  return {
    sku, barcode: `bc-${sku}`, handle: sku, title: sku, isLegacy: false, productType: null, solutionType: "Components",
    partTypes: [], ballSize: null, ballSizeSource: null, armLength: null, holePatterns: [], mountMethods: [], drilling: "unknown",
    locations: [], deviceTypes: [], devices: [], vehicles: [], components: [], rawComponentCount: 0, partVariations: [], tags: [],
    ramBestTag: false, threeMonth: null, threeYear: null, ramPrice: null, warnings: [], ...over,
  };
}
const radio = { make: "Acme", model: "Radio 1", types: ["Radio (Console)"], best: false, listed: true, sources: [] as never[] };
const other = { ...radio, model: "Radio 9" };
const dash = { area: "Car & Truck", spot: "Dashboard" };
const wind = { area: "Car & Truck", spot: "Windshield" };
const holder = (sku: string, over: Partial<CleanProduct> = {}) => product(sku, { solutionType: "Holders", devices: [radio], ballSize: "B", ...over });
const arm = (sku: string, over: Partial<CleanProduct> = {}) => product(sku, { partTypes: ["Socket Arm"], ballSize: "B", ...over });
const base = (sku: string, over: Partial<CleanProduct> = {}) =>
  product(sku, { partTypes: ["Ball", "Base"], ballSize: "B", locations: [dash], mountMethods: ["Adhesive"], drilling: "not_needed", ...over });

const products = [
  holder("HOLDER-B"), arm("ARM-B", { armLength: "Short" }), base("BASE-B"),
  // Arms
  arm("ARM-LONG-OUT", { armLength: "Long" }), arm("ARM-MED", { armLength: "Medium" }), arm("ARM-LONG", { armLength: "Long" }),
  arm("ARM-C", { ballSize: "C" }), arm("ARM-NOBALL", { ballSize: null }), arm("ARM-LEGACY", { isLegacy: true }), arm("ARM-DRAFT"),
  arm("ARM-HIDDEN"), arm("ARM-DISC"), arm("ARM-TWICE"), arm("RAM-VP-ARM"), arm("ARM-SPECIAL"),
  // Bases
  base("BASE-OK"), base("BASE-DRILL", { mountMethods: ["Drill-Down"], drilling: "required" }), base("BASE-WIND", { locations: [wind] }), base("BASE-C", { ballSize: "C" }),
  // Holders
  holder("HOLDER-OK"), holder("HOLDER-OTHER", { devices: [other] }), holder("HOLDER-NOBALL", { ballSize: null }),
];
const catalog = buildCatalog(products);
const notSold = new Set(["ARM-DRAFT"]);
const sales = new Map<string, SaleInfo>(
  products.filter((p) => !notSold.has(p.sku)).map((p, i) => [
    p.sku,
    {
      variantIds: p.sku === "ARM-TWICE" ? [`gid://shopify/ProductVariant/${i}`, "gid://shopify/ProductVariant/999"] : [`gid://shopify/ProductVariant/${i}`],
      availability: p.sku === "ARM-DISC" ? "discontinued" : p.sku === "ARM-SPECIAL" ? "special_order" : null,
      availableForSale: p.sku !== "ARM-LONG-OUT",
      soldIn: { US: true },
      price: { US: 12.5 },
    } satisfies SaleInfo,
  ]),
);
const ask: Answers = { path: "device", device: { make: "Acme", model: "Radio 1" }, location: dash, drillingOk: false, market: "US" };
const kit: Candidate = {
  sku: "KIT-1",
  title: "Kit 1",
  source: "sold_as_kit",
  parts: [
    { sku: "HOLDER-B", title: "HOLDER-B", roles: ["holder"] },
    { sku: "ARM-B", title: "ARM-B", roles: ["arm"] },
    { sku: "BASE-B", title: "BASE-B", roles: ["base"] },
  ],
  lines: [{ sku: "KIT-1", variantId: "gid://shopify/ProductVariant/kit" }],
  labels: [],
  reasons: [],
  facts: { inStock: true, ramBestFit: false, price: null, isPoleKit: false, armLength: null },
};
const run = (partSku: string, over: Partial<SwapInput> = {}) =>
  otherOptions({ kit, partSku, catalog, sales, answers: ask, settings: DEFAULT_SETTINGS, rules: DEFAULT_RULES, pins: [{ id: "h", kitSku: "ARM-HIDDEN", action: "hide", device: null }], ...over });

describe("See other options", () => {
  test("arms: only arms that connect and are sold; in stock first, then the standard arm, then part number", () => {
    const r = run("ARM-B");
    expect(r.refused).toBeNull();
    expect(r.options.map((o) => o.sku)).toEqual(["ARM-MED", "ARM-LONG", "ARM-SPECIAL", "ARM-LONG-OUT"]);
    // Never: other ball size, no ball size, Legacy (hidden), not sold, hidden by staff, discontinued, linked twice, pole part.
    expect(r.found).toBe(4);
  });

  test("answers to staff's own questions hold for the changed kit: arm length, mounting method, ball size", () => {
    const skus = (part: string, ...kept: KeptDetail[]) => run(part, { kept }).options.map((o) => o.sku);
    expect(skus("ARM-B", { detail: "arm", values: ["long"] })).toEqual(["ARM-LONG", "ARM-LONG-OUT"]); // ARM-SPECIAL: no length given.
    expect(skus("ARM-B", { detail: "arm", values: ["short"] })).toEqual([]);
    expect(skus("BASE-B", { detail: "arm", values: ["short"] })).toEqual(skus("BASE-B")); // About the arm only.
    expect(skus("BASE-B")).toContain("BASE-OK");
    expect(skus("BASE-B", { detail: "mount", values: ["adhesive"] })).toEqual(skus("BASE-B"));
    expect(skus("BASE-B", { detail: "mount", values: ["suction cup"] })).toEqual([]);
    expect(skus("ARM-B", { detail: "ball", values: ["b"] })).toEqual(skus("ARM-B"));
    expect(skus("ARM-B", { detail: "ball", values: ["c"] })).toEqual(skus("ARM-B")); // Another part of the kit has it.
  });

  test("a base that is also a plate (many of RAM's are) keeps deciding how the kit mounts, unless another base does", () => {
    const both = { partTypes: ["Base", "Ball Adapter"] };
    const more = [...products, base("BOTH", both), base("BOTH-2", both), product("PLATE", { partTypes: ["Ball Adapter"], ballSize: "B" })];
    const parts = buildCatalog(more);
    const sold = new Map(more.map((p) => [p.sku, { variantIds: [p.sku], availability: null, availableForSale: true, soldIn: { US: true }, price: { US: 1 } } satisfies SaleInfo]));
    const part = (sku: string) => ({ sku, title: sku, roles: [...parts.parts.get(sku)!.roles] });
    const skus = (inKit: string[], kept?: KeptDetail[]) => run("BOTH", { catalog: parts, sales: sold, kit: { ...kit, parts: inKit.map(part) }, kept }).options.map((o) => o.sku);
    const adhesive: KeptDetail[] = [{ detail: "mount", values: ["adhesive"] }];
    expect(skus(["ARM-B", "BOTH"])).toEqual(["BOTH-2", "PLATE"]);
    expect(skus(["ARM-B", "BOTH"], adhesive)).toEqual(["BOTH-2"]);
    expect(skus(["ARM-B", "BOTH", "BASE-B"], adhesive)).toContain("PLATE");
  });

  test("the cart lines are the whole kit as parts, with the swapped part; labels cover every line", () => {
    const r = run("ARM-B");
    expect(r.options[0].lines.map((l) => l.sku)).toEqual(["HOLDER-B", "ARM-MED", "BASE-B"]);
    expect(r.options.find((o) => o.sku === "ARM-SPECIAL")!.labels).toEqual(["Special order"]);
    expect(r.options[0].reasons.map((x) => x.text)).toEqual([
      "Holder HOLDER-B and arm ARM-MED are both B ball size.",
      "Arm ARM-MED and base BASE-B are both B ball size.",
      "Replaces arm ARM-B; every join above is proven by a connection rule.",
    ]);
  });

  test("bases: must suit the location and the drilling answer", () => {
    expect(run("BASE-B").options.map((o) => o.sku)).toEqual(["BASE-OK"]);
    expect(run("BASE-B", { answers: { ...ask, drillingOk: true } }).options.map((o) => o.sku)).toEqual(["BASE-DRILL", "BASE-OK"]);
    expect(run("BASE-B").options[0].reasons[0].text).toBe("Base BASE-OK mounts on Car & Truck › Dashboard.");
  });

  test("holders: must list the shopper's device", () => {
    expect(run("HOLDER-B").options.map((o) => o.sku)).toEqual(["HOLDER-OK"]);
  });

  test("acceptance test 7: every part offered connects, by an enabled rule, to every part the original connected to", () => {
    for (const part of ["HOLDER-B", "ARM-B", "BASE-B"]) {
      const original = catalog.parts.get(part)!;
      const neighbours = kit.parts.filter((p) => p.sku !== part).map((p) => catalog.parts.get(p.sku)!).filter((n) => joinBetween(original, n, DEFAULT_RULES));
      expect(neighbours.length, part).toBeGreaterThan(0);
      for (const o of run(part).options) {
        for (const n of neighbours) expect(joinBetween(catalog.parts.get(o.sku)!, n, DEFAULT_RULES), `${o.sku} ↔ ${n.sku}`).not.toBeNull();
      }
    }
  });

  test("a connection rule switched off: nothing that needed it is offered", () => {
    const r = run("ARM-B", { rules: { ...DEFAULT_RULES, ball_size: false } });
    expect(r.refused?.code).toBe("join_not_proven");
  });

  test("pole kits can't be changed; cases and unknown parts aren't swapped", () => {
    expect(run("ARM-B", { kit: { ...kit, facts: { ...kit.facts, isPoleKit: true } } }).refused).toEqual({
      code: "pole_kit",
      text: "This kit can't be changed: RAM's data doesn't describe how its poles join.",
    });
    expect(run("ARM-NOT-IN-KIT").refused?.code).toBe("part_not_in_kit");
    const withCase: Candidate = { ...kit, parts: [...kit.parts, { sku: "CASE-1", title: "Case", roles: ["case"] }] };
    expect(run("CASE-1", { kit: withCase }).refused?.code).toBe("not_swappable");
  });

  test("a kit whose other parts aren't sold on their own can't be swapped", () => {
    const s = new Map(sales);
    s.delete("BASE-B");
    expect(run("ARM-B", { sales: s }).refused).toEqual({ code: "not_sold_as_parts", text: "This kit can only be bought as one product, so its parts can't be swapped." });
    const hiddenBase = run("ARM-B", { pins: [{ id: "h2", kitSku: "BASE-B", action: "hide", device: null }] });
    expect(hiddenBase.refused?.code).toBe("not_sold_as_parts");
  });

  test("at most 10, and the same order every time", () => {
    const many = Array.from({ length: 14 }, (_, i) => arm(`ARM-X${String(i).padStart(2, "0")}`));
    const cat = buildCatalog([...products, ...many]);
    const s = new Map(sales);
    many.forEach((p, i) => s.set(p.sku, { variantIds: [`gid://shopify/ProductVariant/x${i}`], availability: null, availableForSale: true, soldIn: { US: true } }));
    const a = run("ARM-B", { catalog: cat, sales: s });
    expect(a.options).toHaveLength(MAX_SWAPS);
    expect(a.found).toBe(18);
    expect(run("ARM-B", { catalog: cat, sales: s }).options.map((o) => o.sku)).toEqual(a.options.map((o) => o.sku));
  });

  test("a device-specific staff hide applies only to that device", () => {
    const pins = [{ id: "h", kitSku: "ARM-MED", action: "hide" as const, device: { make: "Acme", model: "Radio 9" } }];
    expect(run("ARM-B", { pins }).options.map((o) => o.sku)).toContain("ARM-MED");
  });
});
