import { createReadStream, existsSync } from "node:fs";
import { Readable } from "node:stream";
import { describe, expect, test } from "vitest";
import { normaliseProduct, type CleanProduct } from "../worker/import/normalise";
import { readFeed } from "../worker/import/read-feed";
import { realExpected } from "../worker/test-support/real-expected";
import { buildCatalog, rolesFor } from "./catalog";

// MADE-UP parts and kits, except the last block (RAM's real file, local only).

function product(sku: string, over: Partial<CleanProduct> = {}): CleanProduct {
  return {
    sku,
    barcode: `bc-${sku}`,
    handle: sku,
    title: sku,
    isLegacy: false,
    productType: null,
    solutionType: "Components",
    partTypes: [],
    ballSize: null,
    ballSizeSource: null,
    armLength: null,
    holePatterns: [],
    mountMethods: [],
    drilling: "unknown",
    locations: [],
    deviceTypes: [],
    devices: [],
    vehicles: [],
    components: [],
    rawComponentCount: 0,
    partVariations: [],
    tags: [],
    ramBestTag: false,
    threeMonth: null,
    threeYear: null,
    ramPrice: null,
    warnings: [],
    ...over,
  };
}
const kit = (sku: string, components: string[], over: Partial<CleanProduct> = {}) => product(sku, { solutionType: "Complete kits", components, ...over });
const phone = { make: "Acme", model: "Phone 11", types: ["Phone"], best: false, listed: true, sources: ["device_make_model" as const] };

describe("roles", () => {
  test("RAM part types map to roles; a round plate is both plate and base", () => {
    expect(rolesFor("RAM-202U", "Components", ["Ball", "Adapter Plate", "Base"]).sort()).toEqual(["base", "plate"]);
    expect(rolesFor("RAM-201U", "Components", ["Socket Arm"])).toEqual(["arm"]);
    expect(rolesFor("RAM-HOL-X", "Holders", [])).toEqual(["holder"]);
    expect(rolesFor("RAM-VP-TBF12U", "Components", ["Lower Pole"])).toEqual(["lower_pole"]);
    expect(rolesFor("RAM-VP-SW1-8", "Components", ["Upper Pole"])).toEqual(["upper_pole"]);
  });

  test("a part with no usable type gets NO role (never guessed)", () => {
    expect(rolesFor("X-1", "Components", [])).toEqual([]);
    expect(rolesFor("X-2", "Components", ["Knob", "Hardware"])).toEqual([]);
    expect(rolesFor("X-3", "Components", ["Arm with Base"])).toEqual([]);
  });
});

describe("corrections", () => {
  const products = [product("ARM-1U", { partTypes: ["Socket Arm"], ballSize: "B" })];

  test("a correction replaces RAM's value and is marked; roles follow a corrected part type", () => {
    const c = buildCatalog(products, [
      { id: "c1", sku: "ARM-1U", field: "ballSize", value: "C" },
      { id: "c2", sku: "ARM-1U", field: "partTypes", value: ["Adapter Plate"] },
    ]);
    const p = c.parts.get("ARM-1U")!;
    expect(p.ballSize).toEqual({ value: "C", source: "correction", from: "c1" });
    expect(p.roles).toEqual(["plate"]);
  });

  test("undoing the correction (not passing it) brings RAM's value back", () => {
    expect(buildCatalog(products).parts.get("ARM-1U")!.ballSize).toEqual({ value: "B", source: "ram" });
  });

  test("corrections for an unknown SKU, or with the wrong shape, are ignored and reported", () => {
    const c = buildCatalog(products, [
      { id: "c3", sku: "NOPE-1U", field: "ballSize", value: "C" },
      { id: "c4", sku: "ARM-1U", field: "ballSize", value: "Z" },
      { id: "c5", sku: "ARM-1U", field: "drilling", value: "maybe" },
    ]);
    expect(c.ignoredCorrections.map((x) => x.id)).toEqual(["c3", "c4", "c5"]);
    expect(c.parts.get("ARM-1U")!.ballSize.value).toBe("B");
  });
});

