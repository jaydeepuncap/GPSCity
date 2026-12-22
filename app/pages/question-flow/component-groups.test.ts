import { describe, expect, test } from "vitest";
import { checkFlow, defaultFlow } from "../../../engine/questions/flow";
import { newGroupId, withGroups } from "./component-groups";

// MADE-UP groups only.
describe("component groups on the Question flow screen", () => {
  test("a new group's id follows the checker's rule and is unique", () => {
    expect(newGroupId("Docks & Cradles", [])).toBe("docks_cradles");
    expect(newGroupId("Docks", ["docks"])).toBe("docks_2");
    expect(newGroupId("Docks", ["docks", "docks_2"])).toBe("docks_3");
    expect(newGroupId("3-Pack Balls", [])).toBe("group_3_pack_balls");
    expect(newGroupId("Ünïcode Arm", [])).toBe("unicode_arm");
    expect(newGroupId("x".repeat(60), []).length).toBeLessThanOrEqual(30);
  });

  test("after a merge, wording, pins and hides for the removed group are dropped; the result passes the checker", () => {
    const f = defaultFlow();
    const q = f.paths.find((p) => p.id === "component")!.questions.find((x) => x.uses === "component.group")!;
    q.answers.pinned = ["ball", "base"];
    q.answers.hidden = ["adapter_plate"];
    q.answers.labels = { ball: { en: "Balls" }, base: { en: "Bases" } };
    const groups = f.componentGroups.filter((g) => g.id !== "base").map((g) => (g.id === "ball" ? { ...g, ramLabels: [...g.ramLabels, "Base"] } : g));
    const next = withGroups(f, groups);
    const nq = next.paths.find((p) => p.id === "component")!.questions.find((x) => x.uses === "component.group")!;
    expect(nq.answers.pinned).toEqual(["ball"]);
    expect(nq.answers.hidden).toEqual(["adapter_plate"]);
    expect(nq.answers.labels).toEqual({ ball: { en: "Balls" } });
    expect(next.componentGroups.find((g) => g.id === "ball")!.ramLabels).toEqual(["Ball", "Base"]);
    expect(checkFlow(next).ok).toBe(true);
  });

  test("the checker refuses a part type in two groups", () => {
    const f = defaultFlow();
    const groups = f.componentGroups.map((g) => (g.id === "ball" ? { ...g, ramLabels: [...g.ramLabels, "Base"] } : g));
    const r = checkFlow(withGroups(f, groups));
    expect(r.ok).toBe(false);
  });
});
