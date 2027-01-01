import { describe, expect, test } from "vitest";
import { isWhenNeeded, makeModelNote, switched, type MakeModelRow } from "./make-model";

describe("the setting on the page", () => {
  test("switching one type leaves the others alone, whatever the spelling", () => {
    expect(switched(["Phone"], "Radio", true)).toEqual(["Phone", "Radio"]);
    expect(switched(["Phone", "radio"], "Radio", true)).toEqual(["Phone", "Radio"]);
    expect(switched(switched(["Phone", "Radio"], "Phone", false), "Phone", true)).toEqual(["Phone", "Radio"]); // no false "unsaved changes"
    expect(switched(["Phone", "radio"], "Radio", false)).toEqual(["Phone"]);
    expect(isWhenNeeded(["radio "], "Radio")).toBe(true);
  });

  test("the note says what shoppers get", () => {
    const row = { ramValue: "Radio", models: 1200, changes: null as MakeModelRow["changes"] };
    expect(makeModelNote(row, true)).toBe("1,200 models, all with the same kits. Shoppers aren't asked.");
    expect(makeModelNote(row, false)).toBe("1,200 models, all with the same kits. Shoppers are asked, but the answer changes nothing right now.");
    expect(makeModelNote({ ...row, models: 1, changes: "kits" }, true)).toBe("1 model: the kits depend on the model. Shoppers are asked for now.");
    expect(makeModelNote({ ...row, changes: "pin" }, false)).toBe("1,200 models: a kit is pinned for one model. Shoppers are asked.");
  });
});
