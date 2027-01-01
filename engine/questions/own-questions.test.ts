import { describe, expect, test } from "vitest";
import type { CleanProduct } from "../../worker/import/normalise";
import { buildCatalog } from "../catalog";
import { DEFAULT_SETTINGS, type SaleInfo } from "../types";
import { adminAnswers } from "./answers";
import { conditionText } from "./conditions";
import { checkDeadEnds } from "./dead-ends";
import { buildFactsList } from "./facts";
import { flowChanges } from "./flow-diff";
import { NOT_SURE, checkFlow, defaultFlow, type FlowQuestion, type KitDetail, type QuestionFlow } from "./flow";
import { goneFromConditions, nextStep, questionOrder, walkFlow, type StepResult } from "./next-step";
import { reachableKits } from "./reach";

// Questions staff made themselves (approved 1 Jan 2027). MADE-UP data only.
function product(sku: string, over: Partial<CleanProduct> = {}): CleanProduct {
  return {
    sku, barcode: `bc-${sku}`, handle: sku, title: sku, isLegacy: false, productType: null, solutionType: "Components",
    partTypes: [], ballSize: null, ballSizeSource: null, armLength: null, holePatterns: [], mountMethods: [], drilling: "unknown",
    locations: [], deviceTypes: [], devices: [], vehicles: [], components: [], rawComponentCount: 0, partVariations: [], tags: [],
    ramBestTag: false, threeMonth: null, threeYear: null, ramPrice: null, warnings: [], ...over,
  };
}
const PHONE = { make: "Acme", model: "Phone 1", types: ["Phone"], best: false, listed: true, sources: [] as never[] };
const FORD = { make: "Ford", model: "F-150", yearFrom: 2020, yearTo: 2022, kind: "car_truck" as const, best: false };
const kit = (sku: string, method: string | null, area: string, over: Partial<CleanProduct> = {}) =>
  product(sku, {
    solutionType: "Complete kits", components: [`P-${sku}`], devices: [PHONE], locations: [{ area, spot: null }],
    mountMethods: method ? [method] : [], drilling: method === null ? "unknown" : method === "Drill-Down" ? "required" : "not_needed", ...over,
  });
const build = (products: CleanProduct[]) => {
  const sale = (v: string): SaleInfo => ({ variantIds: [v], availability: null, availableForSale: true, soldIn: { US: true, CA: true }, price: { US: 10, CA: 12 } });
  return buildFactsList(buildCatalog(products), new Map(products.map((p) => [p.sku, sale(p.sku)])), DEFAULT_SETTINGS, [], "US");
};
const facts = build([
  product("ARM-S", { partTypes: ["Socket Arm"], armLength: "Short", ballSize: "C" }),
  kit("S1", "Suction Cup", "Car & Truck", { ballSize: "B", components: ["ARM-S"] }),
  kit("S2", "suction cup ", "Boat", { armLength: "Long" }),
  kit("R1", "Rail", "Boat", { ballSize: "C" }),
  kit("D1", "Drill-Down", "Car & Truck"),
  kit("D2", "Drill-Down", "Boat"),
  kit("X1", null, "Boat"), // RAM doesn't say how it mounts
  kit("L1", "Drill-Down", "Car & Truck", { devices: [], deviceTypes: ["Laptop"], vehicles: [FORD] }),
  kit("L2", "Suction Cup", "Car & Truck", { devices: [], deviceTypes: ["Laptop"], vehicles: [FORD] }),
]);

