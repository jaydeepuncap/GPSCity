import { describe, expect, test } from "vitest";
import type { CleanProduct } from "../../worker/import/normalise";
import { buildCatalog } from "../catalog";
import { DEFAULT_SETTINGS, type SaleInfo } from "../types";
import { conditionText } from "./conditions";
import { checkDeadEnds } from "./dead-ends";
import { buildFactsList } from "./facts";
import { changeSummary } from "./flow-diff";
import { NO_TYPE, NOT_SURE, checkFlow, defaultFlow, type AskCondition, type QuestionFlow } from "./flow";
import { nextStep, questionOrder, walkFlow, type ChosenAnswer, type StepResult } from "./next-step";

// Staff conditions: "skip when…" and "ask only when…" (approved 1 Jan 2027). MADE-UP data only.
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
const drill = { mountMethods: ["Drill-Down"], drilling: "required" as const };
let n = 0;
const kit = (sku: string, over: Partial<CleanProduct>) => product(sku, { solutionType: "Complete kits", components: [`P-${++n}`], mountMethods: ["Suction Cup"], drilling: "not_needed", ...over });
const PHONE = dev("Acme", "Phone 1", ["Phone"]);
const TABLET = dev("Acme", "Tab 1", ["Tablet"]);
const build = (products: CleanProduct[]) => {
  const sale = (v: string): SaleInfo => ({ variantIds: [v], availability: null, availableForSale: true, soldIn: { US: true, CA: true }, price: { US: 10, CA: 12 } });
  return buildFactsList(buildCatalog(products), new Map(products.map((p) => [p.sku, sale(p.sku)])), DEFAULT_SETTINGS, [], "US");
};
const products = [
  kit("C1", { devices: [PHONE, TABLET], locations: [loc("Car & Truck", "Dashboard")] }),
  kit("C2", { devices: [PHONE, TABLET], locations: [loc("Car & Truck", "Windshield")], ...drill }),
  kit("B1", { devices: [PHONE, TABLET], locations: [loc("Boat", "Rail")] }),
  kit("B2", { devices: [PHONE, TABLET], locations: [loc("Boat", "Console")], ...drill }),
  kit("K1", { devices: [PHONE], locations: [loc("Kayak", "Rail")] }),
  kit("K2", { devices: [PHONE], locations: [loc("Kayak", "Track")], ...drill }),
  kit("N1", { devices: [dev("Zed", "Gizmo", [])], locations: [loc("Boat", "Rail")] }),
  kit("N2", { devices: [dev("Zed", "Gizmo", [])], locations: [loc("Car & Truck", "Dashboard")], ...drill }),
  kit("L1", { deviceTypes: ["Laptop"], vehicles: [veh("Ford", "F-150", 2020, 2022)], locations: [loc("Car & Truck", "Floor")], ...drill }),
  kit("L2", { deviceTypes: ["Laptop"], vehicles: [veh("Ford", "F-150", 2020, 2022)], locations: [loc("Car & Truck", "Dashboard")] }),
  kit("V1", { deviceTypes: ["Phone"], vehicles: [veh("Ford", "F-150", 2020, 2022)], locations: [loc("Car & Truck", "Dashboard")] }),
  kit("V2", { deviceTypes: ["Phone"], vehicles: [veh("Ford", "F-150", 2020, 2022)], locations: [loc("Car & Truck", "Floor")], ...drill }),
];
const facts = build(products);

const pathOf = (f: QuestionFlow, id = "device") => f.paths.find((p) => p.id === id)!;
const qOf = (f: QuestionFlow, id: string, path = "device") => pathOf(f, path).questions.find((q) => q.id === id)!;
type Conditions = Record<string, AskCondition>;
function flowWith(conditions: Conditions, path = "device", change?: (f: QuestionFlow) => void): QuestionFlow {
  const f = defaultFlow();
  f.settings.stopAtKits = 0;
  for (const [id, c] of Object.entries(conditions)) qOf(f, id, path).when = c;
  change?.(f);
  const checked = checkFlow(f);
  if (!checked.ok) throw new Error(checked.problems.join(" "));
  return f;
}
const skip = (...lines: AskCondition["lines"]): AskCondition => ({ mode: "skip", lines });
const only = (...lines: AskCondition["lines"]): AskCondition => ({ mode: "only", lines });
const is = (question: string, ...answers: string[]) => ({ question, answers });
const step = (f: QuestionFlow, answers: Array<[string, string]>, path = "device", list = facts): StepResult =>
  nextStep({ flow: f, path, facts: list, enabledPaths: ["device", "vehicle"], chosen: answers.map(([question, option]) => ({ question, option })) });
