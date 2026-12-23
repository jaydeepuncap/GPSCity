import { describe, expect, test } from "vitest";
import { normaliseProduct, parseBallSize, ramImageUrl, splitList, type RawMetafield, type RawRamProduct } from "./normalise";

// MADE-UP products only (no client data). Shapes copy RAM's feed format.

const ctx = (key: string, value: unknown): RawMetafield => ({ namespace: "ss_context", key, type: "single_line_text_field", value });
const attr = (key: string, value: unknown): RawMetafield => ({ namespace: "variant_attrs", key, type: "json", value });

function product(metafields: RawMetafield[], over: Partial<RawRamProduct> = {}, sku = "TEST-KIT-1U"): RawRamProduct {
  return {
    handle: sku,
    title: "Test Phone Mount",
    product_type: "Vehicle Mounts",
    tags: ["Complete kits", "best", "best"],
    variants: [{ sku, barcode: "000000000001", price: "49.99", metafields }],
    ...over,
  };
}

function clean(metafields: RawMetafield[], over: Partial<RawRamProduct> = {}) {
  const r = normaliseProduct(product(metafields, over));
  if (!r.ok) throw new Error(r.error);
  return r.product;
}

describe("identity", () => {
  test("SKU, barcode, legacy flag, RAM price stored as a number", () => {
    const p = clean([], { title: "Old Laptop Mount (Legacy)" });
    expect(p.sku).toBe("TEST-KIT-1U");
    expect(p.barcode).toBe("000000000001");
    expect(p.isLegacy).toBe(true);
    expect(p.ramPrice).toBe(49.99);
  });

  test("missing SKU, missing barcode or no variant is an error, not a guess", () => {
    expect(normaliseProduct({ variants: [] })).toEqual({ ok: false, error: "no variant" });
    expect(normaliseProduct({ variants: [{ sku: " ", barcode: "1" }] })).toEqual({ ok: false, error: "missing SKU" });
    const r = normaliseProduct({ variants: [{ sku: "X-1", barcode: "" }] });
    expect(r.ok).toBe(false);
  });
});

describe("devices: each field read in its own order", () => {
  test("Type>Make>Model and Make>Type>Model give the same device, not swapped", () => {
    const p = clean([
      ctx("device_make_model", "Phone>Acme>Phone 11|Tablet>Acme>Tab 5"),
      ctx("make_device_model", "Acme>Phone>Phone 11|Acme>Tablet>Tab 5"),
    ]);
    expect(p.devices.map((d) => [d.make, d.model, d.types])).toEqual([
      ["Acme", "Phone 11", ["Phone"]],
      ["Acme", "Tab 5", ["Tablet"]],
    ]);
  });

  test("best-fit list (Make>Type>Model) is marked; best-only devices are flagged as not in the main list", () => {
    const p = clean([
      ctx("device_make_model", "Phone>Acme>Phone 11"),
      ctx("device_make_model_best", "Acme>Phone>Phone 11|Acme>Phone>Phone 12"),
    ]);
    const d11 = p.devices.find((d) => d.model === "Phone 11")!;
    const d12 = p.devices.find((d) => d.model === "Phone 12")!;
    expect(d11).toMatchObject({ make: "Acme", best: true, listed: true });
    expect(d12).toMatchObject({ make: "Acme", best: true, listed: false, types: ["Phone"] });
  });

  test("compatible_devices (JSON object) adds devices with no type", () => {
    const p = clean([attr("compatible", { compatible_devices: { Zed: ["Scanner 9"] } })]);
    expect(p.devices).toEqual([{ make: "Zed", model: "Scanner 9", types: [], best: false, listed: true, sources: ["compatible_devices"] }]);
  });

  test("one device under two device types keeps both types once", () => {
    const p = clean([ctx("device_make_model", "Handheld PC>Zed>MC9|Scanner>Zed>MC9|Scanner>Zed>MC9")]);
    expect(p.devices).toHaveLength(1);
    expect(p.devices[0].types).toEqual(["Handheld PC", "Scanner"]);
  });

  test("malformed entries are counted as a warning, not guessed", () => {
    const p = clean([ctx("device_make_model", "Phone>Acme|Phone>Acme>Phone 11")]);
    expect(p.devices).toHaveLength(1);
    expect(p.warnings.join(" ")).toMatch(/1 device entry/);
  });
});

