import { describe, expect, test } from "vitest";
import type { CleanProduct } from "../../worker/import/normalise";
import { buildCatalog } from "../catalog";
import { DEFAULT_SETTINGS, type SaleInfo } from "../types";
import { checkDeadEnds } from "./dead-ends";
import { buildFactsList } from "./facts";
import { flowChanges } from "./flow-diff";
import { checkFlow, defaultFlow, type AskCondition, type FlowQuestion, type QuestionFlow } from "./flow";
import { goneFromConditions, nextStep, questionOrder, walkFlow, type StepResult } from "./next-step";

// Staff's own questions that narrow nothing and only decide which later questions are
// asked (approved 1 Jan 2027). MADE-UP data only.
const PHONE = { make: "Acme", model: "Phone 1", types: ["Phone"], best: false, listed: true, sources: [] as never[] };
function kit(sku: string, area: string, spot: string | null, drilling: CleanProduct["drilling"], method: string): CleanProduct {
  return {
    sku, barcode: `bc-${sku}`, handle: sku, title: sku, isLegacy: false, productType: null, solutionType: "Complete kits",
    partTypes: [], ballSize: null, ballSizeSource: null, armLength: null, holePatterns: [], mountMethods: [method], drilling,
    locations: [{ area, spot }], deviceTypes: [], devices: [PHONE], vehicles: [], components: [`P-${sku}`], rawComponentCount: 0, partVariations: [], tags: [],
    ramBestTag: false, threeMonth: null, threeYear: null, ramPrice: null, warnings: [],
  };
}
const build = (products: CleanProduct[]) => {
  const sale = (v: string): SaleInfo => ({ variantIds: [v], availability: null, availableForSale: true, soldIn: { US: true, CA: true }, price: { US: 10, CA: 12 } });
  return buildFactsList(buildCatalog(products), new Map(products.map((p) => [p.sku, sale(p.sku)])), DEFAULT_SETTINGS, [], "US");
};
const facts = build([
  kit("C1", "Car & Truck", "Dashboard", "not_needed", "Suction Cup"),
  kit("C2", "Car & Truck", "Windshield", "not_needed", "Suction Cup"),
  kit("C3", "Car & Truck", "Dashboard", "required", "Drill-Down"),
  kit("B1", "Boat", "Rail", "not_needed", "Rail"),
  kit("B2", "Boat", "Console", "required", "Drill-Down"),
  kit("B3", "Boat", "Console", "not_needed", "Suction Cup"),
  kit("K1", "Kayak", "Track", "not_needed", "Track"), // Nothing to choose, nothing to drill
  { ...kit("T1", "Boat", "Rail", "not_needed", "Rail"), devices: [{ ...PHONE, model: "Tab 1", types: ["Tablet"] }] }, // So that the device type is asked
]);

const WORK = "a_work01", PERSONAL = "a_pers01", BOTH = "a_both01";
function steer(id = "q_usedfo", name = "Use", over: Partial<FlowQuestion> = {}): FlowQuestion {
  return {
    id, uses: "own", shown: true, title: { en: `${name}?` }, autoSelect: true, notSure: false, answers: { sort: "pinned_then_count", pinned: [], hidden: [], labels: {} },
    own: { name: { en: name }, answers: [[WORK, "Work"], [PERSONAL, "Personal"], [BOTH, "Both"]].map(([a, label]) => ({ id: a, label: { en: label }, keeps: [] })) }, ...over,
  };
}
const copy = <T>(x: T): T => JSON.parse(JSON.stringify(x));
const pathOf = (f: QuestionFlow) => f.paths.find((p) => p.id === "device")!;
const when = (mode: AskCondition["mode"], ...lines: Array<Array<[string, ...string[]]>>): AskCondition => ({ mode, lines: lines.map((l) => l.map(([question, ...answers]) => ({ question, answers }))) });
/** `use`: the conditions, by question. */
function flowWith(use: Record<string, AskCondition>, questions = [steer()], after = "model", stopAt = 0): QuestionFlow {
  const f = defaultFlow();
  f.settings.stopAtKits = stopAt;
  const qs = pathOf(f).questions;
  qs.splice(qs.findIndex((q) => q.id === after) + 1, 0, ...copy(questions));
  for (const [id, c] of Object.entries(use)) qs.find((q) => q.id === id)!.when = c;
  const r = checkFlow(f);
  expect(r.ok ? [] : r.problems).toEqual([]);
  return f;
}
type Given = Array<[string, string]>;
const step = (f: QuestionFlow, answers: Given, list = facts): StepResult =>
  nextStep({ flow: f, path: "device", facts: list, enabledPaths: ["device"], chosen: answers.map(([question, option]) => ({ question, option })) });