/** The question asked next, or "results". */
const next = (s: StepResult) => (s.status === "question" ? s.question.id : s.status === "error" ? `error: ${s.code}` : "results");
const PH: Array<[string, string]> = [["device_type", "phone"]];
const problems = (f: unknown) => {
  const r = checkFlow(f);
  return r.ok ? [] : r.problems;
};

describe("skip when…", () => {
  const f = flowWith({ spot: skip([is("where", "Boat", "Kayak")]) });
  test("skips the question for those answers only, and keeps every kit", () => {
    const boat = step(f, [...PH, ["where", "boat"]]);
    expect(next(boat)).toBe("drilling");
    expect(boat.status !== "error" && boat.kitSkus).toEqual(["B1", "B2"]);
    expect(next(step(f, [...PH, ["where", "kayak"]]))).toBe("drilling");
    expect(next(step(f, [...PH, ["where", "car-and-truck"]]))).toBe("spot");
  });
  test("the trail says which condition skipped it", () => {
    const s = step(f, [...PH, ["where", "boat"]]);
    expect(s.status !== "error" && s.trail.find((t) => t.question === "spot")).toMatchObject({ outcome: "skipped", byCondition: true, reason: "Your condition: skipped when Where is Boat or Kayak." });
  });
  test('"Not sure" is an answer a condition can name; otherwise it isn\'t one of the others', () => {
    expect(next(step(f, [...PH, ["where", NOT_SURE]]))).toBe("spot");
    expect(next(step(flowWith({ spot: skip([is("where", NOT_SURE)]) }), [...PH, ["where", NOT_SURE]]))).toBe("drilling");
  });
  test("an old link with an answer to a skipped question still works: that answer is left out", () => {
    const s = step(f, [...PH, ["where", "boat"], ["spot", "boat--rail"], ["drilling", "ok"]]);
    expect(s).toMatchObject({ status: "results", unused: [{ question: "spot" }] });
    expect(s.status !== "error" && s.breadcrumb.filter((x) => !x.automatic).map((x) => x.question)).toEqual(["device_type", "where", "drilling"]);
  });
  test("Go Back drops the last answer the shopper gave, not the skipped question", () => {
    const s = step(f, [...PH, ["where", "boat"], ["drilling", "ok"]]);
    expect(s.status !== "error" && s.back).toEqual([{ question: "device_type", option: "phone" }, { question: "where", option: "boat" }]);
  });
});

describe("ask only when…, and / or", () => {
  test("asked for those answers, skipped for the rest", () => {
    const f = flowWith({ spot: only([is("where", "Car & Truck")]) });
    expect(next(step(f, [...PH, ["where", "car-and-truck"]]))).toBe("spot");
    expect(next(step(f, [...PH, ["where", "boat"]]))).toBe("drilling");
  });
  test("every part of a case must be true; any case is enough", () => {
    const f = flowWith({ drilling: skip([is("device_type", "Phone"), is("where", "Boat")], [is("where", "Car & Truck")]) });
    const go = (type: string, where: string) => next(step(f, [["device_type", type], ["where", where], ["spot", NOT_SURE]]));
    expect(go("phone", "boat")).toBe("results");
    expect(go("tablet", "boat")).toBe("drilling");
    expect(go("tablet", "car-and-truck")).toBe("results");
    expect(go("phone", "kayak")).toBe("drilling");
  });
  test("an answer selected automatically counts as an answer", () => {
    const one = build([kit("A1", { devices: [PHONE], locations: [loc("Boat", "Rail")] }), kit("A2", { devices: [PHONE], locations: [loc("Boat", "Console")], ...drill }), kit("A3", { devices: [PHONE], locations: [loc("Boat", "Console")] })]);
    const s = step(flowWith({ spot: skip([is("where", "Boat")]) }), [], "device", one);
    expect(s.status !== "error" && s.breadcrumb.find((c) => c.question === "where")).toMatchObject({ automatic: true, label: "Boat" });
    expect(next(s)).toBe("drilling");
  });
});

