import { describe, expect, test } from "vitest";
import type { CleanProduct } from "../worker/import/normalise";
import { buildCatalog } from "./catalog";
import { applyPinsHides, kitsUsingPart } from "./rank";
import type { Answers, Candidate, PinHide } from "./types";

// P.5 (approved by Nil, option A): hiding a part also hides every kit and
// Builder combination that uses it. MADE-UP data.

function product(sku: string, over: Partial<CleanProduct> = {}): CleanProduct {
  return {
    sku, barcode: `bc-${sku}`, handle: sku, title: sku, isLegacy: false, productType: null, solutionType: "Components",
    partTypes: [], ballSize: null, ballSizeSource: null, armLength: null, holePatterns: [], mountMethods: [], drilling: "unknown",
    locations: [], deviceTypes: [], devices: [], vehicles: [], components: [], rawComponentCount: 0, partVariations: [], tags: [],
    ramBestTag: false, threeMonth: null, threeYear: null, ramPrice: null, warnings: [], ...over,
  };
}
const kit = (sku: string, components: string[]) => product(sku, { solutionType: "Complete kits", components });
const candidate = (sku: string, partSkus: string[], source: Candidate["source"] = "sold_as_kit"): Candidate =>
  ({ sku, title: sku, source, parts: partSkus.map((s) => ({ sku: s, title: s, roles: [] })), lines: [], labels: [], reasons: [], facts: {} }) as unknown as Candidate;
const ask: Answers = { path: "device", device: { make: "Acme", model: "Phone 11" }, market: "US" };
const hide = (sku: string, device: PinHide["device"] = null): PinHide => ({ id: `h-${sku}`, kitSku: sku, action: "hide", device });

// SUB is a kit inside OUTER; BASE-1 sits two levels down in OUTER.
const catalog = buildCatalog([
  product("BASE-1"), product("BASE-2"), product("ARM-1"), product("HOLDER-1"),
  kit("SUB", ["BASE-1", "ARM-1"]),
  kit("OUTER", ["SUB", "HOLDER-1"]),
  kit("PLAIN", ["BASE-2", "ARM-1", "HOLDER-1"]),
]);
const fromCatalog = (sku: string) => candidate(sku, catalog.kits.get(sku)!.leaves);

describe("hiding a part (option A)", () => {
  test("kitsUsingPart counts every level of a kit, the way the Builder opens kits", () => {
    expect(catalog.kits.get("OUTER")!.leaves).toEqual(["BASE-1", "ARM-1", "HOLDER-1"]);
    expect(kitsUsingPart(catalog.kits.values(), "BASE-1")).toEqual(["OUTER", "SUB"]);
    expect(kitsUsingPart(catalog.kits.values(), "ARM-1")).toEqual(["OUTER", "PLAIN", "SUB"]);
    expect(kitsUsingPart(catalog.kits.values(), "BASE-2")).toEqual(["PLAIN"]);
    expect(kitsUsingPart(catalog.kits.values(), "NOT-USED")).toEqual([]);
  });

  test("the Builder hides exactly the kits kitsUsingPart lists, with the reason", () => {
    const all = ["OUTER", "PLAIN", "SUB"].map(fromCatalog);
    const r = applyPinsHides(all, [hide("BASE-1")], ask);
    expect(r.kept.map((c) => c.sku)).toEqual(["PLAIN"]);
    expect(r.hidden.map((h) => h.sku)).toEqual(kitsUsingPart(catalog.kits.values(), "BASE-1"));
    expect(r.hidden[0].reasons).toEqual([{ rule: "hidden_by_staff", text: "Hidden by staff: uses BASE-1, which is hidden." }]);
  });

  test("a combination the Builder puts together is hidden too when it uses a hidden part", () => {
    const built = candidate("HOLDER-1 + ARM-1 + BASE-2", ["HOLDER-1", "ARM-1", "BASE-2"], "assembled");
    const other = candidate("HOLDER-1 + ARM-1 + BASE-1", ["HOLDER-1", "ARM-1", "BASE-1"], "assembled");
    const r = applyPinsHides([built, other], [hide("BASE-2")], ask);
    expect(r.kept.map((c) => c.sku)).toEqual(["HOLDER-1 + ARM-1 + BASE-1"]);
    expect(r.hidden[0].reasons[0].text).toBe("Hidden by staff: uses BASE-2, which is hidden.");
  });

  test("a part hidden for one device only affects that device", () => {
    const all = ["OUTER", "PLAIN", "SUB"].map(fromCatalog);
    expect(applyPinsHides(all, [hide("ARM-1", { make: "Acme", model: "Other" })], ask).kept).toHaveLength(3);
    const r = applyPinsHides(all, [hide("ARM-1", { make: "acme", model: "phone 11" })], ask);
    expect(r.kept).toEqual([]);
    expect(r.hidden[0].reasons[0].text).toBe("Hidden by staff: uses ARM-1, which is hidden for the acme phone 11.");
  });

  test("two hidden parts in one kit give two reasons; a hidden kit still hides only itself", () => {
    const r = applyPinsHides([fromCatalog("PLAIN")], [hide("BASE-2"), hide("HOLDER-1")], ask);
    expect(r.hidden[0].reasons.map((x) => x.text)).toEqual(["Hidden by staff: uses BASE-2, which is hidden.", "Hidden by staff: uses HOLDER-1, which is hidden."]);
    const k = applyPinsHides(["OUTER", "PLAIN", "SUB"].map(fromCatalog), [hide("SUB")], ask);
    expect(k.kept.map((c) => c.sku)).toEqual(["OUTER", "PLAIN"]);
    expect(k.hidden).toEqual([{ sku: "SUB", title: "SUB", source: "sold_as_kit", reasons: [{ rule: "hidden_by_staff", text: "Hidden by staff." }] }]);
  });
});
