import { describe, expect, test } from "vitest";
import type { AdminAnswer } from "../../../engine/questions/answers";
import { changeSummary } from "../../../engine/questions/flow-diff";
import { NOT_SURE, NO_TYPE, checkFlow, defaultFlow, type AskCondition, type QuestionFlow } from "../../../engine/questions/flow";
import { withTiming } from "./make-model";
import { answerChoices, applyForm, askStatus, vehicleStatus, blankPart, formFor, formText, isComplete, sourcesFor, withTicks, type AskForm } from "./when-to-ask";

// MADE-UP answers only.
const a = (ramValue: string, over: Partial<AdminAnswer> = {}): AdminAnswer => ({ id: ramValue.toLowerCase(), ramValue, label: ramValue, renamed: false, hasPicture: false, pinned: null, hidden: false, kits: 5, noKits: false, onlyHere: 0, context: [], noValue: false, ...over });
const pathOf = (f: QuestionFlow, id = "device") => f.paths.find((p) => p.id === id)!;
const qOf = (f: QuestionFlow, id: string, path = "device") => pathOf(f, path).questions.find((q) => q.id === id)!;
const skipBoat: AskCondition = { mode: "skip", lines: [[{ question: "where", answers: ["Boat"] }]] };
const withWhen = (id: string, when: AskCondition) => {
  const f = defaultFlow();
  return applyForm(f, "device", id, { mode: when.mode, lines: when.lines }).flow;
};

describe("what a condition can look at", () => {
  const f = defaultFlow();
  const ids = (q: string, path = "device") => sourcesFor(pathOf(f, path), qOf(f, q, path)).map((x) => x.id);
  test("only earlier questions with cards, and only shown ones", () => {
    expect(ids("spot")).toEqual(["device_type", "case", "where"]);
    expect(ids("case")).toEqual(["device_type"]);
    expect(ids("device_type", "vehicle")).toEqual([]);
    const g = defaultFlow();
    qOf(g, "where").shown = false;
    expect(sourcesFor(pathOf(g), qOf(g, "spot")).map((x) => x.id)).toEqual(["device_type", "case"]);
  });
  test("a new part starts on Where, then on a question the case doesn't use yet", () => {
    const s = sourcesFor(pathOf(f), qOf(f, "drilling"));
    expect(blankPart(s)).toEqual({ question: "where", answers: [] });
    expect(blankPart(s, ["where"])).toEqual({ question: "device_type", answers: [] });
    expect(blankPart(s, s.map((x) => x.id))).toBeNull();
  });
});

describe("the choice", () => {
  test("opens with what is saved; Done with the same choice is no change at all", () => {
    for (const f of [defaultFlow(), withWhen("spot", skipBoat)]) {
      const form = formFor(pathOf(f), qOf(f, "spot"));
      expect(JSON.stringify(applyForm(f, "device", "spot", form).flow)).toBe(JSON.stringify(f));
    }
  });
  test("no change either when a setting was added after the answers (a new help line)", () => {
    const f = withWhen("spot", skipBoat);
    for (const id of ["spot", "drilling"]) {
      const { help: _old, ...q } = qOf(f, id);
      const g: QuestionFlow = { ...f, paths: f.paths.map((p) => (p.id === "device" ? { ...p, questions: p.questions.map((x) => (x.id === id ? { ...q, help: { en: "A hint" } } : x)) } : p)) };
      expect(JSON.stringify(applyForm(g, "device", id, formFor(pathOf(g), qOf(g, id))).flow)).toBe(JSON.stringify(g));
      const added = applyForm(g, "device", id, { mode: "only", lines: skipBoat.lines }).flow;
      const back = applyForm(added, "device", id, formFor(pathOf(g), qOf(g, id))).flow;
      expect(JSON.stringify(back)).toBe(JSON.stringify(g));
    }
  });
  test("a condition added and taken away again leaves the list exactly as it was", () => {
    const f = defaultFlow();
    const g = withWhen("spot", skipBoat);
    expect(changeSummary(f, g)).toContain("is now skipped when Where is Boat");
    expect(JSON.stringify(applyForm(g, "device", "spot", { mode: "always", lines: [] }).flow)).toBe(JSON.stringify(f));
  });
  test("Hidden keeps the condition for when it's shown again", () => {
    const f = withWhen("spot", skipBoat);
    const g = applyForm(f, "device", "spot", { ...formFor(pathOf(f), qOf(f, "spot")), mode: "hidden" }).flow;
    expect(qOf(g, "spot")).toMatchObject({ shown: false, when: skipBoat });
    expect(formFor(pathOf(g), qOf(g, "spot"))).toEqual({ mode: "hidden", lines: skipBoat.lines });
  });
  test("not complete until every part has an answer", () => {
    const form: AskForm = { mode: "skip", lines: [[{ question: "where", answers: ["Boat"] }], [{ question: "where", answers: [] }]] };
    expect(isComplete(form)).toBe(false);
    expect(isComplete({ ...form, mode: "always" })).toBe(true);
    expect(isComplete({ mode: "only", lines: [] })).toBe(false);
  });
  test("a choice that breaks another condition says why; problems already on the page don't count", () => {
    const f = withWhen("spot", skipBoat);
    expect(applyForm(f, "device", "where", { mode: "hidden", lines: [] }).why).toContain('"Where" can\'t be hidden. Change that condition first.');
    const g = defaultFlow();
    qOf(g, "drilling").title.en = "";
    expect(checkFlow(g).ok).toBe(false);
    expect(applyForm(g, "device", "spot", { mode: "skip", lines: skipBoat.lines }).why).toBeNull();
  });
  test("as a sentence", () => {
    const f = defaultFlow();
    const say = (form: AskForm) => formText(f, pathOf(f), qOf(f, "spot"), form);
    expect(say({ mode: "only", lines: skipBoat.lines })).toBe("Asked only when Where is Boat.");
    expect(say({ mode: "always", lines: [] })).toBe("Always asked.");
  });
});

