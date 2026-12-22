import { describe, expect, test } from "vitest";
import { componentMap, unmappedMessage } from "./component-map";
import type { ComponentFacts, FactsList } from "./facts";
import { defaultFlow, type QuestionFlow } from "./flow";

// MADE-UP parts only.
const part = (sku: string, partTypes: string[]): ComponentFacts => ({ sku, title: sku, labels: [], partTypes, ballSize: null, armLength: null });
const facts = (components: ComponentFacts[]): FactsList => ({ market: "US", kits: [], components, deviceHides: [], notes: [] });
const flow = (): QuestionFlow => {
  const f = defaultFlow();
  f.componentGroups = [
    { id: "arms", name: { en: "Arms" }, ramLabels: ["Double Socket Arm", "Single Socket Arm"] },
    { id: "bases", name: { en: "Bases" }, ramLabels: ["Ball Base"] },
  ];
  return f;
};

describe("component map (made-up parts)", () => {
  const list = facts([
    part("P1", ["Double Socket Arm"]),
    part("P2", ["Single Socket Arm", "Double Socket Arm"]),
    part("P3", ["Ball Base"]),
    part("P4", ["Hitch Mount"]),
    part("P5", ["Hitch Mount", "Ball Base"]),
    part("P6", ["Gizmo"]),
    part("P7", []),
  ]);

  test("each group with its RAM part types and parts (a part counts once per group)", () => {
    const m = componentMap(flow(), list);
    expect(m.groups).toEqual([
      { id: "arms", name: "Arms", labels: [{ label: "Double Socket Arm", parts: 2 }, { label: "Single Socket Arm", parts: 1 }], parts: 2 },
      { id: "bases", name: "Bases", labels: [{ label: "Ball Base", parts: 2 }], parts: 2 },
    ]);
    expect(m.parts).toBe(7);
    expect(m.noType).toBe(1);
  });

  test("part types in no group are listed, most parts first", () => {
    expect(componentMap(flow(), list).unmappedParts).toBe(3);
    expect(componentMap(flow(), list).unmapped).toEqual([
      { label: "Hitch Mount", parts: 2 },
      { label: "Gizmo", parts: 1 },
    ]);
  });

  test("labels are matched exactly, as the shopper questions do", () => {
    const m = componentMap(flow(), facts([part("P1", ["double socket arm"])]));
    expect(m.unmapped).toEqual([{ label: "double socket arm", parts: 1 }]);
  });

  test("a group label no part has shows 0", () => {
    expect(componentMap(flow(), facts([part("P1", ["Ball Base"])])).groups[0].labels).toEqual([
      { label: "Double Socket Arm", parts: 0 },
      { label: "Single Socket Arm", parts: 0 },
    ]);
  });

  test("the Overview message", () => {
    expect(unmappedMessage(componentMap(flow(), list))).toBe('2 RAM part types aren\'t in a component group ("Hitch Mount", "Gizmo"), so shoppers can\'t find those 3 parts by type.');
    expect(unmappedMessage(componentMap(flow(), facts([part("P1", ["Gizmo"])])))).toBe('1 RAM part type isn\'t in a component group ("Gizmo"), so shoppers can\'t find that part by type.');
    expect(unmappedMessage(componentMap(flow(), facts([part("P1", ["Ball Base"])])))).toBeNull();
    // A part with two unmapped types counts once.
    expect(unmappedMessage(componentMap(flow(), facts([part("P1", ["Gizmo", "Widget"])])))).toBe('2 RAM part types aren\'t in a component group ("Gizmo", "Widget"), so shoppers can\'t find that part by type.');
    const many = facts(["A", "B", "C", "D", "E"].map((t, i) => part(`P${i}`, [t])));
    expect(unmappedMessage(componentMap(flow(), many))).toBe('5 RAM part types aren\'t in a component group ("A", "B", "C" and 2 more), so shoppers can\'t find those 5 parts by type.');
  });
});
