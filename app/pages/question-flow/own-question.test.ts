import { describe, expect, test } from "vitest";
import { checkFlow, defaultFlow, type QuestionFlow } from "../../../engine/questions/flow";
import type { DetailList } from "../../../engine/questions/kit-details";
import { applyForm, askStatus, answerChoices } from "./when-to-ask";
import {
  MAX_ANSWERS, MAX_OWN, addAnswer, applyOwn, canHaveOwn, fillAnswers, formOf, isKept, missing, moveAnswer, newForm, noAnswersYet, notes, ownQuestions, placesFor,
  removeAnswer, removeOwn, setDetail, setHelp, setKeep, setLabel, setName, setAfter, setPicture, setSteers, setTitle, steerNotes, withPlace, type OwnForm,
} from "./own-question";

// MADE-UP questions and kits only.
const LIST: DetailList = {
  values: [{ value: "Rail", kits: 5 }, { value: "Suction Cup", kits: 3 }],
  groups: [{ values: ["Rail"], kits: ["A", "B", "C", "D"] }, { values: ["Suction Cup"], kits: ["E", "F"] }, { values: ["Rail", "Suction Cup"], kits: ["G"] }, { values: [], kits: ["H"] }],
};
const PICTURE = { id: "gid://shopify/MediaImage/1", url: "https://cdn.shopify.com/s/files/1/a.png" };
const pathOf = (f: QuestionFlow, id = "device") => f.paths.find((p) => p.id === id)!;
const ids = (f: QuestionFlow, id = "device") => pathOf(f, id).questions.map((q) => q.id);
const answers = (f: OwnForm) => f.q.own!.answers;
const steps = (form: OwnForm, ...changes: Array<(f: OwnForm) => OwnForm>) => changes.reduce((f, c) => c(f), form);
/** A complete question */
function filled(path = pathOf(defaultFlow()), name = "Attachment"): OwnForm {
  const f = newForm(path);
  const [a, b] = answers(f);
  return steps(f, (x) => setTitle(x, " How should it attach? "), (x) => setName(x, name), (x) => setLabel(x, a.id, "Clamp"), (x) => setKeep(x, a.id, "Rail", true), (x) => setLabel(x, b.id, "Suction"), (x) => setKeep(x, b.id, "Suction Cup", true));
}
const done = (form = filled(), flow = defaultFlow(), path = "device") => {
  const r = applyOwn(flow, path, form);
  expect(r.why).toBeNull();
  expect(checkFlow(r.flow).ok).toBe(true);
  return r.flow;
};

describe("where it can go", () => {
  test("never before the locked questions; the 4th place is the first", () => {
    for (const id of ["device", "vehicle"]) {
      const path = pathOf(defaultFlow(), id);
      expect(placesFor(path, "")[0].id).toBe(path.questions[2].id);
      for (const q of placesFor(path, "")) expect(ids(done({ ...filled(path), after: q.id }, defaultFlow(), id), id).findIndex((x) => x.startsWith("q_"))).toBeGreaterThan(2);
    }
  });
  test("starts after Exact spot", () => expect(newForm(pathOf(defaultFlow())).after).toBe("spot"));
  test("not on the Component path, which has no kits", () => expect(defaultFlow().paths.map((p) => [p.id, canHaveOwn(p)])).toEqual([["device", true], ["vehicle", true], ["component", false]]));
  test("a kept form whose place has gone starts after Exact spot again", () => {
    const path = pathOf(defaultFlow());
    expect(withPlace(path, { ...newForm(path), after: "q_gone01" }).after).toBe("spot");
    expect(withPlace(path, { ...newForm(path), after: "case" }).after).toBe("case");
  });
});

describe("what is missing, one thing at a time", () => {
  test("in the order of the form", () => {
    let f = newForm(pathOf(defaultFlow()));
    const [a, b] = answers(f);
    expect(missing(f)).toBe("Write the question.");
    f = setTitle(f, "How?");
    expect(missing(f)).toBe("Give it a short name for the step bar.");
    expect(missing(setName(f, "x".repeat(21)))).toBe("The short name can have 20 letters at most.");
    f = setLabel(setName(f, "How"), a.id, "Clamp");
    expect(missing(f)).toBe("Write the wording of answer 2.");
    expect(missing(setLabel(f, b.id, " clamp"))).toBe('Two answers are called "clamp".');
    f = setLabel(f, b.id, "Suction");
    expect(missing(f)).toBe('Choose which kits the answer "Clamp" keeps.');
    f = setKeep(setKeep(f, a.id, "Rail", true), b.id, "Rail", true);
    expect(missing(f)).toBeNull();
    expect(missing(removeAnswer(f, a.id))).toBe("Give it at least 2 answers.");
  });
});

