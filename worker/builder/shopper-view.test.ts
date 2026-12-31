import { describe, expect, test } from "vitest";
import type { FactsList } from "../../engine/questions/facts";
import type { QuestionStep } from "../../engine/questions/next-step";
import { toShopperStep } from "./shopper-view";

// MADE-UP data only.
const step: QuestionStep = {
  status: "question", path: "device", breadcrumb: [], trail: [], kitsLeft: 2, kitSkus: ["K1", "K2"], back: null, builderAnswers: [],
  question: { id: "drilling", title: "Is drilling OK?", help: null, options: [{ id: "no", label: "No drilling", kits: 0 }, { id: "ok", label: "Drilling is OK", kits: 2 }] },
};
const options = async (showCounts: boolean) => {
  const s = await toShopperStep({} as D1Database, "1", step, {} as FactsList, showCounts);
  return s.status === "question" ? s.question.options : null;
};

describe("an answer with no kits is marked for the page", () => {
  test("counts hidden: only the mark is sent, never a number", async () => {
    expect(await options(false)).toEqual([{ id: "no", label: "No drilling", hasKits: false }, { id: "ok", label: "Drilling is OK" }]);
  });
  test("counts shown", async () => {
    expect(await options(true)).toEqual([{ id: "no", label: "No drilling", kits: 0, hasKits: false }, { id: "ok", label: "Drilling is OK", kits: 2 }]);
  });
});
