import { describe, expect, test } from "vitest";
import type { Role } from "../../engine/types";
import { canSeparate, type KitToSeparate } from "./separate-parts";

const part = (title: string, ...roles: Role[]) => ({ title, roles, sold: true });
const kit = (title: string, parts: KitToSeparate["parts"], more: Partial<KitToSeparate> = {}) => canSeparate({ title, parts, poleKit: false, forDevice: true, ...more });
const ARM = part("RAM® Double Socket Arm - B Size Medium", "arm");
const PLATE = part("RAM® Round Plate with Ball - C Size", "plate", "base");
const HOLDER = part("RAM® X-Grip® Large Phone Holder with Ball", "holder");
const BASE = part("RAP® Flex Adhesive Base with Ball", "base");

// Names and parts lists as in RAM's own feed.
describe("can a kit be sold as its separate parts?", () => {
  test("yes when the list is complete: holder, arm and base", () => {
    expect(kit("RAM® X-Grip® Phone Mount with Flex Adhesive Base", [HOLDER, BASE, ARM])).toBe(true);
    expect(kit("RAM® Double Ball Mount with Garmin Fishfinder #6-32 Hardware", [part("Ball Adapter for Garmin"), ARM, PLATE])).toBe(true);
    expect(kit("RAM® Form-Fit Cradle with Suction Cup", [part("Form-Fit Cradle", "holder"), BASE])).toBe(true);
  });
  test("no when a part isn't sold on its own, or there is only one", () => {
    expect(kit("RAM® X-Grip® Phone Mount", [HOLDER, { ...BASE, sold: false }, ARM])).toBe(false);
    expect(kit("RAM® X-Grip® Phone Mount", [HOLDER])).toBe(false);
    expect(kit("RAM® X-Grip® Phone Mount", [])).toBe(false);
  });
  test("no when the same part comes twice: RAM lists it once", () => {
    expect(kit("RAM® Double Ball Mount with Two Round Plates - C Size Medium", [PLATE, ARM], { forDevice: false })).toBe(false);
    expect(kit("RAM® Double 75x75mm VESA Mount with Key Lock Knob - Long", [PLATE, ARM, part("Key Lock Knob")])).toBe(false);
    expect(kit("RAM® Snap-Link™ Mount with Short Arm & Two Diamond Plates", [part("Snap-Link™ Socket with Diamond Plate"), part("Snap-Link™ Short Double Ball Adapter")], { forDevice: false })).toBe(false);
    // The name says it of a part that is one product.
    expect(kit("RAM® Holder with Dual T-Bolt Track Base", [HOLDER, part("Dual T-Bolt Track Base", "base")])).toBe(true);
  });
  test("no when the holder is missing from RAM's list", () => {
    expect(kit("RAM® Lil Buddy™ Adhesive Dash Mount for Apple MagSafe (2020)", [BASE, part("RAM® Snap-Link™ Double Socket Arm - Short")])).toBe(false);
    expect(kit("RAM® Tough-Pole™ 22\" Camera Mount", [BASE, part("Tough-Pole™ 21\" Socket Arm with Universal Camera Adapter")])).toBe(false);
  });
  test("no when one end of the arm is missing, whatever else is in the list", () => {
    const tabTite = part("RAM® Tab-Tite™ Tablet Holder for Apple iPad Pro 9.7", "holder"); // Screwed to a plate: no ball.
    expect(kit("RAM® Tab-Tite™ Drill-Down Mount", [tabTite, PLATE, ARM])).toBe(false);
    expect(kit("RAM® Tab-Tite™ Mount with Clamp", [tabTite, PLATE, ARM, part("Glare Shield Clamp Ball Base", "base")])).toBe(true);
    expect(kit("RAM® Double Ball Mount with Key Lock Knob - C Size Long", [PLATE, ARM, part("Key Lock Knob with Brass Insert")], { forDevice: false })).toBe(false);
  });
  test("no when the arm is missing: two parts with a ball, and nothing to join them", () => {
    expect(kit("RAM® X-Grip® Phone Mount with Twist-Lock™ Low-Profile Suction Cup", [HOLDER, BASE])).toBe(false);
  });
  test("a pole kit needs its lower and upper pole, and its tray when it is for a laptop", () => {
    const poles = [part("Vehicle Base"), part("Lower Pole", "lower_pole"), part("Upper Pole with Double Swing Arms", "upper_pole")];
    const tray = part("Laptop Tray", "holder");
    expect(kit("RAM® No-Drill™ Laptop Mount", [...poles, tray], { poleKit: true })).toBe(true);
    expect(kit("RAM® No-Drill™ Laptop Mount", poles, { poleKit: true })).toBe(false);
    expect(kit("RAM® No-Drill™ Vehicle Mount", poles, { poleKit: true, forDevice: false })).toBe(true);
    expect(kit("RAM® No-Drill™ Laptop Mount", [poles[0], poles[2], tray], { poleKit: true })).toBe(false);
  });
});