describe("too long", () => {
  test("said in plain words, and spaces at the ends don't count", () => {
    const f = filled();
    expect(missing(setTitle(f, "x".repeat(121)))).toBe("The question is 121 characters long. Use 120 at most.");
    expect(missing(setHelp(f, "x".repeat(301)))).toBe("The help line is 301 characters long. Use 300 at most.");
    expect(missing(setLabel(f, answers(f)[1].id, "x".repeat(81)))).toBe("The wording of answer 2 is 81 characters long. Use 80 at most.");
    done(setHelp(f, "x".repeat(300) + " "));
  });
});

describe("adding, changing and removing", () => {
  test("added in its place, wording without spaces around it, and nothing else changes", () => {
    const f = done();
    expect(ids(f).filter((id) => !id.startsWith("q_"))).toEqual(ids(defaultFlow()));
    const q = ownQuestions(pathOf(f))[0];
    expect(ids(f)[ids(f).indexOf(q.id) - 1]).toBe("spot");
    expect(q).toMatchObject({ title: { en: "How should it attach?" }, notSure: true, shown: true });
    expect(pathOf(f, "vehicle")).toEqual(pathOf(defaultFlow(), "vehicle"));
  });
  test("opening it again and pressing Done is no change at all", () => {
    const f = done(steps(filled(), (x) => setHelp(x, "Look first"), (x) => setPicture(x, answers(x)[0].id, PICTURE)));
    expect(JSON.stringify(applyOwn(f, "device", formOf(pathOf(f), ownQuestions(pathOf(f))[0])).flow)).toBe(JSON.stringify(f));
  });
  test("moved by choosing another place; its ids stay, also with other wording", () => {
    const f = done();
    const q = ownQuestions(pathOf(f))[0];
    const g = done({ ...setLabel(formOf(pathOf(f), q), answers(formOf(pathOf(f), q))[0].id, "Clamp it"), after: "model" }, f);
    expect(ids(g)[3]).toBe(q.id);
    expect(ownQuestions(pathOf(g))[0].own!.answers.map((a) => a.id)).toEqual(q.own!.answers.map((a) => a.id));
  });
  test("a removed answer takes its picture along, and the last picture leaves no trace", () => {
    let f = addAnswer(filled());
    const id = answers(f)[2].id;
    f = setPicture(f, id, PICTURE);
    expect(f.q.answers.pictures).toEqual({ [id]: PICTURE });
    expect("pictures" in removeAnswer(f, id).q.answers).toBe(false);
    done(removeAnswer(f, id));
  });
  test("a picture that arrives after its answer was removed is dropped", () => {
    const f = addAnswer(filled());
    const id = answers(f)[2].id;
    const g = setPicture(removeAnswer(f, id), id, PICTURE);
    expect(g.q.answers.pictures).toBeUndefined();
    done(g);
  });
  test("another detail starts what the answers keep again, not their wording", () => {
    const f = setDetail(filled(), "arm");
    expect(answers(f).map((a) => [a.label.en, a.keeps])).toEqual([["Clamp", []], ["Suction", []]]);
    const same = filled();
    expect(setDetail(same, "mount")).toBe(same);
  });
  test("a value is kept whatever its capitals, and unticking removes that spelling", () => {
    const f = filled();
    const a = answers(f)[0];
    expect(isKept(a, "RAIL ")).toBe(true);
    expect(setKeep(f, a.id, "RAIL", true)).toEqual(f);
    expect(answers(setKeep(f, a.id, "rail", false))[0].keeps).toEqual([]);
  });
  test("answers move, and stop at the ends and at 12", () => {
    const f = filled();
    const [a, b] = answers(f);
    expect(answers(moveAnswer(f, b.id, -1)).map((x) => x.id)).toEqual([b.id, a.id]);
    expect(moveAnswer(f, a.id, -1)).toBe(f);
    expect(answers(Array.from({ length: 20 }).reduce<OwnForm>((x) => addAnswer(x), f))).toHaveLength(MAX_ANSWERS);
  });
  test("filled in from RAM's list, only offered while nothing is written", () => {
    const f = newForm(pathOf(defaultFlow()));
    expect(noAnswersYet(f)).toBe(true);
    expect(noAnswersYet(filled())).toBe(false);
    expect(answers(fillAnswers(f, LIST)).map((a) => [a.label.en, a.keeps])).toEqual([["Rail", ["Rail"]], ["Suction Cup", ["Suction Cup"]]]);
    expect(answers(fillAnswers(setDetail(f, "ball"), { values: [{ value: "B", kits: 2 }, { value: "SNAP", kits: 1 }], groups: [] })).map((a) => a.label.en)).toEqual(["B size", "SNAP"]);
  });
  test("a name that's taken, or one too many, is refused in plain words", () => {
    expect(applyOwn(defaultFlow(), "device", filled(undefined, "where")).why).toContain("short name");
    let f = defaultFlow();
    for (let i = 0; i < MAX_OWN; i++) f = done(filled(pathOf(f), `Name ${i}`), f);
    expect(applyOwn(f, "device", filled(pathOf(f), "One more")).why).toContain("more than 3 questions of your own");
  });
  test("removed; not while a condition uses it, and never one of the Builder's own", () => {
    const f = done();
    const q = ownQuestions(pathOf(f))[0];
    expect(removeOwn(f, "device", q.id)).toEqual({ flow: defaultFlow(), why: null });
    const used = applyForm(f, "device", "drilling", { mode: "skip", lines: [[{ question: q.id, answers: [q.own!.answers[0].id] }]] });
    expect(used.why).toBeNull();
    expect(removeOwn(used.flow, "device", q.id).why).toBe('The condition on "Drilling OK?" uses it. Change that first, with "When to ask".');
    expect(applyOwn(used.flow, "device", { ...formOf(pathOf(used.flow), q), after: "drilling" }).why).toContain("must come before it");
    expect(askStatus(used.flow, pathOf(used.flow), q).lines.join()).toContain("can't be hidden, removed or moved after it");
    expect(removeOwn(f, "device", "where").flow).toEqual(f);
  });
  test("its answers can be chosen in When to ask before the draft is saved", () => {
    const f = done();
    const q = ownQuestions(pathOf(f))[0];
    expect(answerChoices(f, pathOf(f), q, [], []).map((c) => c.label)).toEqual(["Clamp", "Suction", "Not sure"]);
  });
});

