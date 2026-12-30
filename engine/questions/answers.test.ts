import { describe, expect, test } from "vitest";
import type { CleanProduct } from "../../worker/import/normalise";
import { buildCatalog } from "../catalog";
import { DEFAULT_SETTINGS, type SaleInfo } from "../types";
import { adminAnswers, pageAnswers } from "./answers";
import { buildFactsList } from "./facts";
import { defaultFlow, type QuestionFlow } from "./flow";
import { nextStep } from "./next-step";

// MADE-UP data only.

function product(sku: string, over: Partial<CleanProduct> = {}): CleanProduct {
  return {
    sku, barcode: `bc-${sku}`, handle: sku, title: sku, isLegacy: false, productType: null, solutionType: "Components",
    partTypes: [], ballSize: null, ballSizeSource: null, armLength: null, holePatterns: [], mountMethods: [], drilling: "unknown",
    locations: [], deviceTypes: [], devices: [], vehicles: [], components: [], rawComponentCount: 0, partVariations: [], tags: [],
    ramBestTag: false, threeMonth: null, threeYear: null, ramPrice: null, warnings: [], ...over,
  };
}
const dev = (make: string, model: string, types: string[]) => ({ make, model, types, best: false, listed: true, sources: [] as never[] });
const loc = (area: string, spot: string | null) => ({ area, spot });
let n = 0;
const kit = (sku: string, over: Partial<CleanProduct>) =>
  product(sku, { solutionType: "Complete kits", components: [`P-${++n}`], mountMethods: ["Suction Cup"], drilling: "not_needed", ...over });

const products = [
  kit("K1", { devices: [dev("Acme", "Phone 11", ["Phone"])], locations: [loc("Car & Truck", "Windshield")] }),
  kit("K2", { devices: [dev("Acme", "Phone 11", ["Phone"])], locations: [loc("Boat", "Rail")] }),
  kit("K3", { devices: [dev("Acme", "Phone 12", ["Phone"])], locations: [loc("Car & Truck", "Dashboard"), loc("Boat", "Rail")] }),
  kit("K4", { devices: [dev("Bolt", "Tab 5", ["Tablet"])], locations: [loc("Boat", "Rail")] }),
  kit("K5", { devices: [dev("Acme", "Gizmo", [])], locations: [loc("Car & Truck", "Dashboard")] }),
];
const sale = (v: string): SaleInfo => ({ variantIds: [v], availability: null, availableForSale: true, soldIn: { US: true, CA: true }, price: { US: 10, CA: 12 } });
const facts = buildFactsList(buildCatalog(products), new Map(products.map((p) => [p.sku, sale(p.sku)])), DEFAULT_SETTINGS, [], "US");
const withAnswers = (questionId: string, change: (a: QuestionFlow["paths"][number]["questions"][number]["answers"]) => void): QuestionFlow => {
  const f = defaultFlow();
  change(f.paths.find((p) => p.id === "device")!.questions.find((q) => q.id === questionId)!.answers);
  return f;
};
const brief = (r: ReturnType<typeof adminAnswers>) => r!.answers.map((a) => `${a.label} (${a.kits})${a.pinned ? ` pin${a.pinned}` : ""}${a.hidden ? " hidden" : ""}${a.noKits ? " no-kits" : ""}`);

