import { describe, expect, test } from "vitest";
import type { CleanProduct } from "../../worker/import/normalise";
import { buildCatalog } from "../catalog";
import { runEngine } from "../run";
import { DEFAULT_SETTINGS, type PinHide, type SaleInfo } from "../types";
import { adminAnswers } from "./answers";
import { buildFactsList } from "./facts";
import { defaultFlow, type QuestionFlow } from "./flow";
import { allAnswers, MAX_ANSWERS, nextStep, slug, vehicleChoices, walkFlow, type ChosenAnswer, type QuestionStep, type ResultsStep, type StepResult } from "./next-step";

// MADE-UP data only. Real-data acceptance tests come in step 3a.

function product(sku: string, over: Partial<CleanProduct> = {}): CleanProduct {
  return {
    sku, barcode: `bc-${sku}`, handle: sku, title: sku, isLegacy: false, productType: null, solutionType: "Components",
    partTypes: [], ballSize: null, ballSizeSource: null, armLength: null, holePatterns: [], mountMethods: [], drilling: "unknown",
    locations: [], deviceTypes: [], devices: [], vehicles: [], components: [], rawComponentCount: 0, partVariations: [], tags: [],
    ramBestTag: false, threeMonth: null, threeYear: null, ramPrice: null, warnings: [], ...over,
  };
}
const dev = (make: string, model: string, types: string[]) => ({ make, model, types, best: false, listed: true, sources: [] as never[] });
const PHONE11 = dev("Acme", "Phone 11", ["Phone"]);
const PHONE11_CASE = dev("Acme", "Phone 11 with Case", ["Phone"]);
const loc = (area: string, spot: string | null) => ({ area, spot });
const suction = { mountMethods: ["Suction Cup"], drilling: "not_needed" as const };
const drill = { mountMethods: ["Drill-Down"], drilling: "required" as const };
const veh = (make: string, model: string, yearFrom: number | null, yearTo: number | null) => ({ make, model, yearFrom, yearTo, kind: "car_truck" as const, best: false });
let n = 0;
const kit = (sku: string, over: Partial<CleanProduct>) => product(sku, { solutionType: "Complete kits", components: [`P-${++n}`], ...suction, ...over });

const products: CleanProduct[] = [
  kit("K1", { devices: [PHONE11, PHONE11_CASE], locations: [loc("Car & Truck", "Dashboard")] }),
  kit("K2", { devices: [PHONE11], locations: [loc("Car & Truck", "Windshield")], ...drill }),
  kit("K3", { devices: [PHONE11], locations: [loc("Boat", "Rail")] }),
  kit("K4", { devices: [PHONE11], locations: [] }),
  kit("K5", { devices: [PHONE11_CASE], locations: [loc("Car & Truck", "Dashboard")], ...drill }),
  kit("K6", { devices: [dev("Acme", "Tab 5", ["Tablet"])], locations: [loc("Car & Truck", "Floor")], mountMethods: [], drilling: "unknown" }),
  kit("K7", { devices: [dev("Fishco", "Finder 3", ["Fish Finder", "Fishfinder"])], locations: [loc("Boat", "Console")] }),
  kit("K8", { devices: [dev("Zed", "Unit", [])], locations: [loc("Car & Truck", null)] }),
  kit("K9", { devices: [dev("Bolt", "Radio X", ["Radio (Console)"])], locations: [loc("Boat", "Console")] }), // not sold
  kit("K10", { devices: [PHONE11], locations: [loc("Car & Truck", "Dashboard")] }), // hidden for the Acme Phone 11
  kit("K11", { devices: [dev("Bolt", "B1", ["Phone"])], locations: [loc("Car & Truck", "Dashboard")] }),
  kit("V1", { deviceTypes: ["Laptop"], vehicles: [veh("Ford", "F-150", 2020, 2022)], locations: [loc("Car & Truck", "Floor")], ...drill }),
  kit("V2", { deviceTypes: ["Tablet"], vehicles: [veh("Ford", "F-150", 2021, 2023)], locations: [loc("Car & Truck", "Floor")] }),
  kit("V3", { deviceTypes: ["Laptop"], vehicles: [veh("Kenworth", "All Kenworth Trucks", 2015, 2025)], locations: [loc("Car & Truck", "Dashboard")] }),
  kit("V4", { deviceTypes: ["Laptop"], vehicles: [veh("Kenworth", "T680", 2020, 2021)], locations: [loc("Car & Truck", "Dashboard")] }),
  kit("V5", { deviceTypes: [], vehicles: [veh("Ford", "Ranger", 2019, 2019)], locations: [loc("Car & Truck", "Floor")] }),
  kit("V6", { deviceTypes: ["Laptop"], vehicles: [veh("Ford", "Bronco", null, null)], locations: [loc("Car & Truck", "Floor")] }),
  product("ARM-S", { partTypes: ["Socket Arm"], ballSize: "B", armLength: "Short" }),
  product("ARM-M", { partTypes: ["Socket Arm"], ballSize: "C", armLength: "Medium" }),
  product("BASE-B", { partTypes: ["Base"], ballSize: "B" }),
  product("ODD", { partTypes: ["Hardware"] }),
];
const sale = (v: string): SaleInfo => ({ variantIds: [v], availability: null, availableForSale: true, soldIn: { US: true, CA: true }, price: { US: 10, CA: 12 } });
const sales = new Map<string, SaleInfo>(products.filter((p) => p.sku !== "K9").map((p, i) => [p.sku, sale(`v${i}`)]));
const pins: PinHide[] = [{ id: "h1", kitSku: "K10", action: "hide", device: { make: "Acme", model: "Phone 11" } }];
const catalog = buildCatalog(products);
const facts = buildFactsList(catalog, sales, DEFAULT_SETTINGS, pins, "US");

/** The default list with early stop off (decision D2), unless a test sets it. */
function flowWith(change?: (f: QuestionFlow) => void): QuestionFlow {
  const f = defaultFlow();
  f.settings.stopAtKits = 0;
  change?.(f);
  return f;
}
const ALL_PATHS = ["device", "vehicle", "component"];
const step = (path: string, answers: Array<[string, string]>, flow = flowWith(), enabledPaths = ALL_PATHS): StepResult =>
  nextStep({ flow, path, facts, chosen: answers.map(([question, option]) => ({ question, option })), enabledPaths });
const q = (s: StepResult) => {
  if (s.status !== "question") throw new Error(`Expected a question, got ${JSON.stringify(s).slice(0, 300)}`);
  return s;
};
const r = (s: StepResult) => {
  if (s.status !== "results") throw new Error(`Expected results, got ${JSON.stringify(s).slice(0, 300)}`);
  return s;
};
const NOT_SURE_DRILLING = "Not sure: show both, and explain the difference";
const opts = (s: StepResult) => q(s).question.options.map((o) => `${o.label} (${o.kits})`);
const crumbs = (s: StepResult) => (s.status === "error" ? [] : s.breadcrumb.map((c) => `${c.label}${c.automatic ? " [auto]" : ""}`));

