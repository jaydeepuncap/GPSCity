import { describe, expect, test } from "vitest";
import type { AdminAnswer } from "../../../engine/questions/answers";
import { defaultFlow, type FlowQuestion } from "../../../engine/questions/flow";
import { hideImpact } from "./hide-impact";

// MADE-UP answers only.
const question = (id: string, notSure?: boolean): FlowQuestion => {
  const q = defaultFlow().paths.flatMap((p) => p.questions).find((x) => x.id === id)!;
  return notSure === undefined ? q : { ...q, notSure };
};
const answer = (label: string, kits: number, onlyHere: number): AdminAnswer => ({ id: "x", ramValue: label, label, renamed: false, hasPicture: false, pinned: null, hidden: false, kits, noKits: false, onlyHere, context: [], noValue: false });

describe("the warning before hiding an answer", () => {
  test("a place with kits only under it, Not sure on: they can still be reached through it", () => {
    expect(hideImpact(question("where", true), answer("Boat", 300, 214))).toBe('Hiding "Boat": 214 kits are listed only under Boat. Shoppers could still reach them through "Not sure / show all".');
  });
  test("Not sure off: they would not be reached at all", () => {
    expect(hideImpact(question("where", false), answer("Boat", 300, 1))).toBe('Hiding "Boat": 1 kit is listed only under Boat. Shoppers would not reach it at all.');
  });
  test("every kit also under another answer", () => {
    expect(hideImpact(question("where", true), answer("Kayak", 12, 0))).toBe('Hiding "Kayak": every kit under it is also listed under another answer, so shoppers can still reach all 12 kits.');
  });
  test("a model: shoppers with it would no longer find it, whatever happens to its kits", () => {
    expect(hideImpact(question("model"), answer("Phone 11", 98, 0))).toBe('Hiding "Phone 11": shoppers with this device would no longer find it. Its 98 kits are also listed under other models, so they stay available there.');
    expect(hideImpact(question("model"), answer("Phone 11", 3, 2))).toBe('Hiding "Phone 11": shoppers with this device would no longer find it. 2 kits are listed only under it.');
  });
});
