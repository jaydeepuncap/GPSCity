import { describe, expect, test } from "vitest";
import { changeSummary, flowChanges } from "./flow-diff";
import { defaultFlow, type QuestionFlow } from "./flow";

// MADE-UP edits only.
const qOf = (f: QuestionFlow, path: string, id: string) => f.paths.find((p) => p.id === path)!.questions.find((q) => q.id === id)!;

describe("what changed, in plain English", () => {
  test("no change: nothing", () => {
    expect(flowChanges(defaultFlow(), defaultFlow())).toEqual([]);
  });

  test("question order, hide, wording, switches and settings", () => {
    const a = defaultFlow();
    const b = defaultFlow();
    const dev = b.paths.find((p) => p.id === "device")!;
    const i = dev.questions.findIndex((q) => q.id === "drilling");
    const [d] = dev.questions.splice(i, 1);
    dev.questions.splice(dev.questions.findIndex((q) => q.id === "where"), 0, d);
    qOf(b, "device", "spot").shown = false;
    qOf(b, "device", "where").title = { en: "Where will it go?" };
    qOf(b, "device", "where").help = { en: "Pick a place." };
    qOf(b, "device", "drilling").autoSelect = false;
    b.settings.stopAtKits = 5;
    b.settings.showCounts = !a.settings.showCounts;
    expect(flowChanges(a, b)).toEqual([
      "Questions stop when 5 or fewer kits are left (was 3)",
      b.settings.showCounts ? "Kit counts are shown to shoppers" : "Kit counts are no longer shown to shoppers",
      "New question order on the Device path: Select Device Type → Select Make → Select Make and Model of Your Device → With case or without? → Is drilling OK? → Where will it go? → Select Exact Spot",
      'Turned off automatic selection for "Is drilling OK?" (Device path)',
      'Reworded "Where will you mount it?" to "Where will it go?" (Device path)',
      'New help line for "Where will it go?" (Device path)',
      'Hid the question "Select Exact Spot" (Device path)',
    ]);
  });

  test("answers: hide, show, pin, rename, back to RAM's wording, sort", () => {
    const a = defaultFlow();
    qOf(a, "device", "where").answers.hidden = ["Kayak"];
    qOf(a, "device", "where").answers.labels = { Boat: { en: "Boats" } };
    const b = structuredClone(a);
    const w = qOf(b, "device", "where").answers;
    w.hidden = ["Boat"];
    w.pinned = ["Car & Truck"];
    w.labels = { "Car & Truck": { en: "Car or truck" } };
    w.sort = "pinned_then_az";
    expect(flowChanges(a, b)).toEqual([
      'Answer order on "Where will you mount it?" (Device path): pinned first, then A–Z',
      'Hid "Boat" on "Where will you mount it?" (Device path)',
      'Showed "Kayak" again on "Where will you mount it?" (Device path)',
      'Pinned on "Where will you mount it?" (Device path): "Car & Truck"',
      'Renamed "Car & Truck" to "Car or truck" on "Where will you mount it?" (Device path)',
      '"Boat" uses RAM\'s wording again on "Where will you mount it?" (Device path)',
    ]);
  });

  test("component types: new, renamed, part types moved, removed", () => {
    const a = defaultFlow();
    const b = defaultFlow();
    b.componentGroups = b.componentGroups
      .filter((g) => g.id !== "adapter_plate")
      .map((g) => (g.id === "base" ? { ...g, name: { en: "Bases" }, ramLabels: [...g.ramLabels, "Adapter Plate"] } : g));
    b.componentGroups.push({ id: "docks", name: { en: "Docks" }, ramLabels: ["GDS Dock"] });
    expect(flowChanges(a, b)).toEqual([
      'Renamed the component type "Base" to "Bases"',
      'Added "Adapter Plate" to the component type "Bases"',
      'New component type "Docks" with "GDS Dock"',
      'Removed the component type "Adapter Plate"',
    ]);
  });

  test("a long summary is cut, saying how many more", () => {
    const a = defaultFlow();
    const b = defaultFlow();
    qOf(b, "device", "where").answers.labels = Object.fromEntries(["A", "B", "C", "D"].map((x) => [x, { en: `${x}!` }]));
    expect(changeSummary(a, b, 2).split("\n")).toEqual(['Renamed "A" to "A!" on "Where will you mount it?" (Device path)', 'Renamed "B" to "B!" on "Where will you mount it?" (Device path)', "…and 2 more changes"]);
  });

  test("pictures: new, changed and removed", () => {
    const pic = (n: number) => ({ id: `gid://shopify/MediaImage/${n}`, url: `https://cdn.shopify.com/s/files/1/${n}.png` });
    const a = defaultFlow();
    const b = defaultFlow();
    qOf(a, "device", "where").answers.pictures = { Boat: pic(1), Kayak: pic(2), Desk: pic(3) };
    qOf(b, "device", "where").answers.pictures = { "Car & Truck": pic(4), Boat: pic(5), Desk: pic(3) };
    expect(flowChanges(a, b)).toEqual([
      'New picture for "Car & Truck", "Boat" on "Where will you mount it?" (Device path)',
      'Removed the picture for "Kayak" on "Where will you mount it?" (Device path)',
    ]);
  });
});

test("make and model only when needed, on and off", () => {
  const a = defaultFlow();
  const b = defaultFlow();
  qOf(b, "device", "device_type").answers.modelWhenNeeded = ["Radio (Handheld)"];
  expect(flowChanges(a, b)).toEqual(['Make and model are asked only when they change the kits for "Radio (Handheld)" (Device path)']);
  expect(flowChanges(b, a)).toEqual(['Make and model are always asked again for "Radio (Handheld)" (Device path)']);
});
test("the vehicle after Laptop, not asked and asked again", () => {
  const a = defaultFlow();
  const b = defaultFlow();
  qOf(b, "device", "device_type").answers.vehicleNotAsked = ["Laptop"];
  expect(flowChanges(a, b)).toEqual(['The vehicle isn\'t asked any more for "Laptop": shoppers get only kits that aren\'t for certain vehicles (Device path)']);
  expect(flowChanges(b, a)).toEqual(['The vehicle is asked again for "Laptop" (Device path)']);
});