const asked = (s: StepResult) => (s.status === "question" ? s.question.id : s.status === "error" ? `error: ${s.code}` : "results");
const PH: Given = [["device_type", "phone"]];
const SKIP_SPOT = { spot: when("skip", [["q_usedfo", PERSONAL]]) };

describe("a question that only decides what comes next", () => {
  const f = flowWith(SKIP_SPOT);
  test("is asked with staff's answers in their order, every answer with every kit, and no \"Not sure\"", () => {
    const s = step(f, PH);
    expect(s.status === "question" && s.question).toEqual({
      id: "q_usedfo", title: "Use?", help: null, steers: true,
      options: [{ id: WORK, label: "Work", kits: 7 }, { id: PERSONAL, label: "Personal", kits: 7 }, { id: BOTH, label: "Both", kits: 7 }],
    });
  });
  test("keeps every kit, and its answer decides", () => {
    const work = step(f, [...PH, ["q_usedfo", WORK], ["where", "boat"]]);
    const personal = step(f, [...PH, ["q_usedfo", PERSONAL], ["where", "boat"]]);
    expect([asked(work), asked(personal)]).toEqual(["spot", "drilling"]);
    expect(personal.status !== "error" && personal.kitSkus).toEqual(["B1", "B2", "B3"]);
  });
  test("leaves nothing for swapping a part to obey", () => {
    const s = step(f, [...PH, ["q_usedfo", PERSONAL], ["where", "boat"], ["drilling", "ok"]]);
    expect(s.status === "results" && s.kept).toBeUndefined();
  });
  test("isn't asked until a later question uses it, and isn't in the step bar then", () => {
    const g = flowWith({});
    const s = step(g, PH);
    expect(asked(s)).toBe("where");
    expect(s.status !== "error" && questionOrder(g, s)).not.toContain("q_usedfo");
    const start = step(g, []);
    expect(start.status !== "error" && questionOrder(g, start)).not.toContain("q_usedfo");
    expect(start.status !== "error" && questionOrder(f, step(f, []) as never)).toContain("q_usedfo");
  });
  test("isn't asked when a hidden question is the only one that uses it", () => {
    const g = flowWith(SKIP_SPOT);
    pathOf(g).questions.find((q) => q.id === "spot")!.shown = false;
    expect(asked(step(g, PH))).toBe("where");
  });
  test("isn't asked when the question it decides wouldn't be asked anyway", () => {
    const g = flowWith(SKIP_SPOT, [steer()], "where");
    expect(asked(step(g, [...PH, ["where", "boat"]]))).toBe("q_usedfo");
    expect(asked(step(g, [...PH, ["where", "kayak"]]))).toBe("results");
    const d = flowWith({ drilling: when("only", [["q_usedfo", WORK]]) }, [steer()], "spot");
    expect(asked(step(d, [...PH, ["where", "boat"], ["spot", "boat--console"]]))).toBe("q_usedfo");
    expect(asked(step(d, [...PH, ["where", "boat"], ["spot", "boat--rail"]]))).toBe("results");
  });
  test("isn't asked when another answer decided already", () => {
    const g = flowWith({ spot: when("skip", [["where", "Boat"]], [["q_usedfo", PERSONAL]]) }, [steer()], "where");
    expect(asked(step(g, [...PH, ["where", "boat"]]))).toBe("drilling");
    expect(asked(step(g, [...PH, ["where", "car-and-truck"]]))).toBe("q_usedfo");
    const both = flowWith({ spot: when("skip", [["where", "Boat"], ["q_usedfo", PERSONAL]]) }, [steer()], "where");
    expect([asked(step(both, [...PH, ["where", "boat"]])), asked(step(both, [...PH, ["where", "car-and-truck"]]))]).toEqual(["q_usedfo", "spot"]);
  });
  test("isn't asked when the other answer its condition needs can't be given any more", () => {
    const g = flowWith({ spot: when("skip", [["where", "Kayak"], ["q_usedfo", PERSONAL]]) });
    expect(asked(step(g, PH))).toBe("q_usedfo");
    expect(asked(step(g, [["device_type", "tablet"]]))).not.toBe("q_usedfo");
    const noKayak = build([kit("C1", "Car & Truck", "Dashboard", "not_needed", "Suction Cup"), kit("C2", "Car & Truck", "Windshield", "not_needed", "Suction Cup"), kit("B1", "Boat", "Rail", "not_needed", "Rail"), { ...kit("K1", "Kayak", "Track", "not_needed", "Track"), devices: [{ ...PHONE, model: "Tab 1", types: ["Tablet"] }] }]);
    expect(asked(step(g, PH, noKayak))).toBe("where");
  });
  test("is asked when it decides drilling with one answer left that isn't selected by itself", () => {
    const g = flowWith({ drilling: when("skip", [["q_usedfo", PERSONAL]]) }, [steer()], "where");
    const kayak: Given = [...PH, ["where", "kayak"]];
    expect(asked(step(g, kayak))).toBe("results");
    Object.assign(pathOf(g).questions.find((q) => q.id === "drilling")!, { autoSelect: false, notSure: false }).answers.hidden = ["ok"];
    expect(asked(step(g, kayak))).toBe("q_usedfo");
    expect([WORK, PERSONAL].map((a) => asked(step(g, [...kayak, ["q_usedfo", a]])))).toEqual(["drilling", "results"]);
  });
  test("is asked when it decides the place, and another place is hidden: that limits the spots", () => {
    const places = (a: string, x: string, b: string, y: string) => ({ locations: [{ area: a, spot: x }, { area: b, spot: y }] });
    const list = build([{ ...kit("X1", "", null, "not_needed", "Rail"), ...places("Car & Truck", "Dash", "Boat", "Rail") }, { ...kit("X2", "", null, "not_needed", "Rail"), ...places("Car & Truck", "Wind", "Boat", "Console") }]);
    const g = flowWith({ where: when("skip", [["q_usedfo", PERSONAL]]) });
    Object.assign(pathOf(g).questions.find((q) => q.id === "where")!, { notSure: false }).answers.hidden = ["Boat"];
    expect(asked(step(g, [], list))).toBe("q_usedfo");
    const spots = (a: string) => { const s = step(g, [["q_usedfo", a]], list); return s.status === "question" && s.question.options.map((o) => o.id); };
    expect(spots(WORK)).not.toContain("boat--rail");
    expect(spots(PERSONAL)).toContain("boat--rail");
  });
  test("is asked when it decides Device type on the Vehicle path, which is asked even when it changes nothing", () => {
    const FORD = { make: "Ford", model: "F-150", yearFrom: 2020, yearTo: 2020, kind: "car_truck" as const, best: false };
    const list = build(["A", "B", "C", "D"].map((s, i) => ({ ...kit(s, "Car & Truck", i % 2 ? "Dash" : "Wind", "not_needed", "Rail"), devices: [], deviceTypes: ["Phone", "Tablet"], vehicles: [FORD] })));
    const f = defaultFlow();
    const qs = f.paths.find((p) => p.id === "vehicle")!.questions;
    qs.splice(3, 0, steer());
    qs.find((q) => q.uses === "device.type")!.when = when("skip", [["q_usedfo", PERSONAL]]);
    expect(checkFlow(f).ok).toBe(true);
    const go = (chosen: Given) => {
      let s = nextStep({ flow: f, path: "vehicle", facts: list, enabledPaths: ["vehicle"], chosen: chosen.map(([question, option]) => ({ question, option })) });
      // The vehicle first, whatever of it is asked
      for (let i = 0; i < 3 && s.status === "question" && s.question.id !== "q_usedfo" && !chosen.some(([q]) => q === "q_usedfo"); i++) {
        chosen = [...chosen, [s.question.id, s.question.options[0].id]];
        s = nextStep({ flow: f, path: "vehicle", facts: list, enabledPaths: ["vehicle"], chosen: chosen.map(([question, option]) => ({ question, option })) });
      }
      return { s, chosen };
    };
    const first = go([]);
    expect(asked(first.s)).toBe("q_usedfo");
    expect([WORK, PERSONAL].map((a) => asked(go([...first.chosen, ["q_usedfo", a]]).s))).toEqual(["device_type", "spot"]);
  });
  test("one can decide another, as long as the last one decides something", () => {
    const two = [steer(), steer("q_second", "Second", { when: when("only", [["q_usedfo", WORK]]) })];
    const g = flowWith({ spot: when("skip", [["q_second", BOTH]]) }, two);
    expect(asked(step(g, PH))).toBe("q_usedfo");
    expect(asked(step(g, [...PH, ["q_usedfo", WORK]]))).toBe("q_second");
    expect(asked(step(g, [...PH, ["q_usedfo", PERSONAL]]))).toBe("where");
    expect(asked(step(flowWith({}, two), PH))).toBe("where");
  });
  test("few kits left: the questions stop before it", () => expect(asked(step(flowWith({ spot: when("skip", [["q_usedfo", PERSONAL]]) }, [steer()], "where", 3), [...PH, ["where", "boat"]]))).toBe("drilling"));
  test("RAM's data can't make its answers go", () => expect(goneFromConditions(f, "device", facts).size).toBe(0));
});