describe("Device path", () => {
  test("Device type: only types with kits, merged spellings, 'Other devices' last; Radio (Console) never shown", () => {
    const s = q(step("device", []));
    expect(s.question.id).toBe("device_type");
    expect(opts(s)).toEqual(["Phone (6)", "Laptop (4)", "Fish Finder (1)", "Tablet (1)", "Other devices (type not given by RAM) (1)"]);
    expect(s.question.options.map((o) => o.id)).toEqual(["phone", "laptop", "fish-finder", "tablet", "no-type"]);
    expect(s.back).toBeNull();
  });

  test("Make is asked when there's a choice; a kit hidden for one device is already left out of the counts", () => {
    // Acme: K1–K5; K10 is hidden by staff for its only device, the Acme Phone 11.
    expect(opts(step("device", [["device_type", "phone"]]))).toEqual(["Acme (5)", "Bolt (1)"]);
  });

  test("Model and its only answer are selected automatically, then 'With case or without' is asked because both versions have kits", () => {
    const s = q(step("device", [["device_type", "phone"], ["make", "acme"]]));
    expect(crumbs(s)).toEqual(["Phone", "Acme", "Phone 11 [auto]"]);
    expect(s.question.id).toBe("case");
    expect(opts(s)).toEqual(["Without case (4)", "With case (2)"]); // K1 lists both versions
  });

  test("Where offers 'Not sure / show all', which keeps the kit with no location", () => {
    const s = step("device", [["device_type", "phone"], ["make", "acme"], ["case", "without"]]);
    expect(opts(s)).toEqual(["Car & Truck (2)", "Boat (1)", "Not sure / show all (4)"]);
  });

  test("Exact spot, Not sure, then 'No drilling' leaves the kit that can go up without drilling", () => {
    const a: Array<[string, string]> = [["device_type", "phone"], ["make", "acme"], ["case", "without"], ["where", "car-and-truck"]];
    expect(opts(step("device", a))).toEqual(["Dashboard (1)", "Windshield (1)", "Not sure / show all (2)"]);
    expect(opts(step("device", [...a, ["spot", "not-sure"]]))).toEqual(["No drilling (1)", "Drilling is OK (2)", `${NOT_SURE_DRILLING} (2)`]);
    const done = r(step("device", [...a, ["spot", "not-sure"], ["drilling", "no"]]));
    expect(done.kitSkus).toEqual(["K1"]);
    expect(done.builderAnswers).toEqual([
      { path: "device", market: "US", device: { make: "Acme", model: "Phone 11" }, location: { area: "Car & Truck", spot: null }, drillingOk: false },
    ]);
  });

  test("everything answered automatically: Where, Exact spot, and Drilling skipped because it changes nothing", () => {
    const s = r(step("device", [["device_type", "fish-finder"]]));
    expect(crumbs(s)).toEqual(["Fish Finder", "Fishco [auto]", "Finder 3 [auto]", "Without case [auto]", "Boat [auto]", "Console [auto]"]);
    expect(s.trail.at(-1)).toMatchObject({ question: "drilling", outcome: "skipped", reason: "Every answer leaves the same 1 kits, so asking wouldn't change anything." });
  });

  test("a question no kit has information for is skipped, with the reason", () => {
    const s = r(step("device", [["device_type", "no-type"]]));
    expect(crumbs(s)).toEqual(["Other devices (type not given by RAM)", "Zed [auto]", "Unit [auto]", "Without case [auto]", "Car & Truck [auto]"]);
    expect(s.trail.find((t) => t.question === "spot")).toMatchObject({ outcome: "skipped", reason: 'The kit left doesn\'t have "Exact spot" in RAM\'s data.' });
  });

  test("with case: the kits that list the 'with Case' version", () => {
    const s = r(step("device", [["device_type", "phone"], ["make", "acme"], ["case", "with"], ["drilling", "ok"]]));
    expect(crumbs(s)).toEqual(["Phone", "Acme", "Phone 11 [auto]", "With case", "Car & Truck [auto]", "Dashboard [auto]", "Drilling is OK"]);
    expect(s.kitSkus).toEqual(["K1", "K5"]);
    expect(s.builderAnswers[0].device).toEqual({ make: "Acme", model: "Phone 11 with Case" });
  });
});

describe("Go Back, and same answers in → same screen out", () => {
  test("Go Back drops the last chosen answer; automatic answers go back with it", () => {
    const s = q(step("device", [["device_type", "phone"], ["make", "acme"], ["case", "without"], ["where", "car-and-truck"]]));
    expect(s.back).toEqual([
      { question: "device_type", option: "phone" },
      { question: "make", option: "acme" },
      { question: "case", option: "without" },
    ]);
    const back = q(nextStep({ flow: flowWith(), path: "device", facts, chosen: s.back!, enabledPaths: ALL_PATHS }));
    expect(back.question.id).toBe("where");
    expect(crumbs(back)).toEqual(["Phone", "Acme", "Phone 11 [auto]", "Without case"]);
  });

  test("the same answers always give exactly the same screen", () => {
    const a: Array<[string, string]> = [["device_type", "phone"], ["make", "acme"]];
    expect(step("device", a)).toEqual(step("device", a));
  });

  test("answer ids stay the same whatever came before", () => {
    const viaPhone = q(step("device", [["device_type", "phone"], ["make", "acme"], ["case", "without"]]));
    const viaTablet = q(step("device", [["device_type", "tablet"]]));
    expect(viaPhone.question.options.find((o) => o.label === "Car & Truck")!.id).toBe("car-and-truck");
    expect(viaTablet.breadcrumb.find((c) => c.question === "where")!.option).toBe("car-and-truck");
  });
});

describe("staff choices", () => {
  test("renamed and pinned answers keep their id; hidden answers disappear but Not sure still keeps their kits", () => {
    const flow = flowWith((f) => {
      const where = f.paths[0].questions.find((x) => x.id === "where")!;
      where.answers.labels["Car & Truck"] = { en: "Car, Truck or Van" };
      where.answers.pinned = ["Boat"];
    });
    const s = q(step("device", [["device_type", "phone"], ["make", "acme"], ["case", "without"]], flow));
    expect(s.question.options.map((o) => [o.id, o.label, o.kits])).toEqual([
      ["boat", "Boat", 1],
      ["car-and-truck", "Car, Truck or Van", 2],
      ["not-sure", "Not sure / show all", 4],
    ]);
    const hidden = flowWith((f) => (f.paths[0].questions.find((x) => x.id === "where")!.answers.hidden = ["Boat"]));
    expect(opts(step("device", [["device_type", "phone"], ["make", "acme"], ["case", "without"]], hidden))).toEqual(["Car & Truck (2)", "Not sure / show all (4)"]);
  });

  test("a hidden question isn't asked: Where goes straight to Drilling when Exact spot is hidden", () => {
    const flow = flowWith((f) => (f.paths[0].questions.find((x) => x.id === "spot")!.shown = false));
    const s = q(step("device", [["device_type", "phone"], ["make", "acme"], ["case", "without"], ["where", "car-and-truck"]], flow));
    expect(s.question.id).toBe("drilling");
    expect(s.trail.find((t) => t.question === "spot")).toMatchObject({ outcome: "hidden" });
  });

  test("moving Drilling before Where asks it first", () => {
    const flow = flowWith((f) => {
      const qs = f.paths[0].questions;
      qs.splice(4, 0, qs.splice(6, 1)[0]);
    });
    expect(q(step("device", [["device_type", "phone"], ["make", "acme"], ["case", "without"]], flow)).question.id).toBe("drilling");
  });

  test("automatic selection switched off: a single answer is asked anyway", () => {
    const flow = flowWith((f) => (f.paths[0].questions.find((x) => x.id === "make")!.autoSelect = false));
    const s = q(step("device", [["device_type", "fish-finder"]], flow));
    expect(s.question.id).toBe("make");
    expect(opts(s)).toEqual(["Fishco (1)"]);
  });

  test("stop early: results as soon as 3 or fewer kits are left", () => {
    const flow = flowWith((f) => (f.settings.stopAtKits = 3));
    const s = r(step("device", [["device_type", "phone"], ["make", "bolt"]], flow));
    expect(s.reason).toBe("Only 1 kit is left (stop at 3 or fewer).");
    // The model isn't passed over (approved 29 Dec 2026); here it has one answer, so nobody is asked.
    expect(crumbs(s)).toEqual(["Phone", "Bolt", "B1 [auto]"]);
    expect(s.trail.filter((t) => t.outcome === "not_reached").map((t) => t.question)).toEqual(["case", "where", "spot", "drilling"]);
  });

  test("stop early: not before the device's model, as the kits left can be for another one (approved 29 Dec 2026)", () => {
    const made = [["Bolt", "CK75"], ["Bolt", "CK70"], ["Acme", "S1"], ["Acme", "S2"]].map(([make, model]) =>
      kit(`K-${model}`, { devices: [dev(make, model, ["Scanner"])], locations: [loc("Car & Truck", "Dashboard")] }),
    );
    const few = buildFactsList(buildCatalog(made), new Map(made.map((p) => [p.sku, sale(p.sku)])), DEFAULT_SETTINGS, [], "US");
    const ask = (answers: Array<[string, string]>) =>
      nextStep({ flow: flowWith((f) => void (f.settings.stopAtKits = 3)), path: "device", facts: few, chosen: answers.map(([question, option]) => ({ question, option })), enabledPaths: ALL_PATHS });
    const s = ask([["make", "bolt"]]);
    expect([q(s).question.id, opts(s)]).toEqual(["model", ["CK70 (1)", "CK75 (1)"]]);
    expect(r(ask([["make", "bolt"], ["model", "ck75"]])).kitSkus).toEqual(["K-CK75"]);
  });
});

