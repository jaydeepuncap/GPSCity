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

  test("after a merge, the picture for the removed group is dropped too", () => {
    const f = defaultFlow();
    const pic = { id: "gid://shopify/MediaImage/1", url: "https://cdn.shopify.com/s/files/1/a.png" };
    const of = (x: typeof f) => x.paths.find((p) => p.id === "component")!.questions.find((q) => q.uses === "component.group")!;
    of(f).answers.pictures = { ball: pic, base: pic };
    expect(of(withGroups(f, f.componentGroups.filter((g) => g.id !== "base"))).answers.pictures).toEqual({ ball: pic });
    expect("pictures" in of(withGroups(defaultFlow(), f.componentGroups)).answers).toBe(false);
  });

  test("after a merge, a condition follows the group; when a group is only removed, its case goes", () => {
    const f = defaultFlow();
    const size = (x: typeof f) => x.paths.find((p) => p.id === "component")!.questions.find((q) => q.id === "size")!;
    size(f).when = { mode: "only", lines: [[{ question: "component_type", answers: ["base", "ball"] }]] };
    const merged = withGroups(f, f.componentGroups.filter((g) => g.id !== "base").map((g) => (g.id === "ball" ? { ...g, ramLabels: [...g.ramLabels, "Base"] } : g)));
    expect(size(merged).when).toEqual({ mode: "only", lines: [[{ question: "component_type", answers: ["ball"] }]] });
    const gone = withGroups(f, f.componentGroups.filter((g) => g.id !== "base" && g.id !== "ball"));
    expect("when" in size(gone)).toBe(false);
    expect(checkFlow(merged).ok && checkFlow(gone).ok).toBe(true);
    expect(JSON.stringify(withGroups(f, f.componentGroups).paths)).toBe(JSON.stringify(f.paths));
  });
});