const answer = (id: string, label: string, ...keeps: string[]) => ({ id, label: { en: label }, keeps });
function own(id: string, name: string, detail: KitDetail, answers: ReturnType<typeof answer>[], over: Partial<FlowQuestion> = {}): FlowQuestion {
  return {
    id, uses: "own", own: { name: { en: name }, detail, answers }, shown: true, title: { en: `${name}?` }, autoSelect: true,
    notSure: true, notSureLabel: { en: "Not sure / show all" }, answers: { sort: "pinned_then_count", pinned: [], hidden: [], labels: {} }, ...over,
  };
}
const ATTACH = own("q_attach", "Attachment", "mount", [answer("a_rail01", "Rail", "Rail"), answer("a_suck01", "Suction", "Suction Cup"), answer("a_screw1", "Screws", "Drill-Down")]);
const copy = <T>(x: T): T => JSON.parse(JSON.stringify(x));
const pathOf = (f: QuestionFlow, id = "device") => f.paths.find((p) => p.id === id)!;
/** The default list with these questions after `after`. */
function raw(questions: FlowQuestion[], after = "model", path = "device"): QuestionFlow {
  const f = defaultFlow();
  f.settings.stopAtKits = 0;
  const qs = pathOf(f, path).questions;
  qs.splice(qs.findIndex((q) => q.id === after) + 1, 0, ...copy(questions));
  return f;
}
const problems = (f: unknown) => {
  const r = checkFlow(f);
  return r.ok ? [] : r.problems;
};
function withOwn(...args: Parameters<typeof raw>): QuestionFlow {
  const f = raw(...args);
  expect(problems(f)).toEqual([]);
  return f;
}
type Given = Array<[string, string]>;
const step = (f: QuestionFlow, answers: Given, path = "device"): StepResult =>
  nextStep({ flow: f, path, facts, enabledPaths: ["device", "vehicle"], chosen: answers.map(([question, option]) => ({ question, option })) });
const skus = (s: StepResult) => (s.status === "error" ? s.code : s.kitSkus);
const asked = (s: StepResult) => (s.status === "question" ? s.question.id : s.status === "error" ? `error: ${s.code}` : "results");
const PH: Given = [["device_type", "phone"]];

describe("kit details", () => {
  const of = (sku: string) => facts.kits.find((k) => k.sku === sku)!.details;
  test("two arms: both lengths count, also when RAM gives no length for the first", () => {
    const arms = build([
      product("A-0", { partTypes: ["Socket Arm"] }), product("A-S", { partTypes: ["Socket Arm"], armLength: "Short" }), product("A-L", { partTypes: ["Socket Arm"], armLength: "Long" }),
      kit("K-SL", "Rail", "Boat", { components: ["A-S", "A-L"] }), kit("K-0L", "Rail", "Boat", { components: ["A-0", "A-L"] }),
    ]);
    expect(Object.fromEntries(arms.kits.map((k) => [k.sku, k.details!.arm]))).toEqual({ "K-SL": ["Long", "Short"], "K-0L": ["Long"] });
  });
  test("the kit's own value first, then its parts'; what RAM doesn't give is left out", () => {
    expect(of("S1")).toEqual({ mount: ["Suction Cup"], ball: ["B"], arm: ["Short"] });
    expect(of("R1")).toEqual({ mount: ["Rail"], ball: ["C"] });
    expect(of("X1")).toEqual({});
  });
});