describe("kits", () => {
  test("a kit inside a kit is opened into loose parts", () => {
    const c = buildCatalog([
      kit("BIG-KIT", ["SMALL-KIT", "HOLDER-1"]),
      kit("SMALL-KIT", ["BASE-1", "ARM-1"]),
      product("BASE-1"),
      product("ARM-1"),
      product("HOLDER-1", { solutionType: "Holders" }),
    ]);
    const k = c.kits.get("BIG-KIT")!;
    expect(k.leaves.sort()).toEqual(["ARM-1", "BASE-1", "HOLDER-1"]);
    expect(k.subKits).toEqual(["SMALL-KIT"]);
    expect(k.expansionProblems).toEqual([]);
  });

  test("a loop (A contains B contains A) is reported, not endless", () => {
    const c = buildCatalog([kit("KIT-A", ["KIT-B", "P-1"]), kit("KIT-B", ["KIT-A", "P-2"]), product("P-1"), product("P-2")]);
    const k = c.kits.get("KIT-A")!;
    expect(k.leaves.sort()).toEqual(["P-1", "P-2"]);
    expect(k.expansionProblems).toEqual(["Loop: KIT-A → KIT-B → KIT-A. KIT-A was not opened again."]);
  });

  test("a part missing from RAM's data is reported", () => {
    const k = buildCatalog([kit("KIT-1", ["GONE-1U"])]).kits.get("KIT-1")!;
    expect(k.expansionProblems).toEqual(["GONE-1U is listed as a part but isn't in RAM's data."]);
  });

  test("a kit with no location inherits its parts' locations, marked inherited", () => {
    const loc = { area: "Boat", spot: "Flat Surface" };
    const k = buildCatalog([kit("KIT-1", ["BASE-1", "ARM-1"]), product("BASE-1", { locations: [loc] }), product("ARM-1")]).kits.get("KIT-1")!;
    expect(k.locations).toEqual({ value: [loc], source: "inherited", from: ["BASE-1"] });
  });

  test("a kit's own location is kept (not inherited)", () => {
    const own = { area: "Car & Truck", spot: "Dashboard" };
    const k = buildCatalog([kit("KIT-1", ["BASE-1"], { locations: [own] }), product("BASE-1", { locations: [{ area: "Boat", spot: "Rail" }] })]).kits.get("KIT-1")!;
    expect(k.locations).toEqual({ value: [own], source: "ram" });
  });

  test("a kit with no device list takes its holder's, marked inherited", () => {
    const k = buildCatalog([kit("KIT-1", ["HOLDER-1", "ARM-1"]), product("HOLDER-1", { solutionType: "Holders", devices: [phone] }), product("ARM-1")]).kits.get("KIT-1")!;
    expect(k.devices).toEqual({ value: [phone], source: "inherited", from: ["HOLDER-1"] });
  });

  test("a pole kit is detected by its parts, without the word Tele-Pole", () => {
    const c = buildCatalog([
      kit("RAM-VB-195-SW3", ["RAM-VB-195", "RAM-VP-TBF12U", "RAM-VP-SW1-8", "RAM-234-7"], { title: "No-Drill Laptop Mount for F-150" }),
      product("RAM-VB-195", { partTypes: ["Base"] }),
      product("RAM-VP-TBF12U", { partTypes: ["Lower Pole"] }),
      product("RAM-VP-SW1-8", { partTypes: ["Upper Pole"] }),
      product("RAM-234-7", { solutionType: "Holders" }),
      kit("PHONE-KIT", ["RAM-VB-195"]),
    ]);
    expect(c.kits.get("RAM-VB-195-SW3")!.isPoleKit).toBe(true);
    expect(c.kits.get("PHONE-KIT")!.isPoleKit).toBe(false);
  });
});

// ---- RAM's real file (local only) ----
const realFile = process.env.RAM_FEED_FILE;
describe.skipIf(!realFile || !existsSync(realFile))("RAM's real feed (RAM_FEED_FILE)", () => {
  test(
    "kits with no location that can inherit one, pole kits (answers in the private file); no loops",
    async () => {
      const products: CleanProduct[] = [];
      await readFeed(Readable.toWeb(createReadStream(realFile!)) as ReadableStream<Uint8Array>, (raw) => {
        const n = normaliseProduct(raw);
        if (n.ok) products.push(n.product);
      });
      const c = buildCatalog(products);
      const kits = [...c.kits.values()];
      const noOwnLocation = kits.filter((k) => k.locations.source === "inherited" || k.locations.value.length === 0);
      const inherited = kits.filter((k) => k.locations.source === "inherited");
      const roleCounts: Record<string, number> = {};
      for (const p of c.parts.values()) for (const r of p.roles) roleCounts[r] = (roleCounts[r] ?? 0) + 1;
      console.log(
        `[real catalog] kits ${kits.length}; no own location ${noOwnLocation.length}, inherited ${inherited.length}; pole kits ${kits.filter((k) => k.isPoleKit).length}; ` +
          `devices inherited ${kits.filter((k) => k.devices.source === "inherited").length}; kits with problems ${kits.filter((k) => k.expansionProblems.length).length}; roles ${JSON.stringify(roleCounts)}`,
      );
      expect(kits).toHaveLength(realExpected("feed.kits"));
      expect(noOwnLocation).toHaveLength(realExpected("catalog.kitsNoOwnLocation"));
      expect(inherited).toHaveLength(realExpected("catalog.kitsInherited"));
      expect(kits.filter((k) => k.isPoleKit)).toHaveLength(realExpected("catalog.poleKits"));
      expect(kits.flatMap((k) => k.expansionProblems).filter((p) => p.startsWith("Loop"))).toEqual([]);
    },
    120_000,
  );
});