describe("not known always ends in asking", () => {
  // "Where" is skipped for phones, so a condition on it can't be decided for them.
  for (const mode of ["skip", "only"] as const) {
    test(`the earlier question wasn't asked (${mode})`, () => {
      const f = flowWith({ where: skip([is("device_type", "Phone")]), drilling: { mode, lines: [[is("where", "Boat")]] } });
      expect(next(step(f, [...PH, ["spot", NOT_SURE]]))).toBe("drilling");
    });
    test(`no kit on offer has the answer any more (${mode})`, () => {
      const f = flowWith({ spot: { mode, lines: [[is("where", "Snowmobile")]] } });
      expect(next(step(f, [...PH, ["where", "car-and-truck"]]))).toBe("spot");
    });
  }
  test("an answer that is gone doesn't stop the others from working", () => {
    const f = flowWith({ spot: only([is("where", "Snowmobile", "Car & Truck")]) });
    expect(next(step(f, [...PH, ["where", "car-and-truck"]]))).toBe("spot");
    expect(next(step(f, [...PH, ["where", "boat"]]))).toBe("drilling");
  });
  test("a case that is surely not met is not met, whatever its other part", () => {
    const f = flowWith({ where: skip([is("device_type", "Phone")]), drilling: only([is("where", "Boat"), is("device_type", "Tablet")]) });
    expect(next(step(f, [...PH, ["spot", NOT_SURE]]))).toBe("results");
  });
});

describe("which answer is meant", () => {
  test("a spot is its place and its name: Rail on a boat isn't Rail on a kayak", () => {
    const f = flowWith({ drilling: skip([is("spot", "Boat>Console")]) });
    expect(next(step(f, [...PH, ["where", "boat"], ["spot", "boat--console"]]))).toBe("results");
    const g = flowWith({ drilling: skip([is("spot", "Kayak>Track")]) });
    expect(next(step(g, [...PH, ["where", "boat"], ["spot", "boat--console"]]))).toBe("drilling");
    expect(next(step(g, [...PH, ["where", "kayak"], ["spot", "kayak--track"]]))).toBe("results");
  });
  test("devices with no type, other spellings and capitals", () => {
    const f = flowWith({ where: skip([is("device_type", NO_TYPE)]) });
    expect(next(step(f, [["device_type", "no-type"]]))).toBe("spot");
    const g = flowWith({ spot: skip([is("where", " BOAT ")]) });
    expect(next(step(g, [...PH, ["where", "boat"]]))).toBe("drilling");
    const h = flowWith({ spot: skip([is("where", "Vessel")]) }, "device", (x) => (qOf(x, "where").answers.sameAs = { Vessel: "Boat" }));
    expect(next(step(h, [...PH, ["where", "boat"]]))).toBe("drilling");
  });
  test("Laptop, whose next questions are the vehicle's, works in a condition too", () => {
    const f = flowWith({ where: skip([is("device_type", "Laptop")]), spot: skip([is("device_type", "Laptop")]) });
    const s = step(f, [["device_type", "laptop"], ["vehicle_year", "2021"], ["vehicle_make", "ford"], ["vehicle_model", "f-150"]]);
    expect(next(s)).toBe("drilling");
    expect(s.status !== "error" && s.trail.filter((t) => t.byCondition).map((t) => t.question)).toEqual(["where", "spot"]);
  });
  test("the Vehicle path: its device type can be skipped, and used", () => {
    const car: Array<[string, string]> = [["year", "2021"], ["model", "f-150"]]; // the only make is picked automatically
    const f = flowWith({ spot: skip([is("device_type", "Phone")]) }, "vehicle");
    expect(next(step(f, [...car, ["device_type", "phone"]], "vehicle"))).toBe("drilling");
    expect(next(step(f, [...car, ["device_type", "laptop"]], "vehicle"))).toBe("spot");
  });
});

