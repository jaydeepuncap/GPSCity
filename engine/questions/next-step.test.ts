import { describe, expect, test } from "vitest";
import type { CleanProduct } from "../../worker/import/normalise";
import { buildCatalog } from "../catalog";
import { runEngine } from "../run";
import { DEFAULT_SETTINGS, type PinHide, type SaleInfo } from "../types";
import { buildFactsList } from "./facts";
import { defaultFlow, type QuestionFlow } from "./flow";
import { MAX_ANSWERS, nextStep, slug, type ChosenAnswer, type QuestionStep, type ResultsStep, type StepResult } from "./next-step";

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
const opts = (s: StepResult) => q(s).question.options.map((o) => `${o.label} (${o.kits})`);
const crumbs = (s: StepResult) => (s.status === "error" ? [] : s.breadcrumb.map((c) => `${c.label}${c.automatic ? " [auto]" : ""}`));

describe("Device path", () => {
  test("Device type: only types with kits, merged spellings, 'Other devices' last; Radio (Console) never shown", () => {
    const s = q(step("device", []));
    expect(s.question.id).toBe("device_type");
    expect(opts(s)).toEqual(["Phone (6)", "Fish Finder (1)", "Tablet (1)", "Other devices (type not given by RAM) (1)"]);
    expect(s.question.options.map((o) => o.id)).toEqual(["phone", "fish-finder", "tablet", "no-type"]);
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
    expect(opts(step("device", [...a, ["spot", "not-sure"]]))).toEqual(["Drilling is OK (2)", "No drilling (1)"]);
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
    const viaTablet = r(step("device", [["device_type", "tablet"]]));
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
    expect(s.trail.filter((t) => t.outcome === "not_reached").map((t) => t.question)).toEqual(["model", "case", "where", "spot", "drilling"]);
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
    const s = r(step("vehicle", [["year", "2021"], ["make", "kenworth"]]));
    expect(s.trail.find((t) => t.question === "model")).toMatchObject({ outcome: "automatic", options: [{ id: "t680", label: "T680", kits: 2 }] });
  });

  test("a single model is selected automatically, then device type", () => {
    const s = r(step("vehicle", [["year", "2021"], ["make", "kenworth"]]));
    expect(crumbs(s)).toEqual(["2021", "Kenworth", "T680 [auto]", "Laptop [auto]", "Dashboard [auto]"]);
    expect(s.kitSkus).toEqual(["V3", "V4"]);
    expect(s.builderAnswers[0]).toMatchObject({ vehicle: { year: 2021, make: "Kenworth", model: "T680" }, deviceType: "Laptop" });
  });

  test("device type: kits with no type come under 'Other devices'", () => {
    expect(opts(step("vehicle", [["year", "2019"]]))).toEqual(["Ford (1)", "Kenworth (1)"]); // "All Kenworth Trucks" covers 2015–2025
    const s = r(step("vehicle", [["year", "2019"], ["make", "ford"]]));
    expect(crumbs(s)).toEqual(["2019", "Ford", "Ranger [auto]", "Other devices (type not given by RAM) [auto]", "Floor [auto]"]);
    expect(s.builderAnswers[0].deviceType).toBeUndefined();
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
    expect(step("device", [["device_type", "banana"]])).toMatchObject({ status: "error", code: "invalid_answer", message: '"banana" isn\'t an answer to "Select Device Type".' });
  });
  test("an answer that exists elsewhere but not here gives the last screen that works", () => {
    const s = step("device", [["device_type", "tablet"], ["make", "bolt"]]);
    expect(s).toMatchObject({ status: "error", code: "answer_no_longer_available" });
    expect(s.status === "error" && s.screen?.status).toBe("results");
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
            expect(o.kits).toBeGreaterThan(0);
            const next = nextStep({ flow, path, facts, chosen: [...chosen, { question: s.question.id, option: o.id }], enabledPaths: ALL_PATHS });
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
