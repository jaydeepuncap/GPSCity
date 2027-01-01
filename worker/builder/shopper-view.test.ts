import { describe, expect, test } from "vitest";
import type { FactsList, KitFacts } from "../../engine/questions/facts";
import type { QuestionStep, ResultsStep } from "../../engine/questions/next-step";
import { defaultFlow, type FlowQuestion } from "../../engine/questions/flow";
import { notAsked, toShopperStep } from "./shopper-view";

// MADE-UP data only.
const step: QuestionStep = {
  status: "question", path: "device", breadcrumb: [], trail: [], kitsLeft: 2, kitSkus: ["K1", "K2"], back: null, builderAnswers: [],
  question: { id: "drilling", title: "Is drilling OK?", help: null, options: [{ id: "no", label: "No drilling", kits: 0 }, { id: "ok", label: "Drilling is OK", kits: 2 }] },
};
const options = async (showCounts: boolean) => {
  const flow = defaultFlow();
  flow.settings.showCounts = showCounts;
  const s = await toShopperStep({} as D1Database, "1", step, {} as FactsList, flow);
  return s.status === "question" ? s.question.options : null;
};

test("the page gets the questions in staff's order, without the ones staff hid", async () => {
  const flow = defaultFlow();
  const qs = flow.paths.find((p) => p.id === "device")!.questions;
  const first = qs.findIndex((q) => q.uses === "location.area");
  qs.splice(first, 0, ...qs.splice(qs.findIndex((q) => q.id === "drilling"), 1));
  qs.find((q) => q.uses === "location.spot")!.shown = false;
  const s = await toShopperStep({} as D1Database, "1", step, {} as FactsList, flow);
  expect(s.status === "question" && s.order).toEqual(["device_type", "make", "model", "case", "drilling", "where"]);
  // A laptop is asked about the vehicle instead: those questions count only for that shopper.
  const laptop = { ...step, question: { ...step.question, id: "vehicle_year" } };
  const l = await toShopperStep({} as D1Database, "1", laptop, {} as FactsList, flow);
  expect(l.status === "question" && l.order).toEqual(["device_type", "make", "model", "case", "vehicle_year", "vehicle_make", "vehicle_model", "drilling", "where"]);
});

test("counts are left out where every answer keeps every kit", async () => {
  const flow = defaultFlow();
  const step = { status: "question", path: "device", breadcrumb: [], trail: [], kitsLeft: 5, kitSkus: [], back: null, builderAnswers: [], question: { id: "q_usedfo", title: "Use?", help: null, options: [{ id: "a_work01", label: "Work", kits: 5 }] } } as unknown as Parameters<typeof toShopperStep>[2] & { status: "question" };
  flow.settings.showCounts = true;
  const counts = async (steers?: true) => {
    const s = await toShopperStep(null as never, null, { ...step, question: { ...step.question, ...(steers && { steers }) } }, { market: "US", kits: [], components: [] } as never, flow);
    return s.status === "question" && s.question;
  };
  expect(await counts()).toMatchObject({ options: [{ kits: 5 }] });
  expect(await counts(true)).toEqual({ id: "q_usedfo", title: "Use?", help: null, options: [{ id: "a_work01", label: "Work" }] });
});

test("the short names of staff's own questions go along for the progress bar, only while there are any", async () => {
  const flow = defaultFlow();
  const before = await toShopperStep({} as D1Database, "1", step, {} as FactsList, flow);
  expect(Object.keys(before)).not.toContain("names");
  const qs = flow.paths.find((p) => p.id === "device")!.questions;
  const own = (id: string, name: string, shown: boolean): FlowQuestion => ({
    id, uses: "own", shown, title: { en: `${name}?` }, autoSelect: true, notSure: true, notSureLabel: { en: "Not sure" }, answers: { sort: "pinned_then_count", pinned: [], hidden: [], labels: {} },
    own: { name: { en: name }, detail: "mount", answers: [{ id: "a_rail01", label: { en: "Rail" }, keeps: ["Rail"] }, { id: "a_suck01", label: { en: "Suction" }, keeps: ["Suction Cup"] }] },
  });
  qs.splice(3, 0, own("q_attach", "Attachment", true), own("q_hidden", "Hidden", false));
  const s = await toShopperStep({} as D1Database, "1", step, {} as FactsList, flow);
  expect(s.status === "question" && [s.order, s.names]).toEqual([["device_type", "make", "model", "q_attach", "case", "where", "spot", "drilling"], { q_attach: "Attachment" }]);
});

describe("an answer with no kits is marked for the page", () => {
  test("counts hidden: only the mark is sent, never a number", async () => {
    expect(await options(false)).toEqual([{ id: "no", label: "No drilling", hasKits: false }, { id: "ok", label: "Drilling is OK" }]);
  });
  test("counts shown", async () => {
    expect(await options(true)).toEqual([{ id: "no", label: "No drilling", kits: 0, hasKits: false }, { id: "ok", label: "Drilling is OK", kits: 2 }]);
  });
});