describe("with few kits left (stop early)", () => {
  test("a condition still decides drilling", () => {
    const stop3 = (f: QuestionFlow) => void (f.settings.stopAtKits = 3);
    const at: Array<[string, string]> = [...PH, ["where", "boat"]];
    expect(next(step(flowWith({}, "device", stop3), at))).toBe("drilling");
    expect(next(step(flowWith({ drilling: skip([is("where", "Boat")]) }, "device", stop3), at))).toBe("results");
    expect(next(step(flowWith({ drilling: skip([is("where", "Kayak")]) }, "device", stop3), at))).toBe("drilling");
  });
});

describe("the same facts used for two lists (published and draft)", () => {
  test("a condition is judged by its own list's settings, not the one before", () => {
    const phone: Array<[string, string]> = [...PH, ["where", "boat"], ["spot", "boat--console"]];
    const renamed = flowWith({ drilling: skip([is("spot", "Vessel>Console")]) }, "device", (x) => (qOf(x, "where").answers.sameAs = { Vessel: "Boat", Kayak: "Boat" }));
    const noType = flowWith({ spot: only([is("device_type", NO_TYPE)]) }, "device", (x) => delete qOf(x, "device_type").answers.noValueOption);
    for (const warm of [false, true]) {
      const list = build(products);
      if (warm) step(flowWith({ drilling: skip([is("spot", "Boat>Console"), is("device_type", NO_TYPE)]) }), PH, "device", list);
      expect(next(step(renamed, phone, "device", list)), `warm: ${warm}`).toBe("results");
      expect(next(step(noType, [...PH, ["where", "boat"]], "device", list)), `warm: ${warm}`).toBe("spot");
    }
  });
});

describe("the checker", () => {
  const list = (c: Conditions, change?: (f: QuestionFlow) => void) => {
    const f = defaultFlow();
    for (const [id, x] of Object.entries(c)) qOf(f, id).when = x;
    change?.(f);
    return f;
  };
  test("a list without conditions is unchanged, and one with conditions passes", () => {
    expect(JSON.stringify(defaultFlow())).not.toContain('"when"');
    expect(problems(list({ spot: skip([is("where", "Boat")]) }))).toEqual([]);
  });
  test("an answer RAM doesn't have now is NOT a problem: an import can't break the published list", () => {
    expect(problems(list({ spot: only([is("where", "Snowmobile")]) }))).toEqual([]);
  });
  test("a question a condition uses can't move after it or be hidden", () => {
    const moved = list({ drilling: skip([is("where", "Boat")]) }, (f) => {
      const qs = pathOf(f).questions;
      qs.splice(qs.findIndex((q) => q.id === "where"), 0, qs.pop()!);
    });
    expect(problems(moved)).toEqual(['Device path: "Drilling OK?" has a condition that uses "Where", so "Where" must come before it. Change that condition first.']);
    expect(problems(list({ spot: skip([is("where", "Boat")]) }, (f) => (qOf(f, "where").shown = false)))).toEqual(['Device path: "Exact spot" has a condition that uses "Where", so "Where" can\'t be hidden. Change that condition first.']);
  });
  test("locked questions, long lists, itself and unknown questions are refused", () => {
    expect(problems(list({ model: skip([is("device_type", "Phone")]) }))).toEqual(['Device path: "Model" is locked, so it can\'t have a condition.']);
    expect(problems(list({ where: skip([is("make", "Acme")]) })).join()).toContain("a long list that changes with every import");
    expect(problems(list({ where: skip([is("where", "Boat")]) })).join()).toContain("must come before it");
    expect(problems(list({ where: skip([is("colour", "Red")]) })).join()).toContain("isn't on this path");
  });
  test("broken conditions are refused in plain English", () => {
    const bad = (when: unknown) => problems(list({}, (f) => ((qOf(f, "spot") as unknown as { when: unknown }).when = when)));
    expect(bad({ mode: "goto", lines: [[is("where", "Boat")]] }).join()).toContain('must be "skip when" or "ask only when"');
    for (const when of [null, {}, { mode: "skip", lines: [] }, { mode: "skip", lines: [[]] }, { mode: "skip", lines: [[is("where")]] }, { mode: "skip", lines: [[{ question: "where" }]] }, { mode: "skip", lines: [["where"]] }, { mode: "skip", lines: [[is("where", "Boat"), is("where", "Kayak")]] }, { mode: "skip", lines: [[is("where", "Boat")]], extra: 1 }]) {
      expect(bad(when).length, JSON.stringify(when)).toBeGreaterThan(0);
    }
    const four = Array.from({ length: 4 }, () => [is("where", "Boat")]);
    expect(bad({ mode: "skip", lines: four }).join()).toContain("at most 3 cases");
    expect(problems(list({ drilling: skip([is("spot", "Rail")]) })).join()).toContain("needs its place too");
    expect(problems(list({ where: skip([is("case", "maybe")]) })).join()).toContain("isn't an answer to");
  });
});