describe("a question of staff's own", () => {
  const f = withOwn([ATTACH]);
  test("is asked where staff put it, with their answers in their order and the kits behind each", () => {
    const s = step(f, PH);
    expect(s.status === "question" && s.question).toMatchObject({
      id: "q_attach",
      title: "Attachment?",
      options: [
        { id: "a_rail01", label: "Rail", kits: 1 },
        { id: "a_suck01", label: "Suction", kits: 2 },
        { id: "a_screw1", label: "Screws", kits: 2 },
        { id: NOT_SURE, label: "Not sure / show all", kits: 6 },
      ],
    });
  });
  test("keeps the kits with one of the answer's values; \"Not sure\" keeps every kit, also one RAM says nothing about", () => {
    expect(skus(step(f, [...PH, ["q_attach", "a_suck01"]]))).toEqual(["S1", "S2"]);
    expect(skus(step(f, [...PH, ["q_attach", NOT_SURE]]))).toEqual(["D1", "D2", "R1", "S1", "S2", "X1"]);
    const two = withOwn([own("q_attach", "Attachment", "mount", [answer("a_loose1", "No tools", "Rail", "Suction Cup"), answer("a_screw1", "Screws", "Drill-Down")])]);
    expect(skus(step(two, [...PH, ["q_attach", "a_loose1"]]))).toEqual(["R1", "S1", "S2"]);
  });
  test("an answer without a kit isn't offered; a question that changes nothing isn't asked", () => {
    const s = step(withOwn([ATTACH], "where"), [...PH, ["where", "car-and-truck"]]);
    expect(s.status === "question" && s.question.options.map((o) => o.id)).toEqual(["a_suck01", "a_screw1", NOT_SURE]);
    const none = withOwn([own("q_attach", "Attachment", "mount", [answer("a_glue01", "Glue", "Adhesive"), answer("a_magnet", "Magnet", "Magnetic")])]);
    const t = step(none, PH);
    expect(asked(t)).toBe("where");
    expect(t.status !== "error" && t.trail.find((x) => x.question === "q_attach")).toMatchObject({ outcome: "skipped", reason: "None of its answers keeps any of the 6 kits left." });
  });
  test("two of them, by the same detail, don't get in each other's way", () => {
    const again = own("q_second", "Tools", "mount", [answer("a_rail01", "None", "Rail", "Suction Cup"), answer("a_screw1", "A drill", "Drill-Down")]);
    const two = withOwn([ATTACH, again]);
    expect(skus(step(two, [...PH, ["q_attach", NOT_SURE], ["q_second", "a_rail01"]]))).toEqual(["R1", "S1", "S2"]);
    expect(skus(step(two, [...PH, ["q_attach", "a_rail01"]]))).toEqual(["R1"]);
  });
  test("works on the Vehicle path, and for a laptop before its vehicle", () => {
    const v = withOwn([ATTACH], "model", "vehicle");
    const ford: Given = [["year", "2021"], ["model", "f-150"]]; // One make: answered by itself.
    expect(skus(step(v, [...ford, ["q_attach", "a_suck01"]], "vehicle"))).toEqual(["L2"]);
    const s = step(f, [["device_type", "laptop"]]);
    expect(asked(s)).toBe("q_attach");
    expect(s.status !== "error" && questionOrder(f, s).slice(0, 4)).toEqual(["device_type", "make", "model", "q_attach"]);
    expect(skus(step(f, [["device_type", "laptop"], ["q_attach", "a_screw1"]]))).toEqual(["L1"]);
  });
  test("can decide whether a later question is asked", () => {
    const c = raw([ATTACH]);
    pathOf(c).questions.find((q) => q.id === "where")!.when = { mode: "skip", lines: [[{ question: "q_attach", answers: ["a_suck01"] }]] };
    expect(problems(c)).toEqual([]);
    const where = pathOf(c).questions.find((q) => q.id === "where")!;
    expect(conditionText(c, pathOf(c), where)).toBe("skipped when Attachment is Suction");
    const s = step(c, [...PH, ["q_attach", "a_suck01"]]);
    expect(s.status !== "error" && questionOrder(c, s)).not.toContain("where");
    expect(asked(step(c, [...PH, ["q_attach", "a_screw1"]]))).toBe("where");
    expect(asked(step(c, [...PH, ["q_attach", NOT_SURE]]))).toBe("where");
  });
  test("a condition on an answer no kit has any more can't be decided: the question is asked, and staff are told", () => {
    const glue = copy(ATTACH);
    glue.own!.answers.push(answer("a_glue01", "Glue", "Adhesive"));
    const c = raw([glue]);
    pathOf(c).questions.find((q) => q.id === "where")!.when = { mode: "only", lines: [[{ question: "q_attach", answers: ["a_glue01"] }]] };
    expect(asked(step(c, [...PH, ["q_attach", "a_screw1"]]))).toBe("where");
    expect([...goneFromConditions(c, "device", facts)]).toEqual([["where", [{ question: "q_attach", answer: "a_glue01" }]]]);
    expect(checkDeadEnds(c, facts, ["device"]).findings.map((x) => x.text).join("\n")).toContain('has a condition on "Glue". No kit on offer has it right now.');
  });
  test("an answer without kits is listed for staff, in their words, and the check before publishing says so", () => {
    const text = (f: QuestionFlow) => checkDeadEnds(f, facts, ["device"]).findings.filter((x) => x.question === "q_attach").map((x) => [x.level, x.text]);
    // X1: RAM doesn't say how it mounts (approved with "Add question": staff are told about kits in no answer).
    const out = ["warning", '"Attachment?" (Attachment) on the Device path: 1 kit that shoppers can reach on this path is in none of its answers. It is found only under "Not sure / show all".'];
    expect(text(withOwn([ATTACH]))).toEqual([out]);
    const some = copy(ATTACH);
    some.own!.answers.push(answer("a_glue01", "Glue", "Adhesive", "Tape"));
    const f = withOwn([some]);
    expect(adminAnswers(f, "device", "q_attach", facts)!.answers.find((a) => a.noKits)).toMatchObject({ ramValue: "a_glue01", label: "Glue", id: "" });
    expect(text(f)).toEqual([out, ["warning", '"Attachment?" (Attachment) on the Device path: no kit right now has what the answer "Glue" keeps ("Adhesive", "Tape"), so shoppers don\'t see it.']]);
    const none = own("q_attach", "Attachment", "mount", [answer("a_glue01", "Glue", "Adhesive"), answer("a_magnet", "Magnet", "Magnetic")]);
    expect(text(withOwn([none]))).toEqual([["warning", '"Attachment?" (Attachment) on the Device path: none of its answers has a kit right now, so shoppers are never asked it.']]);
    none.when = { mode: "skip", lines: [[{ question: "where", answers: ["Boat"] }]] };
    expect(text(withOwn([none], "where")).filter(([, t]) => t.includes("ever asked"))).toEqual([["warning", expect.stringContaining("none of its answers has a kit right now")]]);
  });
  test("staff are told when no shopper is ever asked it where it stands", () => {
    const told = (f: QuestionFlow) => checkDeadEnds(f, facts, ["device"]).findings.filter((x) => x.text.includes("no shopper is ever asked it.")).map((x) => x.text.endsWith("Try moving it up."));
    const f = withOwn([ATTACH]);
    expect(told(f)).toEqual([]);
    f.settings.stopAtKits = 50;
    expect(told(f)).toEqual([false]); // already in the first place it can have
    const later = withOwn([ATTACH], "where");
    later.settings.stopAtKits = 50;
    expect(told(later)).toEqual([true]);
  });
  test("only the kits shoppers can reach on the path count: another path's kits neither fill an answer nor miss one", () => {
    const ids = (path: string) => reachableKits(defaultFlow(), path, facts).map((k) => k.sku);
    expect(ids("vehicle")).toEqual(["L1", "L2"]);
    expect(ids("device")).toEqual(facts.kits.map((k) => k.sku));
    const on = (q: FlowQuestion) => checkDeadEnds(withOwn([q], "model", "vehicle"), facts, ["device", "vehicle"]).findings.filter((x) => x.question === "q_attach").map((x) => x.text);
    expect(on(ATTACH)).toEqual(['"Attachment?" (Attachment) on the Vehicle path: no kit right now has what the answer "Rail" keeps ("Rail"), so shoppers don\'t see it.']);
    const boat = own("q_attach", "Attachment", "mount", [answer("a_rail01", "Rail", "Rail"), answer("a_rail02", "Rail too", "rail")], { when: { mode: "skip", lines: [[{ question: "device_type", answers: ["Laptop"] }]] } });
    expect(checkDeadEnds(withOwn([boat], "device_type", "vehicle"), facts, ["vehicle"]).findings.filter((x) => x.question === "q_attach" && !x.condition).map((x) => x.text)).toEqual(['"Attachment?" (Attachment) on the Vehicle path: none of its answers has a kit right now, so shoppers are never asked it.']);
  });
  test("counting stops at the locked questions, and finds the same kits as walking every question", () => {
    for (const path of ["device", "vehicle"]) {
      const all = new Set<string>();
      walkFlow(f, path, facts, { results: (e) => e.skus.forEach((s) => all.add(s)) });
      expect(reachableKits(f, path, facts).map((k) => k.sku)).toEqual(facts.kits.filter((k) => all.has(k.sku)).map((k) => k.sku));
    }
  });
  test("the results say what the answers keep, for swapping a part; nothing for \"Not sure\" or without such questions", () => {
    const done = (...given: Given) => step(f, [...PH, ...given, ["where", "car-and-truck"], ["drilling", NOT_SURE]]) as { status: string; kept?: unknown };
    const stop = copy(f);
    stop.settings.stopAtKits = 3;
    expect(step(stop, [...PH, ["q_attach", "a_suck01"]])).toMatchObject({ status: "results", kept: [{ detail: "mount", values: ["suction cup"] }] });
    expect(done(["q_attach", NOT_SURE]).kept).toBeUndefined();
  });
  test("the check before publishing walks it, and the answer list for staff counts it", () => {
    const sum = walkFlow(f, "device", facts, {})!;
    expect(sum.truncated).toBe(false);
    expect(checkDeadEnds(f, facts, ["device", "vehicle"]).ok).toBe(true);
    const list = adminAnswers(f, "device", "q_attach", facts)!;
    expect(list.question).toMatchObject({ factName: "Attachment", fixed: true });
    expect(list.answers.map((a) => [a.ramValue, a.label, a.kits]).sort()).toEqual([["a_rail01", "Rail", 1], ["a_screw1", "Screws", 3], ["a_suck01", "Suction", 3]]);
  });
});

