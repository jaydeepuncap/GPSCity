import { describe, expect, test } from "vitest";
import type { FactsList } from "../../engine/questions/facts";
import type { QuestionStep } from "../../engine/questions/next-step";
import { defaultFlow } from "../../engine/questions/flow";
import { toShopperStep } from "./shopper-view";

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

describe("an answer with no kits is marked for the page", () => {
  test("counts hidden: only the mark is sent, never a number", async () => {
    expect(await options(false)).toEqual([{ id: "no", label: "No drilling", hasKits: false }, { id: "ok", label: "Drilling is OK" }]);
  });
  test("counts shown", async () => {
    expect(await options(true)).toEqual([{ id: "no", label: "No drilling", kits: 0, hasKits: false }, { id: "ok", label: "Drilling is OK", kits: 2 }]);
  });
});