describe("the question's row", () => {
  test("says when it's asked, and which conditions use it", () => {
    const f = withWhen("spot", skipBoat);
    const s = (id: string) => askStatus(f, pathOf(f), qOf(f, id));
    expect(s("spot")).toEqual({ badge: "Skipped sometimes", lines: ["Skipped when Where is Boat."] });
    expect(s("where")).toEqual({ badge: "Always asked", lines: ['Used by the condition on "Exact spot", so it can\'t be hidden or moved after it.'] });
    qOf(f, "spot").shown = false;
    expect(s("spot")).toEqual({ badge: "Hidden", lines: ["When shown again: skipped when Where is Boat."] });
  });
  test("make and model name the device types that may skip them, and aren't called always asked", () => {
    const f = defaultFlow();
    const laptop = "Laptop: not asked while RAM lists no models for it. Shoppers choose their vehicle instead.";
    for (const id of ["make", "model"]) expect(askStatus(f, pathOf(f), qOf(f, id))).toEqual({ badge: "Asked sometimes", lines: [laptop] });
    qOf(f, "device_type").answers.modelWhenNeeded = ["Radio (Handheld)"];
    expect(askStatus(f, pathOf(f), qOf(f, "make"))).toEqual({ badge: "Asked sometimes", lines: ["Radio (Handheld): asked only when it changes the kits.", laptop] });
    qOf(f, "device_type").answers.modelWhenNeeded = [];
    qOf(f, "device_type").answers.hidden = ["Laptop"];
    expect(askStatus(f, pathOf(f), qOf(f, "make"))).toEqual({ badge: "Always asked", lines: [] });
    // The vehicle's own make and model are another matter
    const vehicle = f.paths.find((p) => p.id === "vehicle")!;
    expect(askStatus(f, vehicle, vehicle.questions.find((q) => q.uses === "vehicle.make")!)).toEqual({ badge: "Always asked", lines: ["Can't be skipped: the kits depend on the vehicle, and no earlier question could decide it."] });
  });
  test("the vehicle after Laptop has a row, which says when it isn't asked", () => {
    const f = defaultFlow();
    expect(vehicleStatus(f, pathOf(f))).toMatchObject({ badge: "Only for Laptop", lines: [expect.stringContaining("Skip selection")] });
    const g = withTiming(f, "device", "vehicle", ["Laptop"]);
    expect(vehicleStatus(g, pathOf(g))).toEqual({ badge: "Not asked if possible", lines: ["Laptop: not asked while some kits aren't for certain vehicles. Shoppers see only those kits. If there are none, they're asked."] });
    expect(askStatus(g, pathOf(g), qOf(g, "make")).lines).toEqual(["Laptop: not asked while RAM lists no models for it."]);
    expect(vehicleStatus(f, f.paths.find((p) => p.id === "vehicle")!)).toBeNull();
    qOf(f, "device_type").answers.hidden = ["Laptop"];
    expect(vehicleStatus(f, pathOf(f))).toBeNull();
  });
});