test("an answer left out by a condition: the page gets the question in words, and nothing to say for \"Not sure\"", async () => {
  const s = await toShopperStep({} as D1Database, "1", { ...step, unused: [{ question: "spot", title: "Exact spot", option: "boat--rail" }, { question: "where", title: "Where", option: "not-sure" }] }, {} as FactsList, defaultFlow());
  expect(s.status === "question" && s.unused).toEqual([{ question: "spot", questionTitle: "Exact spot" }, { question: "where", questionTitle: "" }]);
});

describe("what a shopper was never asked is said on the kit", () => {
  const done = (over: Partial<ResultsStep> = {}): ResultsStep => ({ status: "results", reason: "", path: "device", breadcrumb: [], trail: [], kitsLeft: 1, kitSkus: ["K1"], back: null, builderAnswers: [{ path: "device", market: "US" }], ...over });
  const crumb = (question: string, option: string, automatic = false) => ({ question, questionTitle: question, option, label: option, automatic });
  const skipped = (question: string) => ({ question, title: question, outcome: "skipped" as const, byCondition: true as const });
  const kit = { noDrilling: false, locations: [{ area: "Boat", spot: "Rail" }, { area: "Kayak", spot: null }], vehicles: [] as KitFacts["vehicles"] };
  const flow = defaultFlow();

  test("drilling", () => {
    const may = (s: ResultsStep, k: typeof kit | undefined = kit) => notAsked(flow, s, k).mayNeedDrilling;
    expect(may(done())).toBe(true);
    expect(may(done(), undefined)).toBe(true); // Nothing known: never silent.
    expect(may(done(), { ...kit, noDrilling: true })).toBe(false);
    expect(may(done({ breadcrumb: [crumb("drilling", "ok")] }))).toBe(false); // They said it's OK.
    expect(may(done({ breadcrumb: [crumb("drilling", "ok", true)] }))).toBe(true); // Nobody asked them.
  });
  test("where it mounts: only when a condition or staff left the place out", () => {
    const places = (s: ResultsStep, k = kit) => notAsked(flow, s, k).places;
    expect(places(done())).toBeNull();
    expect(places(done({ trail: [skipped("where"), skipped("spot")] }))).toBe("Where it mounts: Boat › Rail, Kayak.");
    const boat = { breadcrumb: [crumb("where", "boat")], builderAnswers: [{ path: "device" as const, market: "US" as const, location: { area: "Boat", spot: null } }] };
    expect(places(done({ ...boat, trail: [skipped("spot")] }))).toBe("Where it mounts: Boat › Rail.");
    expect(places(done({ ...boat, trail: [{ question: "spot", title: "", outcome: "hidden" }] }))).toBe("Where it mounts: Boat › Rail.");
    expect(places(done({ breadcrumb: [crumb("spot", "not-sure")], trail: [skipped("where")] }))).toBeNull();
    const many = { ...kit, locations: Array.from({ length: 7 }, (_, i) => ({ area: `Place ${i + 1}`, spot: null })) };
    expect(places(done({ trail: [skipped("where"), skipped("spot")] }), many)).toBe("Where it mounts: Place 1, Place 2, Place 3, Place 4, Place 5 and 2 more.");
  });
  test("where it mounts: on the Vehicle path, only for the shopper's own kind of vehicle", () => {
    const truck = {
      ...kit,
      vehicles: [{ make: "Ford", model: "F-150", yearFrom: 2018, yearTo: 2022, kind: "car_truck" as const, best: false }],
      locations: [{ area: "Aircraft", spot: "Yoke" }, { area: "Boat", spot: "Rail" }, { area: "Car & Truck", spot: "Seat Rail" }],
    };
    const s = done({ path: "vehicle", builderAnswers: [{ path: "vehicle", market: "US", vehicle: { year: 2020, make: "Ford", model: "F-150" } }], trail: [skipped("spot")] });
    expect(notAsked(flow, s, truck).places).toBe("Where it mounts: Car & Truck › Seat Rail.");
  });
  test("where it mounts: a place staff count as the chosen one is in it, others aren't", () => {
    const merged = defaultFlow();
    merged.paths.find((p) => p.id === "device")!.questions.find((q) => q.id === "where")!.answers.sameAs = { Kayak: "Boat" };
    const k = { ...kit, locations: [{ area: "Kayak", spot: "Track" }, { area: "Car & Truck", spot: "Dash" }] };
    expect(notAsked(merged, done({ breadcrumb: [crumb("where", "boat")], trail: [skipped("spot")] }), k).places).toBe("Where it mounts: Kayak › Track.");
  });
});