describe("vehicles: orders, ranges and kinds", () => {
  test("Make>Model>Year and Year>Make>Model agree; single years become ranges", () => {
    const p = clean([
      ctx("make_model_year", "Ford>F-150>2015|Ford>F-150>2016|Ford>F-150>2017|Ford>F-150>2019"),
      ctx("year_make_model", "2015>Ford>F-150|2016>Ford>F-150"),
    ]);
    expect(p.vehicles).toEqual([
      { make: "Ford", model: "F-150", yearFrom: 2015, yearTo: 2017, kind: "car_truck", best: false },
      { make: "Ford", model: "F-150", yearFrom: 2019, yearTo: 2019, kind: "car_truck", best: false },
    ]);
  });

  test("motorcycle field is Year>Make>Model and marked as motorcycle", () => {
    const p = clean([ctx("make_model_motorcycle", "2021>Moto>Scrambler|2022>Moto>Scrambler")]);
    expect(p.vehicles).toEqual([{ make: "Moto", model: "Scrambler", yearFrom: 2021, yearTo: 2022, kind: "motorcycle", best: false }]);
  });

  test("best-fit vehicles are marked separately", () => {
    const p = clean([ctx("make_model_year_best", "Acme>Truck X>2020")]);
    expect(p.vehicles).toEqual([{ make: "Acme", model: "Truck X", yearFrom: 2020, yearTo: 2020, kind: "car_truck", best: true }]);
  });

  test("compatible_vehicles reads the range inside the model text; no range = unknown years", () => {
    const p = clean([attr("compatible", { compatible_vehicles: { Haulco: ["T6 (2000-2024)", "T8"] } })]);
    expect(p.vehicles).toEqual([
      { make: "Haulco", model: "T6", yearFrom: 2000, yearTo: 2024, kind: "car_truck", best: false },
      { make: "Haulco", model: "T8", yearFrom: null, yearTo: null, kind: "car_truck", best: false },
    ]);
  });

  test("an unreadable year is a warning, not a vehicle", () => {
    const p = clean([ctx("make_model_year", "Ford>F-150>20xx")]);
    expect(p.vehicles).toEqual([]);
    expect(p.warnings.join(" ")).toMatch(/1 vehicle entry/);
  });
});

describe("location and drilling", () => {
  test('the field called "vehicle" is a mounting location', () => {
    const p = clean([ctx("vehicle", "Car & Truck>Dashboard|Boat>Flat Surface|Desk|Car & Truck>Dashboard")]);
    expect(p.locations).toEqual([
      { area: "Car & Truck", spot: "Dashboard" },
      { area: "Boat", spot: "Flat Surface" },
      { area: "Desk", spot: null },
    ]);
    expect(p.vehicles).toEqual([]);
  });

  test("Drill-Down means drilling required", () => {
    expect(clean([ctx("mount_function", "Drill-Down")]).drilling).toBe("required");
  });

  test("other methods mean no drilling", () => {
    expect(clean([ctx("mount_function", "Suction Cup")]).drilling).toBe("not_needed");
  });

  test("no mount method means UNKNOWN, never 'not needed'", () => {
    expect(clean([]).drilling).toBe("unknown");
    expect(clean([ctx("mount_function", "  ")]).drilling).toBe("unknown");
  });
});

