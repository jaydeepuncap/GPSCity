import { describe, expect, test } from "vitest";
import type { KitFacts } from "./facts";
import { answerKits, detailList, kitDetailLists } from "./kit-details";

// MADE-UP kits only.
const kit = (sku: string, details?: KitFacts["details"]) => ({ sku, details }) as KitFacts;
const kits = [
  kit("A", { mount: ["Rail"], arm: ["Long"] }),
  kit("B", { mount: ["rail ", "Track"] }),
  kit("C", { mount: ["Rail", "RAIL"] }),
  kit("D", { mount: ["Track", "Rail"] }),
  kit("E", { mount: ["Magnetic"] }),
  kit("F"),
];

describe("RAM's values and the kits behind them", () => {
  const list = detailList(kits, "mount");
  test("most kits first, spelled as RAM does most often; each kit counts once per value", () => {
    expect(list.values).toEqual([{ value: "Rail", kits: 4 }, { value: "Track", kits: 2 }, { value: "Magnetic", kits: 1 }]);
  });
  test("every kit is in one group, also those RAM says nothing about", () => {
    expect(list.groups.map((g) => [g.values.join("+"), g.kits.join()])).toEqual([["Rail", "A,C"], ["Rail+Track", "B,D"], ["Magnetic", "E"], ["", "F"]]);
  });
  test("one list for each detail", () => {
    const all = kitDetailLists(kits);
    expect(Object.keys(all)).toEqual(["mount", "ball", "arm"]);
    expect(all.ball).toEqual({ values: [], groups: [{ values: [], kits: ["A", "B", "C", "D", "E", "F"] }] });
  });
  test("an answer keeps a kit when any of its values matches, whatever the capitals; a kit in two answers is counted once as such", () => {
    const r = answerKits(list, [{ keeps: ["RAIL"] }, { keeps: ["track", "Suction Cup"] }, { keeps: [] }]);
    expect(r.byAnswer.map((x) => x.join())).toEqual(["A,C,B,D", "B,D", ""]);
    expect(r.none).toEqual(["E", "F"]);
    expect(r.several).toBe(2);
  });
});
