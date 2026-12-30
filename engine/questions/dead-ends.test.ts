import { describe, expect, test } from "vitest";
import type { CleanProduct } from "../../worker/import/normalise";
import { buildCatalog } from "../catalog";
import { DEFAULT_SETTINGS, type SaleInfo } from "../types";
import { checkDeadEnds } from "./dead-ends";
import { buildFactsList } from "./facts";
import { defaultFlow, type QuestionFlow } from "./flow";
import { nextStep, walkFlow, type ChosenAnswer } from "./next-step";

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
const veh = (make: string, model: string, yearFrom: number, yearTo: number) => ({ make, model, yearFrom, yearTo, kind: "car_truck" as const, best: false });
const loc = (area: string, spot: string | null) => ({ area, spot });
let n = 0;
const kit = (sku: string, over: Partial<CleanProduct>) =>
  product(sku, { solutionType: "Complete kits", components: [`P-${++n}`], mountMethods: ["Suction Cup"], drilling: "not_needed", ...over });
const products = [
  kit("K1", { devices: [dev("Acme", "Phone 11", ["Phone"])], locations: [loc("Car & Truck", "Windshield")] }),
  kit("K2", { devices: [dev("Acme", "Phone 11", ["Phone"])], locations: [loc("Boat", "Rail")], mountMethods: ["Drill-Down"], drilling: "required" }),
  kit("K3", { devices: [dev("Acme", "Phone 12", ["Phone"]), dev("Bolt", "Tab 5", ["Tablet"])], locations: [loc("Car & Truck", "Dashboard"), loc("Boat", "Rail")] }),
  kit("K4", { devices: [dev("Bolt", "Tab 5", ["Tablet"])], locations: [loc("Boat", "Rail")] }),
  kit("K5", { devices: [dev("Acme", "Gizmo", [])], locations: [loc("Car & Truck", "Dashboard")] }),
  kit("V1", { deviceTypes: ["Phone"], vehicles: [veh("Ford", "F-150", 2021, 2022)], locations: [loc("Car & Truck", "Dashboard")] }),
  kit("V2", { deviceTypes: ["Tablet"], vehicles: [veh("Ford", "F-150", 2022, 2023), veh("Kia", "Soul", 2022, 2022)], locations: [loc("Car & Truck", "Floor")] }),
  product("ARM-1", { partTypes: ["Socket Arm"], ballSize: "B", armLength: "Medium" }),
  product("BASE-1", { partTypes: ["Base"], ballSize: "B" }),
];
const sale = (v: string): SaleInfo => ({ variantIds: [v], availability: null, availableForSale: true, soldIn: { US: true, CA: true }, price: { US: 10, CA: 12 } });
const facts = buildFactsList(buildCatalog(products), new Map(products.map((p) => [p.sku, sale(p.sku)])), DEFAULT_SETTINGS, [], "US");
const ON = ["device", "vehicle"];
const flow0 = () => {
  const f = defaultFlow();
  f.settings.stopAtKits = 0;
  return f;
};
const answersOf = (f: QuestionFlow, path: string, id: string) => f.paths.find((p) => p.id === path)!.questions.find((q) => q.id === id)!;

describe("walking every answer (made-up data)", () => {
  test("the walk sees exactly the screens and results shoppers get, answer by answer", () => {
    for (const path of ["device", "vehicle", "component"]) {
      const f = flow0();
      // Shoppers: ask nextStep for every screen from the start.
      const shopper: string[] = [];
      const go = (chosen: ChosenAnswer[], trail: string[]) => {
        const s = nextStep({ flow: f, path, facts, chosen, enabledPaths: [path] });
        if (s.status === "error") throw new Error(s.message);
        const crumbs = s.breadcrumb.map((c) => `${c.questionTitle}: ${c.label}`);
        if (s.status === "results") return shopper.push(`R ${crumbs.join(" | ")} => ${s.kitSkus.join(",")}`);
        shopper.push(`Q ${crumbs.join(" | ")} ? ${s.question.title} [${s.question.options.filter((x) => x.kits > 0).length}] ${s.kitsLeft}`);
        for (const o of s.question.options.filter((x) => x.kits > 0)) go([...chosen, { question: s.question.id, option: o.id }], [...trail, o.label]);
      };
      go([], []);
      // The walk.
      const walked: string[] = [];
      const sum = walkFlow(f, path, facts, {
        screen: (e) => walked.push(`Q ${e.trail.join(" | ")} ? ${e.title} [${e.options}] ${e.kits}`),
        results: (e) => walked.push(`R ${e.trail.join(" | ")} => ${[...e.skus].sort().join(",")}`),
      })!;
      expect(walked).toEqual(shopper);
      expect(sum.screens + sum.results).toBe(shopper.length);
      expect(shopper.length).toBeGreaterThan(2);
    }
  });

  test("the published default list on made-up data has no dead ends", () => {
    const r = checkDeadEnds(defaultFlow(), facts, ON, { now: () => 0 });
    expect(r.ok).toBe(true);
    expect(r.findings).toEqual([]);
    expect(r.walks.map((w) => [w.path, w.on, w.truncated])).toEqual([
      ["device", true, false],
      ["vehicle", true, false],
      ["component", false, false],
    ]);
  });
});