describe("in plain words", () => {
  test("staff wording, spots with their place, and and / or", () => {
    const f = flowWith({ drilling: skip([is("where", "Boat", "Kayak", NOT_SURE), is("device_type", NO_TYPE)], [is("spot", "Boat>Rail")]) }, "device", (x) => (qOf(x, "where").answers.labels = { Boat: { en: "Boats & yachts" } }));
    expect(conditionText(f, pathOf(f), qOf(f, "drilling"))).toBe(
      "skipped when Where is Boats & yachts, Kayak or Not sure and Device type is Other devices (type not given by RAM); or when Exact spot is Rail (Boats & yachts)",
    );
    expect(conditionText(f, pathOf(f), qOf(f, "spot"))).toBeNull();
  });
  test("History: added, changed and removed conditions each give a line, so they can be published on their own", () => {
    const a = flowWith({});
    const b = flowWith({ spot: skip([is("where", "Boat")]) });
    const c = flowWith({ spot: only([is("where", "Boat")]) });
    expect(changeSummary(a, b)).toBe('"Select Exact Spot" is now skipped when Where is Boat (Device path)');
    expect(changeSummary(b, c)).toBe('"Select Exact Spot" is now asked only when Where is Boat (Device path)');
    expect(changeSummary(c, a)).toBe('"Select Exact Spot" no longer has a condition (Device path)');
    expect(changeSummary(b, flowWith({ spot: skip([is("where", "Boat")]) }))).toBe("");
  });
});