describe("Vehicle path", () => {
  test("years newest first; a vehicle with no years in RAM's data is never offered", () => {
    expect(q(step("vehicle", [])).question.options.map((o) => o.label)).toEqual(
      ["2025", "2024", "2023", "2022", "2021", "2020", "2019", "2018", "2017", "2016", "2015"],
    );
  });

  test("'All Kenworth Trucks' counts under every Kenworth model, and isn't offered as a model itself", () => {
    expect(opts(step("vehicle", [["year", "2021"]]))).toEqual(["Ford (2)", "Kenworth (2)"]);
    expect(q(step("vehicle", [["year", "2021"], ["make", "kenworth"]])).question.options).toEqual([{ id: "t680", label: "T680", kits: 2 }]);
  });

  test("the model is always asked, also when RAM has only one or few kits are left (approved 29 Dec 2026)", () => {
    for (const stopAtKits of [0, 3]) {
      const flow = flowWith((f) => void (f.settings.stopAtKits = stopAtKits));
      const s = q(step("vehicle", [["year", "2021"], ["make", "kenworth"]], flow));
      expect([s.question.id, opts(s), crumbs(s)]).toEqual(["model", ["T680 (2)"], ["2021", "Kenworth"]]);
    }
    const few = flowWith((f) => void (f.settings.stopAtKits = 3));
    expect(r(step("vehicle", [["year", "2021"], ["make", "kenworth"], ["model", "t680"]], few)).reason).toBe("Only 2 kits are left (stop at 3 or fewer).");
  });

  test("after the model, a single device type and spot are selected automatically", () => {
    const s = r(step("vehicle", [["year", "2021"], ["make", "kenworth"], ["model", "t680"]]));
    expect(crumbs(s)).toEqual(["2021", "Kenworth", "T680", "Laptop [auto]", "Dashboard [auto]"]);
    expect(s.kitSkus).toEqual(["V3", "V4"]);
    expect(s.builderAnswers[0]).toMatchObject({ vehicle: { year: 2021, make: "Kenworth", model: "T680" }, deviceType: "Laptop" });
  });

  test("device type: kits with no type come under 'Other devices'", () => {
    expect(opts(step("vehicle", [["year", "2019"]]))).toEqual(["Ford (1)", "Kenworth (1)"]); // "All Kenworth Trucks" covers 2015–2025
    const s = r(step("vehicle", [["year", "2019"], ["make", "ford"], ["model", "ranger"]]));
    expect(crumbs(s)).toEqual(["2019", "Ford", "Ranger", "Other devices (type not given by RAM) [auto]", "Floor [auto]"]);
    expect(s.builderAnswers[0].deviceType).toBeUndefined();
  });
});

describe("Vehicle path: only spots of the shopper's own kind of vehicle (approved 29 Dec 2026)", () => {
  // Made-up kits. Honda sells both: the Civic is a car, the Shadow a motorcycle.
  const bike = (make: string, model: string) => ({ ...veh(make, model, 2020, 2022), kind: "motorcycle" as const });
  const items = [
    kit("C1", { deviceTypes: ["Phone"], vehicles: [veh("Honda", "Civic", 2020, 2022)], locations: [loc("Car & Truck", "Windshield"), loc("Boat", "Flat Surface"), loc("Aircraft", "Windshield")] }),
    kit("C2", { deviceTypes: ["Phone"], vehicles: [veh("Honda", "Civic", 2020, 2022)], locations: [loc("Car & Truck", "Seat"), loc("Boat", "Flat Surface")] }),
    kit("C3", { deviceTypes: ["Phone"], vehicles: [veh("Honda", "Civic", 2020, 2022)], locations: [loc("Boat", "Rail")] }),
    kit("M1", { deviceTypes: ["Phone"], vehicles: [bike("Honda", "Shadow")], locations: [loc("Motorcycle", "Handlebar"), loc("Car & Truck", "Tough-Bar"), loc("Boat", "Rail")] }),
    kit("M2", { deviceTypes: ["Phone"], vehicles: [bike("Honda", "Shadow")], locations: [loc("Motorcycle", "Mirror"), loc("Bicycle", "Handlebar")] }),
    kit("X1", { deviceTypes: ["Phone"], vehicles: [veh("Honda", "Jazz", 2020, 2022)], locations: [loc("Boat", "Rail"), loc("Boat", "Console")] }),
    kit("Z1", { deviceTypes: ["Phone"], vehicles: [veh("Acme", "Van", 2020, 2022)], locations: [loc("Car & Truck", "Seat")] }), // a second make, so Make is asked
  ];
  const own = buildFactsList(buildCatalog(items), new Map(items.map((p, i) => [p.sku, sale(`h${i}`)])), DEFAULT_SETTINGS, [], "US");
  const go = (model: string, ...more: Array<[string, string]>) =>
    nextStep({ flow: flowWith(), path: "vehicle", facts: own, enabledPaths: ALL_PATHS, chosen: [["year", "2021"], ["make", "honda"], ["model", model], ...more].map(([question, option]) => ({ question, option })) });

  test("a car sees Car & Truck spots, a motorcycle Motorcycle spots, without the place's name behind them", () => {
    expect(opts(go("civic"))).toEqual(["Seat (1)", "Windshield (1)", "Not sure / show all (3)"]);
    expect(opts(go("shadow"))).toEqual(["Handlebar (1)", "Mirror (1)", "Not sure / show all (2)"]);
  });

  test("a kit RAM only lists for other places stays within reach through Not sure, or when no spot can be asked", () => {
    expect(r(go("civic", ["spot", "not-sure"])).kitSkus).toEqual(["C1", "C2", "C3"]);
    expect(r(go("jazz")).kitSkus).toEqual(["X1"]);
  });

  test("staff see the same spots on the Vehicle path's answers screen, and every spot on the Device path's", () => {
    const spots = (path: string) => allAnswers(flowWith(), path, "spot", own)!.answers.map((x) => x.id).sort();
    expect(spots("vehicle")).toEqual(["car-and-truck--seat", "car-and-truck--windshield", "motorcycle--handlebar", "motorcycle--mirror"]);
    expect(spots("device")).toContain("boat--rail");
  });

  test("a spot keeps its name in links, and an old link to a spot of another kind asks again", () => {
    expect(r(go("civic", ["spot", "car-and-truck--windshield"])).kitSkus).toEqual(["C1"]);
    const old = go("civic", ["spot", "boat--flat-surface"]);
    expect(old).toMatchObject({ status: "error", code: "answer_no_longer_available", screen: { status: "question", question: { id: "spot" } } });
  });
});