describe("parts and connections", () => {
  test("a part can have several roles", () => {
    const p = clean([ctx("part_type", "Ball|Adapter Plate|Base"), ctx("solution_type", "Components")]);
    expect(p.solutionType).toBe("Components");
    expect(p.partTypes).toEqual(["Ball", "Adapter Plate", "Base"]);
  });

  test("ball size from either field, as one letter; disagreement is a warning", () => {
    expect(parseBallSize('C Size 1.5" (Holds 4 lbs)')).toBe("C");
    expect(parseBallSize('Snap-Link 3/4" (Holds 1 lb)')).toBe("SNAP-LINK");
    expect(parseBallSize("Medium")).toBeNull();
    const a = clean([attr("ball_and_arm", { ball_size: "B", socket_arm_length: "Medium" })]);
    expect([a.ballSize, a.ballSizeSource, a.armLength]).toEqual(["B", "ball_and_arm", "Medium"]);
    const s = clean([ctx("ball_and_socket_size", 'D Size 2.25" (Holds 6 lbs)')]);
    expect([s.ballSize, s.ballSizeSource]).toEqual(["D", "ball_and_socket_size"]);
    const x = clean([attr("ball_and_arm", { ball_size: "B" }), ctx("ball_and_socket_size", 'C Size 1.5"')]);
    expect(x.ballSize).toBe("B");
    expect(x.warnings.join(" ")).toMatch(/disagrees/);
  });

  test("hole patterns become a list", () => {
    expect(clean([ctx("hole_pattern", "AMPS 4-Hole|75 x 75 VESA")]).holePatterns).toEqual(["AMPS 4-Hole", "75 x 75 VESA"]);
  });

  test("kit contents keep SKUs only; RAM's own store ids are thrown away", () => {
    const p = clean([attr("components", { "PART-HOLDER-1U": "41937188192406", "PART-ARM-1U": "41937114628246" })]);
    expect(p.components).toEqual(["PART-HOLDER-1U", "PART-ARM-1U"]);
    expect(JSON.stringify(p)).not.toContain("41937188192406");
  });

  test("a kit listing itself is ignored with a warning (no endless loop later)", () => {
    const p = clean([attr("components", { "TEST-KIT-1U": "1", "PART-A": "2" })]);
    expect(p.components).toEqual(["PART-A"]);
    expect(p.rawComponentCount).toBe(2); // RAM's raw list is still counted
    expect(p.warnings.join(" ")).toMatch(/lists itself/);
  });

  test("part variations are split into SKU and label", () => {
    const p = clean([attr("part_variation", { arm_length: ["TEST-KIT-1U_Medium Arm", "TEST-KIT-C-1U_Long Arm"] })]);
    expect(p.partVariations).toEqual([
      { kind: "arm_length", sku: "TEST-KIT-1U", label: "Medium Arm" },
      { kind: "arm_length", sku: "TEST-KIT-C-1U", label: "Long Arm" },
    ]);
  });
});

describe("stored but not used for ranking", () => {
  test("best tag, three_month, three_year are kept as plain values", () => {
    const p = clean([ctx("three_month", "68"), ctx("three_year", "1,163")]);
    expect(p.ramBestTag).toBe(true);
    expect(p.threeMonth).toBe(68);
    expect(p.threeYear).toBe(1163);
    expect(p.tags).toEqual(["Complete kits", "best"]); // duplicates removed
  });
});

test("splitList trims, drops blanks and duplicates", () => {
  expect(splitList(" a | b ||a|")).toEqual(["a", "b"]);
  expect(splitList(undefined)).toEqual([]);
});

describe("RAM's picture (made-up links; kept outside the clean record)", () => {
  const pic = (images: unknown) => ramImageUrl(product([], { images }));
  test("the lowest position wins; ties and missing positions keep RAM's order", () => {
    expect(pic([{ position: 2, src: "https://images.example.test/b.jpg" }, { position: 1, src: "https://images.example.test/a.jpg" }])).toBe("https://images.example.test/a.jpg");
    expect(pic([{ position: 1, src: "https://images.example.test/first.jpg" }, { position: 1, src: "https://images.example.test/second.jpg" }])).toBe("https://images.example.test/first.jpg");
    expect(pic([{ src: "https://images.example.test/no-position.jpg" }, { position: 3, src: "https://images.example.test/three.jpg" }])).toBe("https://images.example.test/three.jpg");
    expect(pic([{ position: "2", src: "https://images.example.test/two.jpg" }, { position: "10", src: "https://images.example.test/ten.jpg" }])).toBe("https://images.example.test/two.jpg");
  });
  test("only plain https links up to 2000 characters; anything else is skipped", () => {
    expect(pic([{ position: 1, src: "http://images.example.test/a.jpg" }, { position: 2, src: "https://images.example.test/b.jpg" }])).toBe("https://images.example.test/b.jpg");
    expect(pic([{ position: 1, src: "javascript:alert(1)" }])).toBeNull();
    expect(pic([{ position: 1, src: `https://images.example.test/${"x".repeat(2000)}.jpg` }])).toBeNull();
    expect(pic([{ position: 1, src: "not a link" }, { position: 2, src: 42 }, null, "https://images.example.test/bare-string.jpg"])).toBeNull();
  });
  test("no pictures, or not a list: none", () => {
    expect(pic(undefined)).toBeNull();
    expect(pic([])).toBeNull();
    expect(pic({ src: "https://images.example.test/a.jpg" })).toBeNull();
  });
  test("the clean record (the product's fingerprint) is the same with or without pictures", () => {
    const without = normaliseProduct(product([ctx("solution_type", "Complete kits")]));
    const withPics = normaliseProduct(product([ctx("solution_type", "Complete kits")], { images: [{ position: 1, src: "https://images.example.test/a.jpg" }] }));
    expect(withPics).toEqual(without);
    expect(JSON.stringify(withPics)).not.toContain("images.example.test");
  });
});