describe("only decides later questions", () => {
  const path = pathOf(defaultFlow());
  const steering = setSteers(filled(), path, true);
  test("needs no kits; is stored without them, and without \"Not sure\"", () => {
    let f = setSteers(newForm(path), path, true);
    f = answers(f).reduce((x, a, i) => setLabel(x, a.id, `Answer ${i}`), setName(setTitle(f, "What is it for?"), "Use"));
    expect(missing(f)).toBeNull();
    const q = ownQuestions(pathOf(done(steering)))[0];
    expect([q.notSure, q.notSureLabel, q.own!.detail, q.own!.answers.map((a) => a.keeps)]).toEqual([false, undefined, undefined, [[], []]]);
  });
  test("switching back loses no ticks, also after editing a stored one", () => {
    expect(done(setSteers(steering, path, false))).toEqual(done({ ...filled(), q: steering.q }));
    const flow = done(steering);
    const again = formOf(pathOf(flow), ownQuestions(pathOf(flow))[0]);
    expect(again.steers).toBe(true);
    expect(done(again, flow)).toEqual(flow);
    expect(missing(setSteers(again, pathOf(flow), false))).toBe('Choose which kits the answer "Clamp" keeps.');
  });
  test("a new one moves to the first place it can have, unless staff chose a place", () => {
    expect([steering.after, setSteers(steering, path, false).after]).toEqual(["model", "spot"]);
    expect(setSteers({ ...filled(), after: "where" }, path, true).after).toBe("where");
    // Chosen by staff, so it stays when switching back.
    expect(setSteers(setSteers({ ...filled(), after: "model" }, path, true), path, false).after).toBe("model");
    expect(setSteers(setAfter(steering, "model"), path, false).after).toBe("model");
    expect(setSteers({ ...filled(), isNew: false }, path, true).after).toBe("spot");
  });
  test("its row and the notes say when nobody is asked it yet", () => {
    const flow = done(steering);
    const q = ownQuestions(pathOf(flow))[0];
    const until = 'Shoppers aren\'t asked it until a later question uses its answers: click "When to ask" on "With case or without", "Where", "Exact spot" or "Drilling OK?".';
    expect(askStatus(flow, pathOf(flow), q)).toEqual({ badge: "Not asked yet", lines: [until] });
    expect(steerNotes(steering, pathOf(flow), 3)[1]).toBe(until);
    const last = { ...steering, after: "drilling" };
    expect(steerNotes(last, pathOf(done(last)), 3)[1]).toContain("No question comes after it");
    expect(answerChoices(flow, pathOf(flow), q, [], []).map((c) => c.label)).toEqual(["Clamp", "Suction"]);
    const used = applyForm(flow, "device", "spot", { mode: "skip", lines: [[{ question: q.id, answers: [q.own!.answers[0].id] }]] });
    expect(used.why).toBeNull();
    expect(askStatus(used.flow, pathOf(used.flow), ownQuestions(pathOf(used.flow))[0])).toMatchObject({ badge: "Asked sometimes", lines: ["Only while its answer can change which questions come.", expect.stringContaining("Used by the condition on")] });
    expect(steerNotes(formOf(pathOf(used.flow), q), pathOf(used.flow), 0)).toHaveLength(2);
    // The only question that uses it is hidden, or decides nothing itself.
    const hidden = structuredClone(used.flow);
    pathOf(hidden).questions.find((x) => x.id === "spot")!.shown = false;
    expect(askStatus(hidden, pathOf(hidden), q)).toMatchObject({ badge: "Not asked yet", lines: [expect.stringContaining('Only "Exact spot" uses its answers, and shoppers don\'t get that question now'), expect.stringContaining("Used by")] });
    const second = { ...setSteers(filled(pathOf(flow), "Second"), pathOf(flow), true), after: q.id };
    const chain = applyForm(done(second, flow), "device", second.q.id, { mode: "skip", lines: [[{ question: q.id, answers: [q.own!.answers[0].id] }]] });
    expect(chain.why).toBeNull();
    expect(pathOf(chain.flow).questions.filter((x) => x.own).map((x) => askStatus(chain.flow, pathOf(chain.flow), x).badge)).toEqual(["Not asked yet", "Not asked yet"]);
  });
  test("can't be switched while a condition uses its \"Not sure\"", () => {
    const form = filled();
    const on = applyForm(done(form), "device", "drilling", { mode: "skip", lines: [[{ question: form.q.id, answers: ["not-sure"] }]] }).flow;
    const stored = formOf(pathOf(on), ownQuestions(pathOf(on))[0]);
    expect(applyOwn(on, "device", stored).why).toBeNull();
    expect(applyOwn(on, "device", setSteers(stored, pathOf(on), true)).why).toContain('"Drilling OK?" has a condition that uses "Not sure" of "Attachment"');
  });
});