describe("Component path (off unless switched on in Settings)", () => {
  test("is refused while it's off", () => {
    const s = nextStep({ flow: flowWith(), path: "component", facts, chosen: [], enabledPaths: ["device", "vehicle"] });
    expect(s).toEqual({ status: "error", code: "path_not_available", message: 'The "component" path isn\'t available.', screen: null });
  });

  test("groups RAM's labels; labels not in a group aren't offered", () => {
    expect(opts(step("component", []))).toEqual(["Socket Arm (2)", "Base (1)"]);
    const s = r(step("component", [["component_type", "socket_arm"], ["size", "b"]]));
    expect(crumbs(s)).toEqual(["Socket Arm", "B", "Short [auto]"]);
    expect(s.kitSkus).toEqual(["ARM-S"]);
  });
});

describe("refusals, with a clear error instead of a crash", () => {
  test("unknown path", () => {
    expect(step("push_to_talk", [])).toMatchObject({ status: "error", code: "path_not_available" });
  });
  test("unknown question", () => {
    expect(step("device", [["colour", "red"]])).toMatchObject({ status: "error", code: "unknown_question", message: '"colour" isn\'t a question on the Device path.' });
  });
  test("an answer that was never an answer", () => {
    expect(step("device", [["device_type", "banana"]])).toMatchObject({ status: "error", code: "invalid_answer", message: '"banana" isn\'t an answer to "Select Device Type".', screen: { question: { id: "device_type" } } });
  });
  test("an answer that exists elsewhere but not here gives the last screen that works", () => {
    // Tablet has one kit, and RAM doesn't say how it mounts: drilling is still asked.
    const s = step("device", [["device_type", "tablet"], ["make", "bolt"]]);
    expect(s).toMatchObject({ status: "error", code: "answer_no_longer_available" });
    expect(s.status === "error" && s.screen?.status === "question" && s.screen.question.id).toBe("drilling");
  });
  test("answers out of order", () => {
    const s = step("device", [["make", "acme"]]);
    expect(s).toMatchObject({ status: "error", code: "answer_no_longer_available" });
    expect(s.status === "error" && s.screen && s.screen.status === "question" && s.screen.question.id).toBe("device_type");
  });
  test("tampered or oversized requests", () => {
    const bad = nextStep({ flow: flowWith(), path: "device", facts, chosen: [{ question: 1, option: null } as unknown as ChosenAnswer], enabledPaths: ALL_PATHS });
    expect(bad).toMatchObject({ status: "error", code: "invalid_answer" });
    const many = Array.from({ length: MAX_ANSWERS + 1 }, () => ({ question: "device_type", option: "phone" }));
    expect(nextStep({ flow: flowWith(), path: "device", facts, chosen: many, enabledPaths: ALL_PATHS })).toMatchObject({ status: "error", code: "too_many_answers" });
  });
});

describe("the golden rule: walking every answer on every screen", () => {
  /** Every kit the Builder offers for these answers (ranked + folded near-duplicates). */
  const builderKits = (s: ResultsStep | QuestionStep) =>
    new Set(
      s.builderAnswers.flatMap((a) => {
        const out = runEngine({ catalog, sales, answers: a, pins, audience: "shopper" });
        return [...out.ranked.map((c) => c.sku), ...out.duplicates.map((d) => d.sku)];
      }),
    );

  for (const stopAt of [0, 3]) {
    for (const path of ALL_PATHS) {
      test(`${path} path, stop at ${stopAt}: every answer has kits, leads to that many kits, and the results agree with the Builder`, () => {
        const flow = flowWith((f) => (f.settings.stopAtKits = stopAt));
        let screens = 0;
        const walk = (chosen: ChosenAnswer[]) => {
          const s = nextStep({ flow, path, facts, chosen, enabledPaths: ALL_PATHS });
          screens++;
          expect(s.status).not.toBe("error");
          if (s.status === "error") return;
          if (s.status === "results") {
            expect(s.kitsLeft).toBeGreaterThan(0);
            if (path !== "component") {
              const offered = builderKits(s);
              for (const sku of s.kitSkus) expect(offered.has(sku), `${sku} for ${JSON.stringify(chosen)}`).toBe(true);
            }
            return;
          }
          expect(s.question.options.length).toBeGreaterThan(0);
          for (const o of s.question.options) {
            const next = nextStep({ flow, path, facts, chosen: [...chosen, { question: s.question.id, option: o.id }], enabledPaths: ALL_PATHS });
            // The one answer shown without kits (approved 29 Dec 2026): refused, back on the same screen.
            if (o.kits === 0) {
              expect([s.question.id, o.id]).toEqual(["drilling", "no"]);
              expect(next).toMatchObject({ status: "error", code: "answer_no_longer_available", screen: { question: { id: "drilling" } } });
              continue;
            }
            if (next.status !== "error") expect(next.kitsLeft, `${o.id} after ${JSON.stringify(chosen)}`).toBe(o.kits);
            walk([...chosen, { question: s.question.id, option: o.id }]);
          }
        };
        walk([]);
        expect(screens).toBeGreaterThan(2);
      });
    }
  }
});

describe("drilling is always asked while it matters (approved 29 Dec 2026)", () => {
  const early = flowWith((f) => (f.settings.stopAtKits = 3));
  const windshield: Array<[string, string]> = [["device_type", "phone"], ["make", "acme"], ["case", "without"], ["where", "car-and-truck"]];

  test("few kits left and one needs drilling: the questions between are passed, drilling is asked", () => {
    const s = q(step("device", windshield, early));
    expect(s.question.id).toBe("drilling");
    expect(opts(s)).toEqual(["No drilling (1)", "Drilling is OK (2)", `${NOT_SURE_DRILLING} (2)`]);
    expect(s.trail.find((t) => t.question === "spot")).toMatchObject({ outcome: "skipped", reason: "Only 2 kits are left (stop at 3 or fewer), so only drilling is still asked." });
    expect(r(step("device", [...windshield, ["drilling", "no"]], early)).kitSkus).toEqual(["K1"]);
  });
  test("few kits left and none needs drilling: the questions stop as before", () => {
    const s = r(step("device", [["device_type", "phone"], ["make", "bolt"]], early));
    expect(s.reason).toBe("Only 1 kit is left (stop at 3 or fewer).");
  });
  test('every kit needs drilling: "No drilling" is still shown, with 0 kits, and refused', () => {
    const a: Array<[string, string]> = [...windshield, ["spot", "car-and-truck--windshield"]];
    expect(opts(step("device", a))).toEqual(["No drilling (0)", "Drilling is OK (1)", `${NOT_SURE_DRILLING} (1)`]);
    expect(step("device", [...a, ["drilling", "no"]])).toMatchObject({ status: "error", code: "answer_no_longer_available", message: 'No kits are left for "No drilling".', screen: { question: { id: "drilling" } } });
  });
  test("staff's pinned order holds for \"No drilling\" with 0 kits too", () => {
    const a: Array<[string, string]> = [...windshield, ["spot", "car-and-truck--windshield"]];
    const pinned = (order: string[]) =>
      flowWith((f) => (f.paths.find((p) => p.id === "device")!.questions.find((x) => x.id === "drilling")!.answers.pinned = order));
    expect(opts(step("device", a, pinned(["no", "ok"])))).toEqual(["No drilling (0)", "Drilling is OK (1)", `${NOT_SURE_DRILLING} (1)`]);
    expect(opts(step("device", a, pinned(["ok", "no"])))).toEqual(["Drilling is OK (1)", "No drilling (0)", `${NOT_SURE_DRILLING} (1)`]);
  });
  test('"Not sure" keeps every kit and isn\'t reported as "Drilling is OK"', () => {
    const s = r(step("device", [...windshield, ["drilling", "not-sure"]], early));
    expect(s.kitSkus).toEqual(["K1", "K2"]);
    expect(s.builderAnswers[0].drillingOk).toBeNull();
    expect(crumbs(s).at(-1)).toBe(NOT_SURE_DRILLING);
  });
  test("a kit RAM gives no mounting method for counts as one that may need drilling", () => {
    expect(q(step("device", [["device_type", "tablet"]], early)).question.id).toBe("drilling");
  });
  test("hidden by staff: not asked", () => {
    const flow = flowWith((f) => {
      f.settings.stopAtKits = 3;
      f.paths.find((p) => p.id === "device")!.questions.find((x) => x.id === "drilling")!.shown = false;
    });
    expect(step("device", windshield, flow).status).toBe("results");
  });
});