describe("the dead-end check", () => {
  const check = (f: QuestionFlow) => checkDeadEnds(f, facts, ["device", "vehicle"], { now: () => 0 });
  const about = (f: QuestionFlow) => check(f).findings.map((x) => `${x.level} ${x.path}/${x.question}: ${x.text}`);

  test("the walk sees exactly the screens shoppers get, with conditions of every kind", () => {
    const flows = [
      flowWith({ spot: skip([is("where", "Boat", NOT_SURE)]), drilling: skip([is("device_type", "Phone"), is("where", "Kayak")], [is("spot", "Car & Truck>Dashboard")]) }),
      flowWith({ where: only([is("device_type", "Phone")]), spot: only([is("where", "Boat")]) }),
      flowWith({ where: skip([is("device_type", "Laptop", NO_TYPE)]), drilling: only([is("where", "Boat")]) }, "device", (f) => (f.settings.stopAtKits = 3)),
    ];
    for (const f of flows) {
      const shopper: string[] = [];
      const go = (chosen: ChosenAnswer[]) => {
        const s = nextStep({ flow: f, path: "device", facts, chosen, enabledPaths: ["device"] });
        if (s.status === "error") throw new Error(s.message);
        const crumbs = s.breadcrumb.map((c) => `${c.questionTitle}: ${c.label}`).join(" | ");
        expect(s.kitsLeft).toBeGreaterThan(0);
        if (s.status === "results") return void shopper.push(`R ${crumbs} => ${s.kitSkus.join(",")}`);
        shopper.push(`Q ${crumbs} ? ${s.question.title}`);
        for (const o of s.question.options.filter((x) => x.kits > 0)) go([...chosen, { question: s.question.id, option: o.id }]);
      };
      go([]);
      const walked: string[] = [];
      walkFlow(f, "device", facts, { screen: (e) => walked.push(`Q ${e.trail.join(" | ")} ? ${e.title}`), results: (e) => walked.push(`R ${e.trail.join(" | ")} => ${[...e.skus].sort().join(",")}`) });
      expect(walked).toEqual(shopper);
      expect(shopper.length).toBeGreaterThan(10);
    }
  });
  test("says what each condition does", () => {
    const r = check(flowWith({ spot: skip([is("where", "Boat")]) }));
    expect(r.ok).toBe(true);
    expect(r.conditions).toHaveLength(1);
    expect(r.conditions![0]).toMatchObject({ path: "device", question: "spot", text: "skipped when Where is Boat" });
    expect(r.conditions![0].times).toBeGreaterThan(0);
    expect(r.conditions![0].first!.trail.at(-1)).toBe("Where will you mount it?: Boat");
    expect(r.conditions![0].first!.kits).toBeGreaterThan(0);
    expect(r.findings).toEqual([]);
  });
  test("warns about a condition that does nothing, one that skips everyone, and answers that are gone", () => {
    expect(about(flowWith({ spot: skip([is("where", "Snowmobile")]) })).join("\n")).toMatch(/condition on "Snowmobile"\. No kit on offer has it right now[\s\S]*never skips it, so it changes nothing/);
    expect(about(flowWith({ where: only([is("device_type", "Laptop")]), spot: skip([is("device_type", "Phone", "Tablet", "Laptop", NO_TYPE)]) })).join("\n")).toContain("no shopper is ever asked \"Select Exact Spot\"");
  });
  test("warns when drilling isn't asked while a kit may need it: by a condition, or hidden for everyone", () => {
    expect(about(flowWith({ drilling: skip([is("where", "Boat")]) })).join("\n")).toMatch(/warning device\/drilling: Shoppers aren't asked about drilling in .* where a kit may need it/);
    expect(about(flowWith({}, "device", (f) => (qOf(f, "drilling").shown = false))).join("\n")).toContain("Shoppers aren't asked about drilling");
    expect(about(flowWith({ drilling: skip([is("device_type", "Camera")]) })).join("\n")).not.toContain("aren't asked about drilling");
  });
  test("with few kits left: a condition on drilling still counts, and is still warned about", () => {
    const f = flowWith({ drilling: skip([is("where", "Boat")]) }, "device", (x) => (x.settings.stopAtKits = 3));
    const r = check(f);
    expect(r.conditions![0].times).toBeGreaterThan(0);
    const said = r.findings.map((x) => x.text).join("\n");
    expect(said).toContain("Shoppers aren't asked about drilling");
    expect(said).not.toContain("never skips it");
    const s = step(f, [...PH, ["where", "boat"]]);
    expect(s.status !== "error" && s.trail.find((t) => t.question === "drilling")).toMatchObject({ outcome: "skipped", byCondition: true });
  });
  test("an answer staff switched off isn't blamed on RAM", () => {
    const said = about(flowWith({ drilling: skip([is("where", NOT_SURE)]) }, "device", (f) => (qOf(f, "where").notSure = false))).join("\n");
    expect(said).toContain('has a condition on "Not sure", which is switched off on "Where will you mount it?"');
    expect(said).not.toContain("No kit on offer has it");
  });
  test("kits RAM gives no place don't count as being for different places", () => {
    const none = build([1, 2, 3, 4, 5].map((i) => kit(`T${i}`, { devices: [TABLET] })));
    const same = [is("device_type", "Tablet")];
    const r = checkDeadEnds(flowWith({ where: skip(same), spot: skip(same) }), none, ["device"], { now: () => 0 });
    expect(r.findings.map((x) => x.text).join("\n")).not.toContain("neither the place nor the spot");
  });
  test("warns when neither the place nor the spot is asked and the kits have no place in common", () => {
    const same = [is("device_type", "Phone")];
    expect(about(flowWith({ where: skip(same), spot: skip(same) })).join("\n")).toContain("neither the place nor the spot");
    expect(about(flowWith({ where: skip(same) })).join("\n")).not.toContain("neither the place nor the spot");
  });
});

describe("the shopper's side: step bar, older links, Back", () => {
  const f = flowWith({ spot: skip([is("where", "Boat", "Kayak")]), drilling: only([is("where", "Car & Truck")]) });
  const order = (s: StepResult) => (s.status === "error" ? [] : questionOrder(f, s));
  test("the step bar leaves a step out as soon as it is decided, not before", () => {
    const g = flowWith({ spot: skip([is("device_type", "Phone")]), drilling: skip([is("where", "Boat")]) });
    const bar = (answers: Array<[string, string]>) => questionOrder(g, step(g, answers) as Exclude<StepResult, { status: "error" }>);
    expect(bar([])).toEqual(expect.arrayContaining(["where", "spot", "drilling"]));
    expect(next(step(g, PH))).toBe("where");
    expect(bar(PH)).not.toContain("spot"); // a phone: decided, though "where" still comes first
    expect(bar(PH)).toContain("drilling"); // depends on the answer to come
    expect(bar([...PH, ["where", "boat"]])).not.toContain("drilling");
  });
  test("an older link with answers to skipped steps gives the same as one without them", () => {
    const plain = step(f, [...PH, ["where", "boat"]]);
    const old = step(f, [...PH, ["where", "boat"], ["spot", "boat--rail"], ["drilling", "no"]]);
    expect(next(plain)).toBe("results");
    expect(old).toEqual({ ...plain, unused: [{ question: "spot", title: "Select Exact Spot", option: "boat--rail" }, expect.objectContaining({ question: "drilling", option: "no" })] });
    expect(old.status !== "error" && old.back).toEqual([{ question: "device_type", option: "phone" }]);
    expect(order(old)).not.toContain("spot");
    expect("unused" in plain).toBe(false);
  });
  test("wherever the unneeded answer stands, the answers after it still count", () => {
    const g = flowWith({ spot: skip([is("where", "Boat")]) });
    for (const rest of [[["spot", "boat--rail"], ["drilling", "no"]], [["drilling", "no"], ["spot", "boat--rail"]]] as Array<Array<[string, string]>>) {
      const s = step(g, [...PH, ["where", "boat"], ...rest]);
      expect(next(s)).toBe("results");
      expect(s.status !== "error" && s.breadcrumb.filter((x) => !x.automatic).map((x) => x.question)).toEqual(["device_type", "where", "drilling"]);
      expect(s.status !== "error" && s.kitSkus).toEqual(["B1"]);
    }
  });
  test("where the step is asked, its answer still counts", () => {
    const s = step(f, [...PH, ["where", "car-and-truck"], ["spot", "car-and-truck--dashboard"]]);
    expect(s.status !== "error" && [s.unused, s.breadcrumb.some((x) => x.question === "spot")]).toEqual([undefined, true]);
  });
  test("another answer that no longer works is still refused; the screen also says what was left out", () => {
    const g = flowWith({ spot: skip([is("where", "Boat")]) });
    const s = step(g, [...PH, ["where", "boat"], ["spot", "boat--rail"], ["drilling", "nonsense"]]);
    expect(s.status === "error" && [s.code, s.screen && next(s.screen), s.screen?.unused?.map((x) => x.question)]).toEqual(["invalid_answer", "drilling", ["spot"]]);
  });
  test("with few kits left too", () => {
    const g = flowWith({ drilling: skip([is("where", "Boat")]) }, "device", (x) => (x.settings.stopAtKits = 3));
    const s = step(g, [...PH, ["where", "boat"], ["drilling", "no"]]);
    expect(s.status === "results" && [s.kitSkus, s.unused?.map((x) => x.question)]).toEqual([["B1", "B2"], ["drilling"]]);
  });
});