describe("the dead-end check (made-up data)", () => {
  test("every place hidden and no Not sure: blocks, naming the question", () => {
    const f = flow0();
    const where = answersOf(f, "device", "where");
    where.answers.hidden = ["Car & Truck", "Boat"];
    where.notSure = false;
    const r = checkDeadEnds(f, facts, ON, { now: () => 0 });
    expect(r.ok).toBe(false);
    const b = r.findings.filter((x) => x.level === "blocker");
    expect(b[0]).toMatchObject({ path: "device", question: "where" });
    expect(b[0].text).toBe(
      '"Where will you mount it?" on the Device path: after "Select Device Type: Phone", "Select Make: Acme", "Select Make and Model of Your Device: Phone 11", "With case or without?: Without case", every answer with kits is hidden and there\'s no "Not sure / show all", so shoppers would skip it with 2 kits left. This happens in 4 places; this is the first.',
    );
  });

  test("every model of one make hidden: found only by walking (after choosing that make)", () => {
    const f = flow0();
    answersOf(f, "device", "model").answers.hidden = ["Tab 5"];
    const r = checkDeadEnds(f, facts, ON, { now: () => 0 });
    const b = r.findings.find((x) => x.level === "blocker")!;
    expect(b.question).toBe("model");
    expect(b.text).toContain('after "Select Device Type: Tablet", "Select Make: Bolt", every answer with kits is hidden');
  });

  test("the same problem on a path that's off is only a warning", () => {
    const f = flow0();
    answersOf(f, "device", "model").answers.hidden = ["Tab 5"];
    const r = checkDeadEnds(f, facts, ["vehicle"], { now: () => 0 });
    expect(r.ok).toBe(true);
    expect(r.findings.find((x) => x.question === "model")).toMatchObject({ level: "warning" });
    expect(r.findings.find((x) => x.question === "model")!.text).toContain("This path is off, so shoppers don't see it yet.");
  });

  test("warnings: kits only under a hidden answer, and wording for a value with no kits", () => {
    const f = flow0();
    const where = answersOf(f, "device", "where");
    where.answers.hidden = ["Boat"];
    where.answers.labels = { Snowmobile: { en: "Snow" } };
    const r = checkDeadEnds(f, facts, ON, { now: () => 0 });
    expect(r.ok).toBe(true);
    expect(r.findings.map((x) => x.text)).toEqual([
      'Hidden answer "Boat" in "Where will you mount it?" (Where) on the Device path: 2 kits are listed only under it. Shoppers can still reach them through "Not sure / show all".',
      '"Where will you mount it?" (Where) on the Device path has wording for "Snowmobile". No kit on this path has it right now.',
    ]);
  });

  test('"Drilling is OK" hidden: the warning says "Not sure" still leads to those kits', () => {
    const f = flow0();
    answersOf(f, "device", "drilling").answers.hidden = ["ok"];
    const r = checkDeadEnds(f, facts, ON);
    expect(r.ok).toBe(true);
    expect(r.findings.find((x) => x.question === "drilling")?.text).toMatch(/Shoppers can still reach (it|them) through "Not sure"\.$/);
  });

  test("a vehicle question borrowed after Laptop: the finding leads to the question staff can change", () => {
    const laptop = kit("L1", { deviceTypes: ["Laptop"], vehicles: [veh("Kia", "Soul", 2022, 2022)], locations: [loc("Car & Truck", "Floor")] });
    const list = buildFactsList(buildCatalog([...products, laptop]), new Map([...products, laptop].map((p) => [p.sku, sale(p.sku)])), DEFAULT_SETTINGS, [], "US");
    const f = flow0();
    const model = f.paths.find((p) => p.id === "vehicle")!.questions.find((q) => q.uses === "vehicle.model")!;
    model.answers.hidden = ["Soul"];
    const mine = checkDeadEnds(f, list, ON).findings.filter((x) => x.text.includes("on the Device path: after"));
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ level: "blocker", path: "vehicle", question: model.id });
    expect(mine[0].text).toContain("This question's answers are set on the Vehicle path.");
  });

  test("a walk that hits its limit blocks: not every answer was tried", () => {
    const r = checkDeadEnds(flow0(), facts, ON, { maxScreens: 1, now: () => 0 });
    expect(r.ok).toBe(false);
    expect(r.findings[0].text).toBe("The check stopped after 1 screens on the Device path, so not every answer was tried.");
  });

  test("a list the checker refuses is reported first, without walking", () => {
    const f = flow0();
    f.componentGroups[0].ramLabels = [];
    const r = checkDeadEnds(f, facts, ON, { now: () => 0 });
    expect(r.ok).toBe(false);
    expect(r.walks).toEqual([]);
    expect(r.findings[0].level).toBe("blocker");
  });
});

describe("Vehicle path: kits without a spot for the shopper's own kind of vehicle", () => {
  test("a warning says how many, only while Not sure / show all is off", () => {
    const more = [...products, kit("V3", { deviceTypes: ["Phone"], vehicles: [veh("Ford", "F-150", 2021, 2022)], locations: [loc("Boat", "Rail")] })];
    const facts3 = buildFactsList(buildCatalog(more), new Map(more.map((p) => [p.sku, sale(p.sku)])), DEFAULT_SETTINGS, [], "US");
    const texts = (notSure: boolean) => {
      const f = flow0();
      const q = answersOf(f, "vehicle", "spot");
      q.notSure = notSure;
      if (notSure) q.notSureLabel = { en: "Not sure / show all" };
      const report = checkDeadEnds(f, facts3, ON);
      expect(report.ok).toBe(true);
      return report.findings.filter((x) => x.path === "vehicle" && x.question === "spot").map((x) => `${x.level}: ${x.text}`);
    };
    expect(texts(true)).toEqual([]);
    expect(texts(false)).toEqual([
      'warning: "Select Exact Spot" on the Vehicle path doesn\'t offer "Not sure / show all". RAM gives 1 kit no spot for the shopper\'s kind of vehicle, so shoppers may not reach it.',
    ]);
  });
});