describe("Laptop on the Device path leads to the vehicle (approved 29 Dec 2026)", () => {
  // Made-up kits: V1 Ford F-150 2020-2022, V3 every Kenworth 2015-2025, V4 Kenworth T680, V6 no years; U1 no vehicle.
  const cat = buildCatalog([...products, kit("U1", { deviceTypes: ["Laptop"], locations: [loc("Car & Truck", "Seat")] })]);
  const f = buildFactsList(cat, new Map([...sales, ["U1", sale("u1")]]), DEFAULT_SETTINGS, pins, "US");
  const go = (answers: Array<[string, string]>, stopAt = 0, fl = f) =>
    nextStep({ flow: flowWith((x) => (x.settings.stopAtKits = stopAt)), path: "device", facts: fl, chosen: answers.map(([question, option]) => ({ question, option })), enabledPaths: ALL_PATHS });

  test("no make or model is asked; the year is, with Skip selection", () => {
    const s = q(go([["device_type", "laptop"]]));
    expect(s.question.id).toBe("vehicle_year");
    expect(s.question.options.at(-1)).toEqual({ id: "not-sure", label: "Skip selection", kits: 1 });
    expect(crumbs(s)).toEqual(["Laptop"]);
  });
  test("year, make and model lead to the vehicle's own kit, and the Builder agrees", () => {
    const s = r(go([["device_type", "laptop"], ["vehicle_year", "2022"], ["vehicle_make", "ford"], ["vehicle_model", "f-150"], ["drilling", "ok"]]));
    expect(s.kitSkus).toEqual(["V1"]);
    expect(s.builderAnswers).toEqual([{ path: "device", market: "US", deviceType: "Laptop", vehicle: { year: 2022, make: "Ford", model: "F-150" }, location: { area: "Car & Truck", spot: "Floor" }, drillingOk: null }]);
    const out = runEngine({ catalog: cat, sales: new Map([...sales, ["U1", sale("u1")]]), answers: s.builderAnswers[0], pins, audience: "shopper" });
    expect(out.ranked.map((c) => c.sku)).toEqual(["V1"]);
  });
  test("never stops, or answers by itself, before the model is known: a kit for another model must not show", () => {
    const s = q(go([["device_type", "laptop"], ["vehicle_year", "2022"]], 3));
    expect(s.question.id).toBe("vehicle_make");
    const m = q(go([["device_type", "laptop"], ["vehicle_year", "2022"], ["vehicle_make", "ford"]], 3));
    expect([m.question.id, opts(m)]).toEqual(["vehicle_model", ["F-150 (1)"]]);
  });
  test("nor before the vehicle is asked at all: two laptop kits left, for two trucks", () => {
    const made = [["Ford", "F-150"], ["Ram", "1500"]].map(([make, model]) =>
      kit(`T-${make}`, { deviceTypes: ["Laptop"], locations: [loc("Car & Truck", "Floor")], vehicles: [veh(make, model, 2020, 2024)] }),
    );
    for (const n of [1, 2, 3]) made.push(kit(`PH-${n}`, { devices: [dev("Acme", `Phone ${n}`, ["Phone"])], locations: [loc("Car & Truck", "Seat")] }));
    const two = buildFactsList(buildCatalog(made), new Map(made.map((p) => [p.sku, sale(p.sku)])), DEFAULT_SETTINGS, [], "US");
    expect(q(go([["device_type", "laptop"]], 3, two)).question.id).toBe("vehicle_year");
  });
  test("Skip selection shows only kits RAM ties to no vehicle, and never one made for a certain vehicle", () => {
    expect(r(go([["device_type", "laptop"], ["vehicle_year", "not-sure"]])).kitSkus).toEqual(["U1"]);
  });
  test("no universal kit: Skip selection isn't offered, so it can't lead nowhere", () => {
    expect(q(go([["device_type", "laptop"]], 0, facts)).question.options.map((o) => o.id)).not.toContain("not-sure");
  });
  test("other devices are never asked for a vehicle, and it isn't in their list of steps", () => {
    const s = q(go([["device_type", "phone"], ["make", "acme"]]));
    expect(s.trail.map((t) => t.question)).toEqual(["device_type", "make", "model", "case", "where", "spot", "drilling"]);
    expect(go([["device_type", "phone"], ["vehicle_year", "2022"]])).toMatchObject({ status: "error", code: "answer_no_longer_available" });
  });
  describe("when staff choose not to ask for the vehicle", () => {
    const off = (change?: (x: QuestionFlow) => void) => flowWith((x) => {
      const type = x.paths.find((p) => p.id === "device")!.questions[0];
      type.answers.vehicleNotAsked = ["Laptop"];
      change?.(x);
    });
    const ask = (answers: Array<[string, string]>, fl = f, flow = off(), path = "device") => nextStep({ flow, path, facts: fl, chosen: answers.map(([question, option]) => ({ question, option })), enabledPaths: ALL_PATHS });

    test("only kits tied to no vehicle are left, as after Skip selection, and Laptop's count says so", () => {
      const s = r(ask([["device_type", "laptop"]]));
      expect(s.kitSkus).toEqual(r(go([["device_type", "laptop"], ["vehicle_year", "not-sure"]])).kitSkus);
      expect(opts(q(ask([])))).toContain("Laptop (1)");
      const passed = s.trail.filter((t) => t.question.startsWith("vehicle_"));
      expect(passed.map((t) => [t.outcome, t.byCondition])).toEqual([["skipped", true], ["skipped", true], ["skipped", true]]);
      expect(passed[0].reason).toContain("the vehicle isn't asked");
    });
    test("an older link with a vehicle opens without it, and never brings a kit for that vehicle", () => {
      const s = r(ask([["device_type", "laptop"], ["vehicle_year", "2022"], ["vehicle_make", "ford"], ["vehicle_model", "f-150"]]));
      expect(s.kitSkus).toEqual(["U1"]);
      expect(s.unused?.map((u) => u.question)).toEqual(["vehicle_year", "vehicle_make", "vehicle_model"]);
    });
    test("asked all the same while every kit is for certain vehicles", () => {
      const s = q(ask([["device_type", "laptop"]], facts));
      expect(s.question.id).toBe("vehicle_year");
      expect(opts(q(ask([], facts)))).toContain("Laptop (4)");
    });
    test("the vehicle no longer keeps the questions from stopping early", () => {
      const more = [...products, ...[1, 2].map((n) => kit(`U${n}`, { deviceTypes: ["Laptop"], locations: [loc("Car & Truck", n === 1 ? "Seat" : "Floor")] }))];
      const two = buildFactsList(buildCatalog(more), new Map(more.map((p) => [p.sku, sale(p.sku)])), DEFAULT_SETTINGS, pins, "US");
      expect(r(ask([["device_type", "laptop"]], two, off((x) => (x.settings.stopAtKits = 3)))).kitSkus).toEqual(["U1", "U2"]);
      expect(q(ask([["device_type", "laptop"]], two)).question.id).toBe("spot");
    });
    test("other devices, and the Vehicle path, are as before", () => {
      for (const a of [[["device_type", "phone"]], [["device_type", "phone"], ["make", "acme"]]] as Array<Array<[string, string]>>) {
        // Only Laptop's own count differs, in the trail's list of device types.
        const { trail: now, ...rest } = q(ask(a)), { trail: before, ...was } = q(go(a));
        expect(rest).toEqual(was);
        expect(now.slice(1)).toEqual(before.slice(1));
      }
      const truck: Array<[string, string]> = [["year", "2022"], ["make", "ford"], ["model", "f-150"]];
      expect(ask(truck, f, off(), "vehicle")).toEqual(ask(truck, f, flowWith(() => {}), "vehicle"));
    });
    test("ignored when RAM starts listing laptop models: make and model are asked", () => {
      const listed = [...products, kit("U1", { deviceTypes: ["Laptop"] }), kit("L1", { devices: [dev("Acme", "Book 1", ["Laptop"])] }), kit("L2", { devices: [dev("Bolt", "Book 2", ["Laptop"])] })];
      const lf = buildFactsList(buildCatalog(listed), new Map(listed.map((p) => [p.sku, sale(p.sku)])), DEFAULT_SETTINGS, pins, "US");
      expect(q(ask([["device_type", "laptop"]], lf)).question.id).toBe("make");
    });
    test("every route ends where the walk of the dead-end check says", () => {
      const ends = new Set<string>(), walked = new Set<string>();
      const follow = (a: Array<[string, string]>) => {
        const s = ask(a);
        if (s.status === "results") ends.add(s.kitSkus.join());
        else for (const o of q(s).question.options) if (o.kits) follow([...a, [q(s).question.id, o.id]]);
      };
      follow([]);
      walkFlow(off(), "device", f, { results: (e) => walked.add([...e.skus].sort().join()) });
      expect([...ends].sort()).toEqual([...walked].sort());
    });
    test("staff are told how many kits are for no certain vehicle, whether it's on or off", () => {
      for (const flow of [off(), flowWith(() => {})]) expect([...vehicleChoices(flow, "device", f)]).toEqual([["laptop", { kits: 5, free: 1 }]]);
      expect(vehicleChoices(off(), "vehicle", f).size).toBe(0);
    });
  });
  test("if RAM starts listing laptop models, Laptop asks make and model like any device", () => {
    const listed = buildCatalog([...products, kit("L1", { devices: [dev("Acme", "Book 1", ["Laptop"])] }), kit("L2", { devices: [dev("Bolt", "Book 2", ["Laptop"])] })]);
    const lf = buildFactsList(listed, new Map([...sales, ["L1", sale("l1")], ["L2", sale("l2")]]), DEFAULT_SETTINGS, pins, "US");
    expect(q(go([["device_type", "laptop"]], 0, lf)).question.id).toBe("make");
  });
});

