import { createReadStream, existsSync, readFileSync } from "node:fs";
import { Readable } from "node:stream";
import { beforeAll, describe, expect, test } from "vitest";
import { normaliseProduct, type CleanProduct } from "../worker/import/normalise";
import { readFeed } from "../worker/import/read-feed";
import { gpsVariantsFromCsv } from "../worker/matching/gps-csv";
import { matchProducts } from "../worker/matching/match";
import { withAssembledKits, assembleKits } from "./assemble";
import { buildCatalog, type Catalog } from "./catalog";
import { DEFAULT_RULES, explainKitJoins, joinBetween } from "./rules";
import { selectCandidates } from "./select";
import { DEFAULT_SETTINGS, type Answers, type SaleInfo } from "./types";
import { realAcceptance, realExpected } from "../worker/test-support/real-expected";

// MADE-UP data first; acceptance tests B and F on the real files at the end.

function product(sku: string, over: Partial<CleanProduct> = {}): CleanProduct {
  return {
    sku, barcode: `bc-${sku}`, handle: sku, title: sku, isLegacy: false, productType: null, solutionType: "Components",
    partTypes: [], ballSize: null, ballSizeSource: null, armLength: null, holePatterns: [], mountMethods: [], drilling: "unknown",
    locations: [], deviceTypes: [], devices: [], vehicles: [], components: [], rawComponentCount: 0, partVariations: [], tags: [],
    ramBestTag: false, threeMonth: null, threeYear: null, ramPrice: null, warnings: [], ...over,
  };
}
const radio = { make: "Acme", model: "Radio 1", types: ["Radio (Console)"], best: false, listed: true, sources: [] as never[] };
const dash = { area: "Car & Truck", spot: "Dashboard" };
const holderB = product("HOLDER-B", { solutionType: "Holders", devices: [radio], ballSize: "B" });
const holderAmps = product("HOLDER-AMPS", { solutionType: "Holders", devices: [radio], holePatterns: ["AMPS 4-Hole"] });
const plateB = product("PLATE-B", { partTypes: ["Ball", "Adapter Plate"], ballSize: "B", holePatterns: ["AMPS 4-Hole"] });
const armB = product("ARM-B", { partTypes: ["Socket Arm"], ballSize: "B" });
const armC = product("ARM-C", { partTypes: ["Socket Arm"], ballSize: "C" });
const baseB = product("BASE-B", { partTypes: ["Ball", "Base"], ballSize: "B", locations: [dash], mountMethods: ["Adhesive"], drilling: "not_needed" });
const baseBDrill = product("BASE-B-DRILL", { partTypes: ["Base"], ballSize: "B", locations: [dash], mountMethods: ["Drill-Down"], drilling: "required" });
const armNoBall = product("ARM-X", { partTypes: ["Socket Arm"] });

const sold = (...skus: string[]) => new Map<string, SaleInfo>(skus.map((s, i) => [s, { variantIds: [`v${i}`], availability: null, availableForSale: true, soldIn: { US: true } }]));
const ask: Answers = { path: "device", device: { make: "Acme", model: "Radio 1" }, location: dash, drillingOk: false, market: "US" };
const keys = (r: { candidates: { parts: { sku: string }[] }[] }) => r.candidates.map((c) => c.parts.map((p) => p.sku).join(" > "));

describe("connection rules", () => {
  const cat = buildCatalog([holderB, holderAmps, plateB, armB, armC, baseB]);
  const p = (s: string) => cat.parts.get(s)!;

  test("same ball size joins arm and base; different sizes don't", () => {
    expect(joinBetween(p("ARM-B"), p("BASE-B"), DEFAULT_RULES)?.rule).toBe("ball_size");
    expect(joinBetween(p("ARM-C"), p("BASE-B"), DEFAULT_RULES)).toBeNull();
  });

  test("a holder joins a plate by a shared hole pattern; holder and base are never 'joined' directly", () => {
    expect(joinBetween(p("HOLDER-AMPS"), p("PLATE-B"), DEFAULT_RULES)?.text).toBe("Holder HOLDER-AMPS joins plate PLATE-B by the shared AMPS 4-Hole pattern.");
    expect(joinBetween(p("HOLDER-B"), p("BASE-B"), DEFAULT_RULES)).toBeNull();
  });

  test("a rule switched off no longer counts", () => {
    expect(joinBetween(p("ARM-B"), p("BASE-B"), { ...DEFAULT_RULES, ball_size: false })).toBeNull();
    expect(joinBetween(p("HOLDER-AMPS"), p("PLATE-B"), { ...DEFAULT_RULES, hole_pattern: false })).toBeNull();
  });
});