describe("links made before staff changed it", () => {
  const plain = defaultFlow();
  plain.settings.stopAtKits = 0;
  const link: Given = [...PH, ["q_attach", "a_suck01"], ["where", "boat"]];
  test("the question was removed: its answer is left out, and the others still count", () => {
    const s = step(plain, link);
    expect(s).toMatchObject({ unused: [{ question: "q_attach", title: "", option: "a_suck01" }] });
    const { unused, ...rest } = s as never as Record<string, unknown>;
    expect(rest).toEqual(step(plain, [link[0], link[2]]));
  });
  test("the question was hidden: the same", () => {
    const s = step(withOwn([{ ...ATTACH, shown: false }]), link);
    expect(s).toMatchObject({ unused: [{ question: "q_attach", title: "" }], kitSkus: ["D2", "R1", "S2", "X1"] });
  });
  test("only its answer was removed: the shopper is asked again", () => {
    const less = copy(ATTACH);
    less.own!.answers.splice(1, 1);
    const s = step(withOwn([less]), link);
    expect(s.status === "error" && s.screen?.status === "question" && s.screen.question.id).toBe("q_attach");
  });
  test("any other unknown question is still refused", () => {
    for (const id of ["q_short", "q_toolong1", "colour"]) expect(asked(step(plain, [...PH, [id, "a_suck01"]]))).toBe("error: unknown_question");
  });
});