describe("the answers to tick", () => {
  const f = defaultFlow();
  const p = pathOf(f);
  const choices = (id: string, answers: AdminAnswer[], chosen: string[] = []) => answerChoices(f, p, qOf(f, id), answers, chosen);
  test("answers shoppers can give, plus Not sure; ticked ones that are gone stay so they can be unticked", () => {
    const list = choices("where", [a("Boat"), a("Aircraft", { noKits: true, kits: 0 })], ["boat", "Aircraft"]);
    expect(list.map((c) => [c.value, c.gone])).toEqual([["Boat", false], [NOT_SURE, false], ["Aircraft", true]]);
  });
  test("a spot goes with its place, also when the place was renamed", () => {
    const g = defaultFlow();
    qOf(g, "where").answers.labels = { Boat: { en: "Boats" } };
    const list = answerChoices(g, pathOf(g), qOf(g, "spot"), [a("Rail", { context: ["Boat"] }), a("Rail", { context: ["Kayak"] })], []);
    expect(list.slice(0, 2).map((c) => [c.value, c.label, c.group])).toEqual([["Boat>Rail", "Rail", "Boats"], ["Kayak>Rail", "Rail", "Kayak"]]);
  });
  test("no device type, and questions with fixed answers", () => {
    expect(choices("device_type", [a("", { noValue: true, label: "Other devices" })])[0]).toMatchObject({ value: NO_TYPE, label: "Other devices (type not given by RAM)" });
    expect(choices("case", []).map((c) => c.value).slice(0, 2)).toEqual(["without", "with"]);
    expect(choices("drilling", []).map((c) => c.value)).toEqual(["ok", "no", NOT_SURE]);
  });
  test("the page's own unsaved hides, wording and groups count, not the saved draft's", () => {
    const g = defaultFlow();
    qOf(g, "where").answers.hidden = ["Boat"];
    qOf(g, "case").answers.hidden = ["with"];
    qOf(g, "spot").answers.labels = { Rail: { en: "Handrail" } };
    const of = (id: string, answers: AdminAnswer[], chosen: string[] = [], path = "device") => answerChoices(g, pathOf(g, path), qOf(g, id, path), answers, chosen);
    expect(of("where", [a("Boat"), a("Kayak", { hidden: true })], ["Boat"]).map((c) => [c.value, c.gone])).toEqual([["Kayak", false], [NOT_SURE, false], ["Boat", true]]);
    expect(of("case", [], ["with"]).find((c) => c.value === "with")).toMatchObject({ gone: true });
    expect(of("spot", [a("Rail", { context: ["Boat"] }), a("Console", { context: ["Boat"], renamed: true, label: "Old wording" })]).slice(0, 2).map((c) => [c.label, c.group])).toEqual([["Handrail", "Boat"], ["Console", "Boat"]]);
    g.componentGroups = [...g.componentGroups.filter((x) => x.id !== "base"), { id: "new_group", name: { en: "New" }, ramLabels: [] }] as typeof g.componentGroups;
    qOf(g, "component_type", "component").answers.labels = { ball: { en: "Our balls" } };
    const types = of("component_type", [a("base"), a("ball")], ["base"], "component");
    expect(types.find((c) => c.value === "base")).toMatchObject({ gone: true });
    expect(types.find((c) => c.value === "new_group")).toMatchObject({ gone: false, label: "New" });
    expect(types.find((c) => c.value === "ball")).toMatchObject({ label: "Our balls" });
  });
  test("every answer offered passes the checker", () => {
    const g = withWhen("drilling", { mode: "skip", lines: [[{ question: "spot", answers: choices("spot", [a("Rail", { context: ["Boat"] })]).map((c) => c.value) }]] });
    expect(checkFlow(g).ok).toBe(true);
  });
  test("ticking one place's spots leaves the others, and keeps the stored spelling", () => {
    const list = choices("spot", [a("Rail", { context: ["Boat"] }), a("Console", { context: ["Boat"] }), a("Track", { context: ["Kayak"] })]);
    const boat = list.filter((c) => c.group === "Boat");
    const spot = qOf(f, "spot");
    expect(withTicks(p, spot, ["boat>rail", "Kayak>Track"], boat, ["Boat>Rail", "Boat>Console"])).toEqual(["boat>rail", "Kayak>Track", "Boat>Console"]);
    expect(withTicks(p, spot, ["boat>rail", "Kayak>Track"], boat, [])).toEqual(["Kayak>Track"]);
  });
});