describe("assembled kits", () => {
  test("holder with its own ball → arm → base, every join proven", () => {
    const r = assembleKits(buildCatalog([holderB, armB, baseB]), sold("HOLDER-B", "ARM-B", "BASE-B"), ask, DEFAULT_SETTINGS, DEFAULT_RULES);
    expect(keys(r)).toEqual(["HOLDER-B > ARM-B > BASE-B"]);
    const c = r.candidates[0];
    expect(c).toMatchObject({ source: "assembled", labels: ["Assembled"], lines: [{ sku: "HOLDER-B" }, { sku: "ARM-B" }, { sku: "BASE-B" }] });
    expect(c.reasons.filter((x) => x.rule.startsWith("join:")).map((x) => x.text)).toEqual([
      "Holder HOLDER-B and arm ARM-B are both B ball size.",
      "Arm ARM-B and base BASE-B are both B ball size.",
    ]);
  });

  test("holder → plate by hole pattern → arm → base", () => {
    const r = assembleKits(buildCatalog([holderAmps, plateB, armB, baseB]), sold("HOLDER-AMPS", "PLATE-B", "ARM-B", "BASE-B"), ask, DEFAULT_SETTINGS, DEFAULT_RULES);
    expect(keys(r)).toEqual(["HOLDER-AMPS > PLATE-B > ARM-B > BASE-B"]);
  });

  test("a holder that lists its own plate joins through it", () => {
    const h = product("HOLDER-OWN", { solutionType: "Holders", devices: [radio], components: ["PLATE-B"] });
    const r = assembleKits(buildCatalog([h, { ...plateB, holePatterns: [] }, armB, baseB]), sold("HOLDER-OWN", "PLATE-B", "ARM-B", "BASE-B"), ask, DEFAULT_SETTINGS, DEFAULT_RULES);
    expect(keys(r)).toEqual(["HOLDER-OWN > PLATE-B > ARM-B > BASE-B"]);
    expect(r.candidates[0].reasons.map((x) => x.text)).toContain("Holder HOLDER-OWN lists PLATE-B as one of its own parts.");
  });

  test("a missing ball size or a size mismatch means NO kit (never guessed)", () => {
    expect(assembleKits(buildCatalog([holderB, armNoBall, baseB]), sold("HOLDER-B", "ARM-X", "BASE-B"), ask, DEFAULT_SETTINGS, DEFAULT_RULES).candidates).toEqual([]);
    expect(assembleKits(buildCatalog([holderB, armC, baseB]), sold("HOLDER-B", "ARM-C", "BASE-B"), ask, DEFAULT_SETTINGS, DEFAULT_RULES).candidates).toEqual([]);
  });

  test("a part GPS City doesn't sell is never used", () => {
    expect(assembleKits(buildCatalog([holderB, armB, baseB]), sold("HOLDER-B", "ARM-B"), ask, DEFAULT_SETTINGS, DEFAULT_RULES).candidates).toEqual([]);
  });

  test("the base must suit the location and the drilling answer", () => {
    const cat = buildCatalog([holderB, armB, baseB, baseBDrill]);
    const s = sold("HOLDER-B", "ARM-B", "BASE-B", "BASE-B-DRILL");
    expect(keys(assembleKits(cat, s, ask, DEFAULT_SETTINGS, DEFAULT_RULES))).toEqual(["HOLDER-B > ARM-B > BASE-B"]);
    expect(keys(assembleKits(cat, s, { ...ask, drillingOk: true }, DEFAULT_SETTINGS, DEFAULT_RULES))).toEqual(["HOLDER-B > ARM-B > BASE-B", "HOLDER-B > ARM-B > BASE-B-DRILL"]);
    expect(assembleKits(cat, s, { ...ask, location: { area: "Boat", spot: null } }, DEFAULT_SETTINGS, DEFAULT_RULES).candidates).toEqual([]);
  });

  test("pole parts are never used to assemble", () => {
    const pole = product("RAM-VP-X", { partTypes: ["Base"], ballSize: "B", locations: [dash], mountMethods: ["Adhesive"], drilling: "not_needed" });
    expect(keys(assembleKits(buildCatalog([holderB, armB, pole]), sold("HOLDER-B", "ARM-B", "RAM-VP-X"), ask, DEFAULT_SETTINGS, DEFAULT_RULES))).toEqual([]);
  });

  test("tester only: the Kit tester sees assembled kits, shoppers don't; never added when RAM's kits already give 3", () => {
    const cat = buildCatalog([holderB, armB, baseB]);
    const s = sold("HOLDER-B", "ARM-B", "BASE-B");
    const base = selectCandidates(cat, s, ask, DEFAULT_SETTINGS);
    expect(withAssembledKits(base, cat, s, ask, DEFAULT_SETTINGS, DEFAULT_RULES, "shopper").eligible).toEqual([]);
    const tester = withAssembledKits(base, cat, s, ask, DEFAULT_SETTINGS, DEFAULT_RULES, "tester");
    expect(tester.eligible).toHaveLength(1);
    expect(tester.notes).toContain("Assembled kits are shown in the Kit tester only, until GPS City approves the connection rules.");
    expect(withAssembledKits(base, cat, s, ask, { ...DEFAULT_SETTINGS, assembledKits: "live" }, DEFAULT_RULES, "shopper").eligible).toHaveLength(1);
    const full = { ...base, eligible: [1, 2, 3].map(() => tester.eligible[0]) };
    expect(withAssembledKits(full, cat, s, ask, DEFAULT_SETTINGS, DEFAULT_RULES, "tester").eligible).toHaveLength(3);
  });
});