describe("links made before", () => {
  test("its answer is left out quietly when it isn't asked any more, and the others still count", () => {
    for (const g of [flowWith({}), flowWith(SKIP_SPOT, [steer()], "model", 7)]) {
      const s = step(g, [...PH, ["q_usedfo", WORK]]);
      expect(asked(s)).toBe(asked(step(g, PH)));
      expect(s.status !== "error" && s.unused).toEqual([{ question: "q_usedfo", title: "", option: WORK }]);
    }
    expect(asked(step(flowWith({}), [...PH, ["q_usedfo", WORK], ["where", "boat"]]))).toBe("spot");
  });
});

/* The reference: the same list without the question, with its answer already worked into the conditions. */
function decided(f: QuestionFlow, id: string, answer: string): QuestionFlow {
  const g = copy(f);
  const p = pathOf(g);
  p.questions = p.questions.filter((q) => q.id !== id);
  for (const q of p.questions) {
    if (!q.when) continue;
    const lines = q.when.lines.filter((l) => l.every((x) => x.question !== id || x.answers.includes(answer))).map((l) => l.filter((x) => x.question !== id));
    const always = lines.some((l) => !l.length);
    if (always || !lines.length) {
      if (always === (q.when.mode === "skip")) q.shown = false;
      delete q.when;
    } else q.when.lines = lines;
  }
  return g;
}
describe("asked exactly when it matters", () => {
  const LISTS: Array<[string, QuestionFlow]> = [
    ["skip the spot", flowWith(SKIP_SPOT)],
    ["after the place", flowWith(SKIP_SPOT, [steer()], "where")],
    ["ask the place only for work", flowWith({ where: when("only", [["q_usedfo", WORK]]) })],
    ["with a later answer", flowWith({ drilling: when("skip", [["q_usedfo", PERSONAL], ["where", "Boat"]], [["q_usedfo", BOTH], ["spot", "Car & Truck>Dashboard"]]) })],
    ["either one", flowWith({ spot: when("skip", [["where", "Boat"]], [["q_usedfo", WORK]]) })],
    ["two questions use it", flowWith({ spot: when("only", [["q_usedfo", WORK, BOTH]]), drilling: when("skip", [["q_usedfo", PERSONAL]]) })],
    ["few kits left", flowWith({ drilling: when("skip", [["q_usedfo", PERSONAL]]) }, [steer()], "model", 3)],
  ];
  test.each(LISTS)("%s: every route ends as if the answer had been known from the start", (_name, f) => {
    let routes = 0, withIt = 0, without = 0;
    const refs = new Map([WORK, PERSONAL, BOTH].map((a) => [a, decided(f, "q_usedfo", a)]));
    const go = (answers: Given) => {
      const s = step(f, answers);
      expect(s.status).not.toBe("error");
      if (s.status === "question") {
        for (const o of s.question.options) if (o.kits) go([...answers, [s.question.id, o.id]]);
        return;
      }
      routes++;
      const given = answers.find(([q]) => q === "q_usedfo")?.[1];
      if (given) withIt++;
      else without++;
      // Never asked: then no answer may have made a difference.
      for (const a of given ? [given] : refs.keys()) {
        const r = step(refs.get(a)!, answers.filter(([q]) => q !== "q_usedfo"));
        expect([r.status, r.status === "results" && r.kitSkus], JSON.stringify([answers, a])).toEqual(["results", s.status === "results" && s.kitSkus]);
      }
    };
    go([]);
    expect(routes).toBe(withIt + without);
    expect(withIt).toBeGreaterThan(0);
  });
  test.each(LISTS)("%s: the check before publishing finds the same ends, without trying answers that mean the same", (_name, f) => {
    const ends = new Set<string>();
    const go = (answers: Given) => {
      const s = step(f, answers);
      if (s.status === "question") for (const o of s.question.options) if (o.kits) go([...answers, [s.question.id, o.id]]);
      if (s.status === "results") ends.add(s.kitSkus.join());
    };
    go([]);
    const walked = new Set<string>();
    walkFlow(f, "device", facts, { results: (e) => walked.add([...e.skus].sort().join()) });
    expect([...walked].sort()).toEqual([...ends].sort());
  });
});

