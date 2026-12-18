// P.2: wording of history lines (pure functions, no database).
import { describe, expect, test } from "vitest";
import { correctionSummary, describeValue, ramChanges, shopifyChanges, type RamVersionFacts, type ShopifyFacts } from "./record";

const ram = (over: Partial<RamVersionFacts> = {}): RamVersionFacts => ({
  title: "Plate",
  barcode: "111",
  solutionType: "Components",
  ballSize: "C",
  drilling: "required",
  isLegacy: false,
  partTypes: '["Ball","Base"]',
  holePatterns: '["AMPS 4-Hole"]',
  mountMethods: '["Drill-Down"]',
  armLength: null,
  devices: 173,
  vehicles: 1,
  locations: 2,
  parts: 0,
  ...over,
});
const shop = (over: Partial<ShopifyFacts> = {}): ShopifyFacts => ({
  title: "RAM Plate",
  handle: "ram-plate",
  vendor: "RAM Mount",
  status: "ACTIVE",
  mpn: "RAM-202U",
  availability: null,
  sku: "GC-1",
  barcode: "111",
  ...over,
});

describe("history wording", () => {
  test("a RAM change names what changed, with counts and short values", () => {
    expect(ramChanges(ram(), ram())).toEqual([]);
    expect(ramChanges(ram(), ram({ title: "Plate v2", devices: 176 }))).toEqual(["title", "devices (173 → 176)"]);
    expect(ramChanges(ram(), ram({ ballSize: "D", drilling: "not_needed", mountMethods: '["Suction Cup"]' }))).toEqual([
      "ball size (C → D)",
      "mounting (drilling needed → no drilling)",
    ]);
    expect(ramChanges(ram(), ram({ mountMethods: '["Drill-Down","Bolt"]' }))).toEqual(["mounting"]);
    expect(ramChanges(ram(), ram({ partTypes: '["Ball"]', holePatterns: "[]", isLegacy: true, parts: 3 }))).toEqual([
      "type",
      "hole pattern",
      "now marked legacy",
      "parts (0 → 3)",
    ]);
  });

  test("a Shopify change ignores stock and price, and shows short values", () => {
    expect(shopifyChanges(shop(), shop()).words).toEqual([]);
    const c = shopifyChanges(shop(), shop({ mpn: "RAM-202", status: "DRAFT", title: "New title" }));
    expect(c.words).toEqual(["title", "status (ACTIVE → DRAFT)", "MPN (RAM-202U → RAM-202)"]);
    expect(c.fields.title).toEqual({ from: "RAM Plate", to: "New title" });
    expect(shopifyChanges(shop(), shop({ barcode: null })).words).toEqual(["barcode (111 → empty)"]);
  });

  test("staff edits read as a sentence, before → after", () => {
    expect(correctionSummary("ballSize", "C", "D")).toBe("Staff changed the ball size: C → D");
    expect(correctionSummary("ballSize", "C", "C")).toBe("Staff confirmed the ball size: C");
    expect(correctionSummary("partTypes", ["Ball"], ["Ball"])).toBe("Staff confirmed the type: Ball");
    expect(correctionSummary("drilling", "unknown", "required")).toBe("Staff changed the mounting (drilling): not known → drilling needed");
    expect(correctionSummary("partTypes", ["Ball", "Base"], ["Ball"])).toBe("Staff changed the type: Ball, Base → Ball");
    expect(correctionSummary("locations", [{ area: "Boat", spot: "Flat Surface" }], [{ area: "Kayak", spot: null }])).toBe(
      "Staff changed where it mounts: Boat › Flat Surface → Kayak",
    );
    expect(describeValue("devices", [{}, {}])).toBe("2 devices");
    expect(describeValue("ballSize", null)).toBe("none");
  });
});