describe("good to know", () => {
  test("nothing about \"Not sure\" when nobody is asked it", () => {
    const f = filled();
    const gone = answers(f).reduce((x, y) => setKeep(setKeep(setKeep(x, y.id, "Rail", false), y.id, "Suction Cup", false), y.id, "Velcro", true), f);
    expect(notes(gone, LIST, 3)).toEqual(["No kit on this path has what its answers keep, so shoppers won't be asked it."]);
    expect(notes({ ...f, q: { ...f.q, shown: false } }, LIST, 3)).toEqual(["It is hidden, so shoppers aren't asked it until you show it again."]);
  });
  test("kits in no answer, in more than one, and where RAM gives nothing", () => {
    expect(notes(filled(), LIST, 0)).toEqual([
      "1 kit on this path is in none of the answers. Shoppers find it only under \"Not sure / show all\". For it, RAM doesn't give the mounting method.",
      "1 kit on this path is in more than one answer, so it shows under each.",
    ]);
  });
  test("an answer without kits, and questions that stop early", () => {
    const f = filled();
    const b = answers(f)[1];
    const g = setKeep(setKeep(f, b.id, "Suction Cup", false), b.id, "Velcro", true);
    const n = notes(g, LIST, 3);
    expect(n[0]).toBe('No kit on this path has what "Suction" keeps, so shoppers won\'t get that answer.');
    expect(n[1]).toBe("3 kits on this path are in none of the answers. Shoppers find them only under \"Not sure / show all\". For 1, RAM doesn't give the mounting method.");
    expect(n[2]).toContain("Questions stop when 3 kits or fewer are left");
  });
});