describe("what staff can't do", () => {
  const broken = (change: (q: FlowQuestion) => void, after?: string) => {
    const q = copy(ATTACH);
    change(q);
    return problems(raw([q], after)).join("\n");
  };
  test("put it before the questions that decide what fits", () => {
    expect(broken(() => {}, "device_type")).toContain('"Make" must be question 2.');
    expect(problems(raw([ATTACH], "year", "vehicle")).join()).toContain('"Make" must be question 2.');
  });
  test("leave it half done", () => {
    expect(broken((q) => delete q.own)).toContain("its answers are missing");
    expect(broken((q) => (q.own!.name.en = " "))).toContain("The short name needs English wording.");
    expect(broken((q) => (q.own!.name.en = "x".repeat(21)))).toContain("longer than 20 characters");
    expect(broken((q) => ((q.own as { detail: string }).detail = "toString"))).toContain("choose what its answers go by");
    expect(broken((q) => (q.own!.answers.length = 1))).toContain("it needs 2 to 12 answers");
    expect(broken((q) => (q.own!.answers[1].label.en = "rail"))).toContain('two answers are called "rail"');
    expect(broken((q) => (q.own!.answers[1].id = "a_rail01"))).toContain("two answers have the same id");
    expect(broken((q) => (q.own!.answers[0].keeps = []))).toContain("choose which kits answer 1 keeps");
    expect(broken((q) => (q.notSure = false))).toContain('"Not sure / show all" must be on');
    expect(broken((q) => (q.id = "attachment"))).toContain("isn't in the form of a question you add yourself");
    const left = broken((q) => (q.answers.pictures = { a_glue01: { id: "x", url: "y" } }));
    expect(left).toContain("it still has a picture or other setting for an answer you removed.");
    expect(left).not.toMatch(/a_\w{6}/);
    expect(broken((q) => (q.answers.hidden = ["a_rail01"]))).toContain("can't be pinned, hidden, renamed or merged");
  });
  test("mix it up with the Builder's own questions", () => {
    expect(broken((q) => (q.own!.name.en = "where"))).toContain('two questions have the short name "where"');
    const f = defaultFlow();
    pathOf(f).questions.find((q) => q.id === "where")!.own = copy(ATTACH.own);
    expect(problems(f).join()).toContain("it has answers of its own, but it asks about one of the Builder's facts");
    const g = defaultFlow();
    pathOf(g).questions.find((q) => q.id === "where")!.id = "q_where1";
    expect(problems(g).join()).toContain("its id is kept for questions you add yourself");
    expect(problems(raw([ATTACH], pathOf(defaultFlow(), "component").questions[0].id, "component")).join()).toContain("it asks about loose parts");
  });
  test("add more than three to a path", () => {
    const many = [1, 2, 3, 4].map((i) => ({ ...copy(ATTACH), id: `q_attac${i}`, own: { ...copy(ATTACH.own!), name: { en: `Name ${i}` } } }));
    expect(problems(raw(many.slice(0, 3)))).toEqual([]);
    expect(problems(raw(many)).join()).toContain("more than 3 questions of your own");
  });
  test("remove a question or an answer that a condition uses: it says which, in plain words", () => {
    const f = raw([ATTACH]);
    pathOf(f).questions.find((q) => q.id === "where")!.when = { mode: "skip", lines: [[{ question: "q_attach", answers: ["a_suck01"] }]] };
    const g = copy(f);
    pathOf(f).questions = pathOf(f).questions.filter((q) => q.id !== "q_attach");
    expect(problems(f)).toEqual(['Device path: "Where" has a condition that uses a question you removed. Change that condition first.']);
    pathOf(g).questions.find((q) => q.id === "q_attach")!.own!.answers.splice(1, 1);
    expect(problems(g)).toEqual(['Device path: "Where" has a condition that uses an answer you removed from "Attachment". Change that condition first.']);
  });
  test("a broken one doesn't stop the other checks of the list", () => {
    const f = raw([ATTACH], "device_type");
    pathOf(f).questions.find((q) => q.id === "make")!.shown = false;
    expect(problems(f).join("\n")).toContain('"Make" can\'t be hidden');
  });
});