describe("answer ids", () => {
  test("are short and readable", () => {
    expect(slug("Car & Truck")).toBe("car-and-truck");
    expect(slug("Tough-Bar™")).toBe("tough-bar");
    expect(slug("iPad (10th Gen)")).toBe("ipad-10th-gen");
    expect(slug('ECHOMAP Ultra 12"')).toBe("echomap-ultra-12");
  });

  test("two answers that would share an id both get a short fingerprint", () => {
    const twins = buildCatalog([
      kit("T1", { devices: [dev("Acme", "S 9", ["Phone"])] }),
      kit("T2", { devices: [dev("Acme", "S-9", ["Phone"])] }),
    ]);
    const twinFacts = buildFactsList(twins, new Map([["T1", sale("a")], ["T2", sale("b")]]), DEFAULT_SETTINGS, [], "US");
    const s = q(nextStep({ flow: flowWith(), path: "device", facts: twinFacts, chosen: [], enabledPaths: ALL_PATHS }));
    expect(s.question.id).toBe("model"); // type and make have one answer each: selected automatically
    const ids = s.question.options.map((o) => o.id);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
    for (const id of ids) expect(id).toMatch(/^s-9-[0-9a-z]{4}$/);
  });
});

describe('"with Case" versions RAM gives no type (decision D10)', () => {
  test("Tablet > make > model asks with case or without, and each answer leads to its kits", () => {
    const d = (model: string, types: string[]) => dev("Acme", model, types);
    const cat = buildCatalog([
      kit("T-BARE-1", { devices: [d("Tab 5", ["Tablet"])] }),
      kit("T-BARE-2", { devices: [d("Tab 5", ["Tablet"])] }),
      kit("T-CASE", { devices: [d("Tab 5 with Case", [])] }),
      kit("T-ORPHAN", { devices: [d("Thing 1 with Case", [])] }),
    ]);
    const f = buildFactsList(cat, new Map(["T-BARE-1", "T-BARE-2", "T-CASE", "T-ORPHAN"].map((s) => [s, sale(s)])), DEFAULT_SETTINGS, [], "US");
    const go = (chosen: Array<[string, string]>) =>
      nextStep({ flow: flowWith(), path: "device", facts: f, chosen: chosen.map(([question, option]) => ({ question, option })), enabledPaths: ALL_PATHS });
    expect(opts(go([]))).toEqual(["Tablet (3)", "Other devices (type not given by RAM) (1)"]);
    const s = q(go([["device_type", "tablet"]]));
    expect(s.question.id).toBe("case"); // one make and one model: selected automatically
    expect(opts(s)).toEqual(["Without case (2)", "With case (1)"]);
    expect(r(go([["device_type", "tablet"], ["case", "with"]])).kitSkus).toEqual(["T-CASE"]);
  });
});

describe("Component parts RAM gives no size or length (decision D11)", () => {
  test('are reached through "Not sure / show all" on Size and Length', () => {
    const cat = buildCatalog([
      product("B-SIZED", { partTypes: ["Base"], ballSize: "C" }),
      product("B-NOSIZE", { partTypes: ["Base"] }),
      product("A-SHORT", { partTypes: ["Socket Arm"], ballSize: "B", armLength: "Short" }),
      product("A-LONG", { partTypes: ["Socket Arm"], ballSize: "B", armLength: "Long" }),
      product("A-NOLEN", { partTypes: ["Socket Arm"], ballSize: "B" }),
    ]);
    const f = buildFactsList(cat, new Map(["B-SIZED", "B-NOSIZE", "A-SHORT", "A-LONG", "A-NOLEN"].map((s) => [s, sale(s)])), DEFAULT_SETTINGS, [], "US");
    const go = (chosen: Array<[string, string]>) =>
      nextStep({ flow: flowWith(), path: "component", facts: f, chosen: chosen.map(([question, option]) => ({ question, option })), enabledPaths: ALL_PATHS });
    expect(opts(go([["component_type", "base"]]))).toEqual(["C (1)", "Not sure / show all (2)"]);
    expect(r(go([["component_type", "base"], ["size", "not-sure"]])).kitSkus).toEqual(["B-NOSIZE", "B-SIZED"]);
    expect(opts(go([["component_type", "socket_arm"]]))).toEqual(["Long (1)", "Short (1)", "Not sure / show all (3)"]); // size B selected automatically
    expect(r(go([["component_type", "socket_arm"], ["length", "not-sure"]])).kitSkus).toEqual(["A-LONG", "A-NOLEN", "A-SHORT"]);
  });
});