// ---- Acceptance tests B and F on the real files (local only) ----
const ramFile = process.env.RAM_FEED_FILE;
const gpsFile = process.env.GPS_PRODUCTS_FILE;
describe.skipIf(!ramFile || !existsSync(ramFile) || !gpsFile || !existsSync(gpsFile))("acceptance B and F (RAM_FEED_FILE + GPS_PRODUCTS_FILE)", () => {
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
      sales.set(sku, { variantIds: list.map((x) => x.variant.variantId), availability: availability as SaleInfo["availability"], availableForSale: null });
    }
  }, 120_000);

  test("B: the brief's laptop on a pole → its kit; the holder joins by hole pattern, not ball size (answers in the private file)", () => {
    const B = realAcceptance<{ kit: string; parts: string[]; holder: string; holderJoinText: string }>("B");
    const r = selectCandidates(catalog, sales, B.answers, DEFAULT_SETTINGS);
    const kit = r.eligible.find((c) => c.sku === B.kit);
    expect(kit?.parts.map((p) => p.sku).sort()).toEqual(B.parts);
    const joins = kit!.reasons.filter((x) => x.rule.startsWith("join:"));
    console.log("[B]", joins.map((j) => j.text).join(" | "));
    const holderJoins = joins.filter((j) => j.text.includes(`${B.holder} `));
    expect(holderJoins.map((j) => j.rule)).toEqual(["join:hole_pattern"]);
    expect(holderJoins[0].text).toBe(B.holderJoinText);
    expect(joins.some((j) => j.rule === "join:not_described")).toBe(false);
  });

  test("F: no RAM kit lists any console radio; any assembled kit has every join proven and every part sold", () => {
    const radios = new Map<string, { make: string; model: string }>();
    const radioType = realExpected<string>("feed.consoleRadioType");
    for (const p of catalog.parts.values()) for (const d of p.devices.value) if (d.types.includes(radioType)) radios.set(`${d.make}|${d.model}`, { make: d.make, model: d.model });
    expect(radios.size).toBe(realExpected("feed.consoleRadios"));
    let withAssembled = 0;
    let assembledTotal = 0;
    for (const device of radios.values()) {
      const a: Answers = { path: "device", device, market: "US" };
      const base = selectCandidates(catalog, sales, a, DEFAULT_SETTINGS);
      expect(base.eligible.filter((c) => c.source !== "assembled")).toEqual([]);
      const r = withAssembledKits(base, catalog, sales, a, DEFAULT_SETTINGS, DEFAULT_RULES, "tester");
      if (r.eligible.length) withAssembled++;
      for (const c of r.eligible) {
        assembledTotal++;
        expect(c.source).toBe("assembled");
        expect(c.reasons.filter((x) => x.rule.startsWith("join:")).length).toBe(c.parts.length - 1);
        for (const l of c.lines) expect(sales.get(l.sku)?.variantIds.length).toBe(1);
      }
      // Shoppers never see assembled kits while they're tester-only.
      expect(withAssembledKits(base, catalog, sales, a, DEFAULT_SETTINGS, DEFAULT_RULES, "shopper").eligible).toEqual([]);
    }
    console.log(`[F] ${radios.size} console radios: RAM kits 0; ${withAssembled} radios have assembled options in the Kit tester (${assembledTotal} assembled kits)`);
  });

  test("explanations for every eligible RAM kit never invent a holder–base join", () => {
    for (const kit of catalog.kits.values()) {
      for (const r of explainKitJoins(kit, catalog, DEFAULT_RULES)) expect(r.text).not.toMatch(/^Holder \S+ and base /);
    }
  });
});
