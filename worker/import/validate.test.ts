import { describe, expect, test } from "vitest";
import { DEFAULT_IMPORT_LIMITS, mergeLimits, validateImport, type ValidationInput } from "./validate";
import type { ImportCounts, WriteSummary } from "./write";

const counts = (over: Partial<ImportCounts> = {}): ImportCounts => ({
  products: 1000,
  kits: 400,
  kitsWithParts: 380,
  partReferences: 1500,
  partReferencesUsable: 1500,
  brokenPartReferences: 9,
  devices: 300,
  vehicleProducts: 100,
  legacy: 10,
  ...over,
});

const summary = (c: ImportCounts, over: Partial<WriteSummary> = {}): WriteSummary => ({
  importId: "x",
  productsTotal: c.products,
  newVersions: 0,
  added: 0,
  changed: 0,
  removed: 0,
  counts: c,
  problems: [],
  warningsCount: 0,
  duplicateSkus: 0,
  duplicateBarcodes: 0,
  ...over,
});

const input = (over: Partial<ValidationInput> = {}): ValidationInput => ({
  fileComplete: true,
  fileProblems: [],
  badProducts: 0,
  summary: summary(counts()),
  liveCounts: counts(),
  limits: DEFAULT_IMPORT_LIMITS,
  ...over,
});

describe("validateImport", () => {
  test("an ordinary night passes", () => {
    expect(validateImport(input())).toMatchObject({ ok: true, blocking: [] });
  });

  test("the very first import (nothing live yet) passes without drop checks", () => {
    expect(validateImport(input({ liveCounts: null })).ok).toBe(true);
  });

  test("an incomplete file is blocked with the reader's reasons", () => {
    const r = validateImport(input({ fileComplete: false, fileProblems: ["The header says 5 products, but the file contains 2."] }));
    expect(r.ok).toBe(false);
    expect(r.blocking).toContain("The header says 5 products, but the file contains 2.");
  });

  test("a drop of more than 5% in kits is blocked; exactly 5% is allowed", () => {
    expect(validateImport(input({ summary: summary(counts({ kits: 380 })) })).ok).toBe(true); // −5.0%
    const r = validateImport(input({ summary: summary(counts({ kits: 379 })) })); // −5.25%
    expect(r.ok).toBe(false);
    expect(r.blocking[0]).toBe("Complete kits dropped from 400 to 379 (−5.3%), more than the 5% allowed.");
  });

  test("a half-empty file is blocked on every count that fell", () => {
    const half = counts({ products: 500, kits: 200, kitsWithParts: 190, devices: 150 });
    const r = validateImport(input({ summary: summary(half) }));
    expect(r.ok).toBe(false);
    expect(r.blocking).toHaveLength(4);
  });

  test("repeated SKUs block; shared barcodes only warn", () => {
    expect(validateImport(input({ summary: summary(counts(), { duplicateSkus: 1 }) })).ok).toBe(false);
    const r = validateImport(input({ summary: summary(counts(), { duplicateBarcodes: 2 }) }));
    expect(r.ok).toBe(true);
    expect(r.warnings.join(" ")).toMatch(/2 barcode/);
  });

  test("unreadable products: up to 1% is a warning, more is blocked", () => {
    expect(validateImport(input({ badProducts: 10 })).ok).toBe(true); // 10 of 1,010 = 0.99%
    expect(validateImport(input({ badProducts: 11 })).ok).toBe(false); // 1.09%
  });

  test("broken part references may rise by 50, not more", () => {
    expect(validateImport(input({ summary: summary(counts({ brokenPartReferences: 59 })) })).ok).toBe(true);
    expect(validateImport(input({ summary: summary(counts({ brokenPartReferences: 60 })) })).ok).toBe(false);
  });

  test("an empty file is blocked", () => {
    const zero = counts({ products: 0, kits: 0, kitsWithParts: 0, devices: 0 });
    expect(validateImport(input({ summary: summary(zero), liveCounts: null })).blocking).toContain("The file contains no products.");
  });
});

test("mergeLimits keeps defaults and ignores bad stored values", () => {
  expect(mergeLimits(null)).toEqual(DEFAULT_IMPORT_LIMITS);
  expect(mergeLimits({ maxDropPercent: 10, keepImports: 0, maxBadProductPercent: "x", other: 1 })).toEqual({
    ...DEFAULT_IMPORT_LIMITS,
    maxDropPercent: 10,
    keepImports: 1,
  });
});