describe("the list of changes", () => {
  const before = withOwn([ATTACH]);
  const change = (act: (q: FlowQuestion) => void) => {
    const after = copy(before);
    act(pathOf(after).questions.find((q) => q.id === "q_attach")!);
    return flowChanges(before, after);
  };
  test("a new question says what each answer keeps", () => {
    const plain = defaultFlow();
    plain.settings.stopAtKits = 0;
    expect(flowChanges(plain, before)).toEqual(expect.arrayContaining([
      'Added "Attachment?" (Device path)',
      '"Attachment?" is called "Attachment" in the progress bar, and its answers go by mounting method (Device path)',
      '"Attachment?": the answer "Suction" keeps "Suction Cup" (Device path)',
    ]));
    expect(flowChanges(before, plain)).toContain('Removed "Attachment?" (Device path)');
  });
  test("a new one that is hidden, with a help line and a picture, says all of that, in staff's words", () => {
    const full = { ...copy(ATTACH), shown: false, help: { en: "Look under the dash" }, autoSelect: false };
    full.answers.pictures = { a_suck01: { id: "gid://shopify/MediaImage/1", url: "https://cdn.shopify.com/s/files/1/made-up.png" } };
    const lines = flowChanges(defaultFlow(), raw([full]));
    for (const line of ['Hid the question "Attachment?"', 'New help line for "Attachment?"', 'Turned off automatic selection for "Attachment?"', 'New picture for "Suction" on "Attachment?"']) expect(lines).toContain(`${line} (Device path)`);
    expect(flowChanges(raw([full]), raw([ATTACH]))).toContain('Removed the picture for "Suction" on "Attachment?" (Device path)');
  });
  test("every change to one is a line, so it can always be published", () => {
    expect(change(() => {})).toEqual([]);
    expect(change((q) => (q.own!.name.en = "How"))).toEqual(['"Attachment?" is now called "How" in the progress bar (Device path)']);
    expect(change((q) => (q.own!.detail = "ball"))).toEqual(['The answers of "Attachment?" now go by ball size (Device path)']);
    expect(change((q) => (q.own!.answers[0].label.en = "Clamp"))).toEqual(['"Attachment?": reworded the answer "Rail" to "Clamp" (Device path)']);
    expect(change((q) => q.own!.answers[0].keeps.push("Track"))).toEqual(['"Attachment?": the answer "Rail" now keeps "Rail", "Track" (Device path)']);
    expect(change((q) => q.own!.answers.pop())).toEqual(['"Attachment?": removed the answer "Screws" (Device path)']);
    expect(change((q) => q.own!.answers.push(answer("a_glue01", "Glue", "Adhesive")))).toEqual(['"Attachment?": new answer "Glue", which keeps "Adhesive" (Device path)']);
    expect(change((q) => q.own!.answers.reverse())).toEqual(['"Attachment?": new answer order: Screws, Suction, Rail (Device path)']);
  });
});
