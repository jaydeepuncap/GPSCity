import { describe, expect, test } from "vitest";
import type { Role } from "../../engine/types";
import { withSections } from "./kit-sections";

const part = (title: string, ...roles: Role[]) => ({ title, roles });
const sections = (parts: Array<ReturnType<typeof part>>, pole = false) => withSections(parts, pole).map((p) => `${p.section}: ${p.title}`);

describe("which section a part goes in", () => {
  test("an ordinary kit: holder, base, arm, whatever RAM's order", () => {
    expect(sections([part("Arm", "arm"), part("Plate", "plate", "base"), part("Holder", "holder")])).toEqual(["holder: Holder", "base: Plate", "arm: Arm"]);
  });
  test("a plate goes with the mounting base", () => {
    expect(sections([part("Adapter plate", "plate")])).toEqual(["base: Adapter plate"]);
  });
  test("no role: other parts, last, never a guess from the name", () => {
    expect(sections([part("A holder by its name only"), part("Base", "base")])).toEqual(["base: Base", "other: A holder by its name only"]);
  });
  test("acceptance test 4: a pole kit shows its four sections in order", () => {
    // Made-up names in RAM's style, not in the order they are shown.
    const parts = [
      part("Example Spring Loaded Laptop Tray", "holder"),
      part('9" Upper Pole with Double Swing Arms & Round Plate', "upper_pole"),
      part("No-Drill Vehicle Base for Example Trucks", "base"),
      part('10" Lower Pole', "lower_pole"),
    ];
    expect(withSections(parts, true).map((p) => p.section)).toEqual(["vehicle_base", "lower_pole", "upper_pole_swing", "laptop_tray"]);
  });
  test("a pole kit without swing arms doesn't claim them", () => {
    expect(sections([part('8" Upper Pole', "upper_pole")], true)).toEqual(['upper_pole: 8" Upper Pole']);
  });
  test("in a pole kit, a plate at the top is not the vehicle base; a vehicle base without a role is", () => {
    expect(sections([part("Large Round Plate with Ball", "base"), part("VESA Plate with Ball", "plate", "base"), part("Universal Drill-Down Vehicle Base")], true)).toEqual([
      "vehicle_base: Universal Drill-Down Vehicle Base",
      "other: Large Round Plate with Ball",
      "other: VESA Plate with Ball",
    ]);
  });
  test("a tablet holder on a pole is not called a laptop tray", () => {
    expect(sections([part('Universal Holder for 9"-11" Tablets', "holder")], true)).toEqual(['holder: Universal Holder for 9"-11" Tablets']);
  });
  test("a pole RAM only calls a pole goes by its name; its rubber cap doesn't", () => {
    expect(sections([part('12" Upper Pole with Square Top', "pole"), part('12" Lower Pole', "pole"), part("Rubber Cap for Pole", "pole")], true)).toEqual([
      'lower_pole: 12" Lower Pole',
      'upper_pole: 12" Upper Pole with Square Top',
      "other: Rubber Cap for Pole",
    ]);
  });
  test("a small kit bought as one part goes with its base, or its lower pole", () => {
    const mount = { ...part("Double Ball Mount", "base", "arm"), madeOf: [part("Arm", "arm"), part("Plate", "plate", "base")] };
    expect(sections([mount, part("Holder", "holder")])).toEqual(["holder: Holder", "base: Double Ball Mount"]);
    const poles = { ...part("Tele-Pole", "lower_pole", "upper_pole"), madeOf: [part("Upper Pole with Swing Arms", "upper_pole"), part("Lower Pole", "lower_pole")] };
    expect(sections([poles], true)).toEqual(["lower_pole: Tele-Pole"]);
  });
  test("a security kit for laptop mounts is not a vehicle base", () => {
    expect(sections([part("Security Kit for RAM® Laptop Mounts")], true)).toEqual(["other: Security Kit for RAM® Laptop Mounts"]);
  });
});