describe("the checker, the warnings and the list of changes", () => {
  const problems = (change: (q: FlowQuestion) => void) => {
    const f = flowWith(SKIP_SPOT);
    change(pathOf(f).questions.find((q) => q.id === "q_usedfo")!);
    const r = checkFlow(f);
    return r.ok ? [] : r.problems;
  };
  test("its answers choose no kits and it has no \"Not sure\"; a wrong detail is still refused", () => {
    expect(problems((q) => (q.own!.answers[0].keeps = ["Rail"]))).toEqual([expect.stringContaining("answer 1 chooses kits, but this question only decides which later questions are asked.")]);
    expect(problems((q) => Object.assign(q, { notSure: true, notSureLabel: { en: "Not sure" } }))).toEqual([expect.stringContaining('"Not sure / show all" must be off')]);
    expect(problems((q) => Object.assign(q.own!, { detail: null }))[0]).toContain("must be on");
  });
  test("a condition on the \"Not sure\" it doesn't have is refused", () => {
    const f = flowWith(SKIP_SPOT);
    pathOf(f).questions.find((q) => q.id === "spot")!.when = when("skip", [["q_usedfo", "not-sure"]]);
    const r = checkFlow(f);
    expect(r.ok ? [] : r.problems).toEqual([expect.stringContaining('"Exact spot" has a condition that uses "Not sure" of "Use"')]);
  });
  const told = (f: QuestionFlow, list = facts) => checkDeadEnds(f, list, ["device"]).findings.filter((x) => x.question === "q_usedfo").map((x) => x.text);
  test("staff are told when nothing uses it, or nobody is ever asked it", () => {
    expect(told(flowWith({}))).toEqual(['"Use?" (Use) on the Device path: no later question that shoppers get uses its answers, so they are never asked it. Use them with "When to ask" on a later question.']);
    expect(told(flowWith({}, [steer("q_usedfo", "Use", { when: when("skip", [["device_type", "Phone"]]) })]))).toEqual([expect.stringContaining("no later question that shoppers get uses its answers")]);
    expect(told(flowWith({ drilling: when("skip", [["q_usedfo", PERSONAL]]) }), build([kit("B1", "Boat", "Rail", "not_needed", "Rail"), kit("K1", "Kayak", "Track", "not_needed", "Track")]))).toEqual([expect.stringContaining("no shopper is ever asked it.")]);
    expect(told(flowWith({}, [steer(), steer("q_second", "Second", { when: when("only", [["q_usedfo", WORK]]) })]))).toEqual([expect.stringContaining("no later question that shoppers get")]);
    expect(told(flowWith(SKIP_SPOT))).toEqual([]);
  });
  test("every change is a line", () => {
    const f = flowWith(SKIP_SPOT);
    expect(flowChanges(flowWith({}, []), f)).toContain('"Use?" is called "Use" in the progress bar. Its answers ("Work", "Personal", "Both") keep all kits and only decide which later questions are asked (Device path)');
    expect(flowChanges(flowWith({}, []), f).join()).not.toContain("Not sure");
    const g = copy(f);
    Object.assign(pathOf(g).questions.find((q) => q.id === "q_usedfo")!, { notSure: true, notSureLabel: { en: "Not sure" } }).own!.detail = "mount";
    pathOf(g).questions.find((q) => q.id === "q_usedfo")!.own!.answers.forEach((a) => (a.keeps = ["Rail"]));
    expect(flowChanges(f, g).join("\n")).toContain("now go by mounting method");
    expect(flowChanges(g, f)).toContain('The answers of "Use?" now keep all kits and only decide which later questions are asked (Device path)');
    const more = copy(f);
    pathOf(more).questions.find((q) => q.id === "q_usedfo")!.own!.answers.push({ id: "a_other1", label: { en: "Other" }, keeps: [] });
    expect(flowChanges(f, more)).toEqual(['"Use?": new answer "Other" (Device path)']);
  });
});