describe("pictures staff chose for answers", () => {
  const pic = (n: number) => ({ id: `gid://shopify/MediaImage/${n}`, url: `https://cdn.shopify.com/s/files/1/${n}.png` });
  const answers = (f: QuestionFlow, path: string, id: string) => f.paths.find((p) => p.id === path)!.questions.find((x) => x.id === id)!.answers;
  const ask = (change: (f: QuestionFlow) => void, chosen: Array<[string, string]>, path = "device") =>
    q(nextStep({ flow: flowWith(change), path, facts, chosen: chosen.map(([question, option]) => ({ question, option })), enabledPaths: ["device", "vehicle", "component"] })).question;
  const shown = (s: { options: Array<{ id: string; picture?: string }> }) => Object.fromEntries(s.options.filter((o) => o.picture).map((o) => [o.id, o.picture]));

  test("go with their own answer (whatever the capitals), and no other answer gets one", () => {
    const got = ask((f) => (answers(f, "device", "device_type").pictures = { PHONE: pic(1) }), []);
    expect(got.options.length).toBeGreaterThan(1);
    expect(shown(got)).toEqual({ phone: pic(1).url });
    expect(got.options.filter((o) => "picture" in o)).toHaveLength(1);
  });

  test("devices RAM gives no type for have their own; \"Not sure\" never has one", () => {
    const got = ask((f) => {
      const a = answers(f, "device", "device_type");
      a.noValueOption = { en: "Other" };
      a.noValuePicture = pic(2);
      a.pictures = { "not-sure": pic(3) };
    }, []);
    expect(shown(got)).toEqual({ "no-type": pic(2).url });
  });

  test("an answer selected automatically keeps its picture in the breadcrumb", () => {
    const flow = flowWith((f) => {
      const a = answers(f, "device", "device_type");
      a.pictures = { Phone: pic(4) };
      a.noValueOption = undefined;
      a.hidden = ["Tablet", "Fish Finder", "Fishfinder", "Laptop"];
    });
    const s = nextStep({ flow, path: "device", facts, chosen: [], enabledPaths: ["device"] }) as QuestionStep;
    expect(s.breadcrumb[0]).toMatchObject({ question: "device_type", option: "phone", automatic: true, picture: pic(4).url });
    expect(s.breadcrumb.slice(1).some((c) => "picture" in c)).toBe(false);
  });

  test("a picture on one path isn't used on another", () => {
    const truck: Array<[string, string]> = [["year", "2021"], ["make", "ford"], ["model", "f-150"]];
    const got = ask((f) => {
      answers(f, "device", "device_type").pictures = { Tablet: pic(1) };
      answers(f, "vehicle", "device_type").pictures = { Laptop: pic(2) };
    }, truck, "vehicle");
    expect(got.options.map((o) => o.id)).toEqual(expect.arrayContaining(["laptop", "tablet"]));
    expect(shown(got)).toEqual({ laptop: pic(2).url });
  });
});

describe('phones: "With case" from RAM\'s "Supports Device With Case" label', () => {
  const TAG = "Supports Device With Case";
  const P = (model: string) => dev("Acme", model, ["Phone"]);
  const at = [loc("Car & Truck", "Dashboard")];
  const list = [
    kit("C-YES", { devices: [P("Mixed"), P("All"), dev("Acme", "Both", ["Phone", "Handheld PC"])], locations: at, tags: ["Phone", TAG] }),
    kit("C-NO", { devices: [P("Mixed"), P("None"), dev("Acme", "Both", ["Phone", "Handheld PC"])], locations: at }),
    kit("C-HOLDER", { devices: [P("Mixed")], locations: at, components: ["HOLD-YES", "BALL"] }), // only its holder has the label
    kit("C-OTHER", { devices: [P("Mixed")], locations: at, components: ["BALL-YES"] }), // the label is on a part that doesn't hold the device
    kit("C-TAB", { devices: [dev("Acme", "Slate", ["Tablet"])], locations: at, tags: [TAG] }),
    kit("C-TAB2", { devices: [dev("Acme", "Slate", ["Tablet"])], locations: at }),
    product("HOLD-YES", { solutionType: "Holders", partTypes: ["Holder"], tags: [TAG] }),
    product("BALL", { partTypes: ["Base"] }),
    product("BALL-YES", { partTypes: ["Base"], tags: [TAG] }),
  ];
  const f = buildFactsList(buildCatalog(list), new Map(list.map((p, i) => [p.sku, sale(`c${i}`)])), DEFAULT_SETTINGS, [], "US");
  const at2 = (type: string, model: string | null, ...more: Array<[string, string]>) =>
    nextStep({ flow: flowWith(), path: "device", facts: f, enabledPaths: ALL_PATHS, chosen: ([["device_type", type], ...(model ? [["model", model]] : []), ...more] as Array<[string, string]>).map(([question, option]) => ({ question, option })) });
  const caseStep = (s: StepResult) => (s.status === "error" ? null : s.trail.find((t) => t.question === "case"));

  test("asked when some kits have the label; without a case, every kit stays", () => {
    const s = at2("phone", "mixed");
    expect(q(s).question.id).toBe("case");
    expect(opts(s)).toEqual(["Without case (4)", "With case (2)"]);
    expect(r(at2("phone", "mixed", ["case", "without"])).kitSkus).toEqual(["C-HOLDER", "C-NO", "C-OTHER", "C-YES"]);
  });

  test("with a case: the labelled kits, and kits whose holder is labelled; the device keeps RAM's name", () => {
    const s = r(at2("phone", "mixed", ["case", "with"]));
    expect(s.kitSkus).toEqual(["C-HOLDER", "C-YES"]);
    expect(crumbs(s)).toContain("With case");
    expect(s.builderAnswers.map((a) => a.device)).toEqual([{ make: "Acme", model: "Mixed" }]);
  });

  test("not asked when every kit has the label, or none", () => {
    expect(caseStep(at2("phone", "all"))).toMatchObject({ outcome: "skipped" });
    expect(caseStep(at2("phone", "none"))).toMatchObject({ outcome: "automatic", answer: "Without case" });
  });

  test("other devices don't use the label", () => {
    // One tablet and one handheld PC here: their model is selected automatically.
    expect(caseStep(at2("tablet", null))).toMatchObject({ outcome: "automatic", answer: "Without case" });
    expect(caseStep(at2("handheld-pc", null))).toMatchObject({ outcome: "automatic", answer: "Without case" });
    expect(q(at2("phone", "both")).question.id).toBe("case");
  });
});