describe("every answer of one question, for the admin screen (made-up data)", () => {
  test("a short list: each answer with its kits, in the order shoppers see them", () => {
    const r = adminAnswers(defaultFlow(), "device", "where", facts)!;
    expect(r.question).toMatchObject({ id: "where", factName: "Where", list: "short", sort: "pinned_then_count", notSure: true });
    expect(r.items).toBe(5);
    expect(brief(r)).toEqual(["Boat (3)", "Car & Truck (3)"]);
    expect(r.answers.map((a) => a.id)).toEqual(["boat", "car-and-truck"]);
  });

  test("the counts are the shoppers' own: the first device-type screen agrees", () => {
    const flow = defaultFlow();
    flow.settings.stopAtKits = 0;
    const r = adminAnswers(flow, "device", "device_type", facts)!;
    const s = nextStep({ flow, path: "device", facts, chosen: [], enabledPaths: ["device"] });
    if (s.status !== "question") throw new Error("expected a question");
    expect(r.answers.map((a) => [a.id, a.label, a.kits])).toEqual(s.question.options.map((o) => [o.id, o.label, o.kits]));
    expect(r.answers.at(-1)).toMatchObject({ label: "Other devices (type not given by RAM)", noValue: true, kits: 1 });
  });

  test("staff wording, pins and hides are shown; a hide says how many kits only this answer reaches", () => {
    const f = withAnswers("where", (a) => {
      a.labels["Car & Truck"] = { en: "Car or truck" };
      a.pinned = ["Car & Truck"];
      a.hidden = ["Boat"];
    });
    const r = adminAnswers(f, "device", "where", facts)!;
    expect(brief(r)).toEqual(["Car or truck (3) pin1", "Boat (3) hidden"]);
    expect(r.answers[0]).toMatchObject({ ramValue: "Car & Truck", renamed: true });
    // Boat: K2, K3, K4. K3 is also under Car & Truck, so only K2 and K4 are reached through Boat alone.
    expect(r.answers.find((a) => a.ramValue === "Boat")!.onlyHere).toBe(2);
  });

  test('"only here" ignores answers that are hidden as well', () => {
    const f = withAnswers("where", (a) => (a.hidden = ["Boat", "Car & Truck"]));
    const r = adminAnswers(f, "device", "where", facts)!;
    expect(r.answers.find((a) => a.ramValue === "Boat")!.onlyHere).toBe(3);
    expect(r.answers.find((a) => a.ramValue === "Car & Truck")!.onlyHere).toBe(3);
  });

  test("values with no kits right now (in RAM's data or in staff settings) are listed last, greyed out", () => {
    const f = withAnswers("where", (a) => (a.hidden = ["Snowmobile"]));
    const r = adminAnswers(f, "device", "where", facts, ["Aircraft", "Boat", "car & truck"])!;
    expect(brief(r)).toEqual(["Boat (3)", "Car & Truck (3)", "Aircraft (0) no-kits", "Snowmobile (0) hidden no-kits"]); // no-kit answers: A–Z
    expect(r.answers.at(-1)).toMatchObject({ id: "", noKits: true });
  });

  test('a spelling counted as another ("same as") is not listed on its own', () => {
    const f = withAnswers("device_type", (a) => (a.sameAs = { Fishfinder: "Fish Finder" }));
    const r = adminAnswers(f, "device", "device_type", facts, ["Fishfinder", "Radio (Console)"])!;
    expect(r.answers.map((a) => a.label)).toEqual(["Phone", "Tablet", "Other devices (type not given by RAM)", "Radio (Console)"]);
    expect(r.sameAs).toEqual({ Fishfinder: "Fish Finder" });
  });

  test("a long list (Model): A–Z, with each model's make, searched and paged", () => {
    const r = adminAnswers(defaultFlow(), "device", "model", facts)!;
    expect(r.question.list).toBe("long");
    expect(r.answers.map((a) => `${a.label} [${a.context.join(", ")}] (${a.kits})`)).toEqual(["Gizmo [Acme] (1)", "Phone 11 [Acme] (2)", "Phone 12 [Acme] (1)", "Tab 5 [Bolt] (1)"]);
    expect(pageAnswers(r.answers, "phone", 0, 10)).toMatchObject({ total: 2 });
    expect(pageAnswers(r.answers, "bolt", 0, 10).answers.map((a) => a.label)).toEqual(["Tab 5"]);
    expect(pageAnswers(r.answers, "", 1, 2).answers.map((a) => a.label)).toEqual(["Phone 11", "Phone 12"]);
  });

  test("an unknown path or question gives null", () => {
    expect(adminAnswers(defaultFlow(), "device", "colour", facts)).toBeNull();
    expect(adminAnswers(defaultFlow(), "boat", "where", facts)).toBeNull();
  });

  test("an answer with a picture says so, and is still listed when it has no kits", () => {
    const pic = { id: "gid://shopify/MediaImage/1", url: "https://cdn.shopify.com/s/files/1/a.png" };
    const r = adminAnswers(withAnswers("where", (a) => (a.pictures = { boat: pic, Kayak: pic })), "device", "where", facts)!;
    expect(r.answers.map((a) => [a.ramValue, a.hasPicture, a.noKits])).toEqual(expect.arrayContaining([["Boat", true, false], ["Car & Truck", false, false], ["Kayak", true, true]]));
  });
});
