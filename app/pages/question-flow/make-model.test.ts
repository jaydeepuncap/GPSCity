import { describe, expect, test } from "vitest";
import { checkFlow, defaultFlow } from "../../../engine/questions/flow";
import { isOn, makeModelNote, switched, timingChosen, timingOf, vehicleNote, vehicleRow, withTiming, type MakeModelRow } from "./make-model";

describe("the setting on the page", () => {
  test("switching one type leaves the others alone, whatever the spelling", () => {
    expect(switched(["Phone"], "Radio", true)).toEqual(["Phone", "Radio"]);
    expect(switched(["Phone", "radio"], "Radio", true)).toEqual(["Phone", "Radio"]);
    expect(switched(switched(["Phone", "Radio"], "Phone", false), "Phone", true)).toEqual(["Phone", "Radio"]); // no false "unsaved changes"
    expect(switched(["Phone", "radio"], "Radio", false)).toEqual(["Phone"]);
    expect(isOn(["radio "], "Radio")).toBe(true);
  });

  test("the choice is saved on Device type, and choosing back is no change", () => {
    const f = defaultFlow(), device = (x: typeof f) => x.paths.find((p) => p.id === "device")!;
    const on = withTiming(withTiming(f, "device", "model", ["Radio (Handheld)"]), "device", "vehicle", ["Laptop"]);
    expect(checkFlow(JSON.parse(JSON.stringify(on))).ok).toBe(true);
    expect([timingChosen(device(on), "model"), timingChosen(device(on), "vehicle")]).toEqual([["Radio (Handheld)"], ["Laptop"]]);
    expect(JSON.stringify(withTiming(withTiming(on, "device", "vehicle", []), "device", "model", []))).toBe(JSON.stringify(f));
    expect(JSON.stringify(withTiming(withTiming(on, "device", "model", []), "device", "model", ["Radio (Handheld)"]))).toBe(JSON.stringify(on));
  });
  test("make and model open it on the Device path only; the vehicle's row comes after the device's questions", () => {
    const f = defaultFlow();
    const open = (id: string) => f.paths.find((p) => p.id === id)!.questions.map((q) => [q.id, timingOf(f.paths.find((p) => p.id === id)!, q)]).filter(([, t]) => t);
    expect(open("device")).toEqual([["make", "model"], ["model", "model"]]);
    expect(open("vehicle")).toEqual([]);
    expect(vehicleRow(f, f.paths[0])).toMatchObject({ types: ["laptop"], after: "case", notAsked: [] });
  });
  test("the vehicle's note says how many kits shoppers stop seeing", () => {
    expect(vehicleNote({ ramValue: "Laptop", kits: 20, free: 9 })).toBe("Shoppers see only the 9 kits that aren't for certain vehicles. The other 11 aren't shown to them.");
    expect(vehicleNote({ ramValue: "Laptop", kits: 2, free: 1 })).toBe("Shoppers see only the 1 kit that isn't for certain vehicles. The other 1 isn't shown to them.");
    expect(vehicleNote({ ramValue: "Laptop", kits: 20, free: 0 })).toBe("All 20 kits are for certain vehicles now, so shoppers are asked all the same.");
    expect(vehicleNote({ ramValue: "Laptop", kits: 5, free: 5 })).toContain("see them all");
    expect(vehicleNote({ ramValue: "Laptop", kits: 1, free: 0 })).toBe("The only kit is for certain vehicles now, so shoppers are asked all the same.");
    expect(vehicleNote({ ramValue: "Laptop", kits: 1, free: 1 })).toBe("The only kit isn't for certain vehicles, so shoppers see it.");
  });

  test("the note says what shoppers get", () => {
    const row = { ramValue: "Radio", models: 1200, changes: null as MakeModelRow["changes"] };
    expect(makeModelNote(row, true)).toBe("1,200 models, all with the same kits. Shoppers aren't asked.");
    expect(makeModelNote(row, false)).toBe("1,200 models, all with the same kits. Shoppers are asked, but the answer changes nothing right now.");
    expect(makeModelNote({ ...row, models: 1, changes: "kits" }, true)).toBe("1 model: the kits depend on the model. Shoppers are asked for now.");
    expect(makeModelNote({ ...row, changes: "pin" }, false)).toBe("1,200 models: a kit is pinned for one model. Shoppers are asked.");
  });
});