describe("make and model asked only when they change the kits (staff's choice per device type)", () => {
  const R = (model: string, best = false) => ({ ...dev(model.startsWith("Z") ? "Zed" : "Acme", model, ["Radio (Handheld)"]), best });
  const at = [loc("Car & Truck", "Dashboard")];
  const both = [R("R1"), R("Z2")];
  const same = [kit("R-A", { devices: both, locations: at }), kit("R-B", { devices: both, locations: [loc("Boat", "Rail")] }), kit("R-PHONE", { devices: [dev("Acme", "P1", ["Phone"])], locations: at })];
  const listOf = (kits: CleanProduct[], pinsHides: PinHide[] = []) => buildFactsList(buildCatalog(kits), new Map(kits.map((p, i) => [p.sku, sale(`m${i}`)])), DEFAULT_SETTINGS, pinsHides, "US");
  const onlyWhenNeeded = (types: string[]) => flowWith((f) => (f.paths.find((p) => p.id === "device")!.questions.find((x) => x.id === "device_type")!.answers.modelWhenNeeded = types));
  const RADIO = "Radio (Handheld)";
  const after = (f: ReturnType<typeof listOf>, flow = onlyWhenNeeded([RADIO]), chosen: Array<[string, string]> = [["device_type", "radio-handheld"]]) =>
    nextStep({ flow, path: "device", facts: f, enabledPaths: ALL_PATHS, chosen: chosen.map(([question, option]) => ({ question, option })) });

  test("off (as before): always asked, also when every model gets the same kits", () => {
    expect(q(after(listOf(same), flowWith())).question.id).toBe("make");
    expect(q(after(listOf(same), onlyWhenNeeded(["Phone"]))).question.id).toBe("make");
  });

  test("on, and every model gets the same kits: straight to Where, with the same kits as any model", () => {
    const f = listOf(same);
    const s = q(after(f));
    expect(s.question.id).toBe("where");
    expect(crumbs(s).slice(0, 1)).toEqual([RADIO]);
    expect(s.trail.filter((t) => ["make", "model"].includes(t.question)).map((t) => [t.outcome, t.reason])).toEqual(
      Array(2).fill(["skipped", "All 2 models get the same 2 kits, so make and model aren't asked for this device type."]),
    );
    const end: Array<[string, string]> = [["where", "car-and-truck"]];
    const skipped = r(after(f, undefined, [["device_type", "radio-handheld"], ...end]));
    const asked = r(after(f, flowWith(), [["device_type", "radio-handheld"], ["make", "zed"], ...end]));
    expect(skipped.kitSkus).toEqual(["R-A"]);
    expect(skipped.kitSkus).toEqual(asked.kitSkus);
    expect(skipped.builderAnswers).toMatchObject([{ anyModelOf: RADIO }]);
    expect(skipped.builderAnswers[0].device).toBeUndefined();
    expect(asked.builderAnswers[0].anyModelOf).toBeUndefined();
  });

  test("the results come from the same kits, and say so without naming a model", () => {
    const kits = buildCatalog(same);
    const s = r(after(listOf(same), undefined, [["device_type", "radio-handheld"], ["where", "car-and-truck"]]));
    const out = runEngine({ catalog: kits, sales: new Map(same.map((p, i) => [p.sku, sale(`m${i}`)])), answers: s.builderAnswers[0], audience: "shopper" } as Parameters<typeof runEngine>[0]);
    const mine = out.ranked.filter((k) => s.kitSkus.includes(k.sku));
    expect(mine.map((k) => k.sku)).toEqual(["R-A"]);
    expect(mine[0].reasons.map((x) => x.text)).toContain("RAM lists it for Radio (Handheld) models.");
  });

  test("a near-copy for other devices can't push out the shopper's kit", () => {
    const long = [product("H1", { partTypes: ["Holder"] }), product("ARM-L", { partTypes: ["Socket Arm"], ballSize: "B", armLength: "Long" }), product("ARM-B", { partTypes: ["Socket Arm"], ballSize: "B", armLength: "Medium" })];
    const kits = [
      kit("K-LONG", { devices: both, locations: at, components: ["H1", "ARM-L"] }),
      kit("K-MED", { devices: [dev("Acme", "P1", ["Phone"])], locations: at, components: ["H1", "ARM-B"] }),
    ];
    const sales = new Map([...kits, ...long].map((p, i) => [p.sku, sale(`m${i}`)] as const));
    const base = { catalog: buildCatalog([...kits, ...long]), sales, answers: { path: "device", market: "US", anyModelOf: RADIO }, audience: "shopper" } as Parameters<typeof runEngine>[0];
    expect(runEngine(base).ranked.map((k) => k.sku)).not.toContain("K-LONG"); // the problem
    expect(runEngine({ ...base, onlyKits: new Set(["K-LONG"]) }).ranked.map((k) => k.sku)).toEqual(["K-LONG"]);
  });

  test("a kit hidden for every model of the type: shoppers and the staff note agree", () => {
    const f = listOf(same, both.map((d, i) => ({ id: `h${i}`, action: "hide" as const, kitSku: "R-B", device: { make: d.make, model: d.model } })));
    expect(["make", "model"]).not.toContain((after(f) as { question?: { id: string } }).question?.id);
    expect(adminAnswers(flowWith(), "device", "device_type", f)!.makeModel!.find((m) => m.ramValue === RADIO)).toEqual({ ramValue: RADIO, models: 2, changes: null });
  });

  test("asked again as soon as one model gets other kits", () => {
    expect(q(after(listOf([...same, kit("R-ONE", { devices: [R("R1")], locations: at })]))).question.id).toBe("make");
  });

  test("asked when staff hid a kit for one model, or pinned one for it", () => {
    const one = { kitSku: "R-A", device: { make: "acme", model: "r1" } };
    expect(q(after(listOf(same, [{ id: "a", action: "hide", ...one }]))).question.id).toBe("make");
    expect(q(after(listOf(same, [{ id: "a", action: "pin", position: 1, ...one }]))).question.id).toBe("make");
    // A pin for another kind of device, or for every device, changes nothing here.
    expect(q(after(listOf(same, [{ id: "a", action: "pin", position: 1, kitSku: "R-A", device: { make: "Acme", model: "P1" } }]))).question.id).toBe("where");
    expect(q(after(listOf(same, [{ id: "a", action: "pin", position: 1, kitSku: "R-A", device: null }]))).question.id).toBe("where");
  });

  test("asked when RAM marks a best fit: the model then decides which kit comes first", () => {
    expect(q(after(listOf([kit("R-A", { devices: [R("R1", true), R("Z2")], locations: at }), same[1], same[2]]))).question.id).toBe("make");
  });

  test("a version with a case that gets other kits counts as a model", () => {
    const all = [...both, dev("Acme", "R1 with Case", [RADIO])];
    expect(q(after(listOf([kit("R-A", { devices: all, locations: at }), kit("R-B", { devices: both, locations: at }), same[2]]))).question.id).toBe("make");
  });

  test("an older link with a make and model still has a screen to go to", () => {
    const s = after(listOf(same), undefined, [["device_type", "radio-handheld"], ["make", "acme"], ["model", "r1"]]);
    expect(s).toMatchObject({ status: "error", code: "answer_no_longer_available", screen: { status: "question", question: { id: "where" } } });
  });

  test("what staff read: models and what they change, for each type", () => {
    const list = adminAnswers(onlyWhenNeeded([]), "device", "device_type", listOf([...same, kit("P-2", { devices: [dev("Acme", "P2", ["Phone"])], locations: at })]))!;
    expect(list.makeModel).toEqual([
      { ramValue: "Phone", models: 2, changes: "kits" },
      { ramValue: RADIO, models: 2, changes: null },
    ]);
    expect(adminAnswers(flowWith(), "vehicle", "device_type", listOf(same))!.makeModel).toBeUndefined();
    expect(adminAnswers(flowWith(), "device", "where", listOf(same))!.makeModel).toBeUndefined();
  });
});
