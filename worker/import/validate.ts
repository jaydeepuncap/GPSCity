// Decides whether a finished import may go live (R1 import).
//
// Pure function: no database, no Shopify. Blocking problems keep yesterday's
// data live; warnings are shown to staff but don't block. All limits are
// settings ("import_limits"); the defaults below are PROPOSED and not yet agreed
// with GPS City.

import type { ImportCounts, WriteSummary } from "./write";

export interface ImportLimits {
  /** Max % drop vs the live import for products, kits, kits with parts and devices. */
  maxDropPercent: number;
  /** Max % of products that may fail cleaning (e.g. no SKU or barcode). */
  maxBadProductPercent: number;
  /** Max increase in part references pointing at a SKU missing from the file. */
  maxBrokenRefIncrease: number;
  /** Imports kept for roll back (per feed). */
  keepImports: number;
}

export const DEFAULT_IMPORT_LIMITS: ImportLimits = {
  maxDropPercent: 5,
  maxBadProductPercent: 1,
  maxBrokenRefIncrease: 50,
  keepImports: 14,
};

export const IMPORT_LIMITS_KEY = "import_limits";

export interface ValidationInput {
  /** From readFeed: was the file complete, and if not, why */
  fileComplete: boolean;
  fileProblems: string[];
  /** Products that failed cleaning (normaliseProduct returned an error) */
  badProducts: number;
  summary: WriteSummary;
  /** Counts of the import that is live now, or null if none */
  liveCounts: ImportCounts | null;
  limits: ImportLimits;
}

export interface ValidationResult {
  ok: boolean;
  blocking: string[];
  warnings: string[];
}

const fmt = (n: number) => n.toLocaleString("en-US");

const DROP_CHECKS: Array<[keyof ImportCounts, string]> = [
  ["products", "Products"],
  ["kits", "Complete kits"],
  ["kitsWithParts", "Kits with parts"],
  ["devices", "Devices"],
];

export function validateImport(input: ValidationInput): ValidationResult {
  const { summary, liveCounts, limits } = input;
  const blocking: string[] = [];
  const warnings: string[] = [];

  if (!input.fileComplete) {
    blocking.push(...(input.fileProblems.length ? input.fileProblems : ["The file is incomplete."]));
  }

  if (summary.productsTotal === 0) blocking.push("The file contains no products.");

  if (summary.duplicateSkus > 0) {
    blocking.push(`${fmt(summary.duplicateSkus)} SKU(s) appear more than once, so it's unclear which version is right.`);
  }
  if (summary.duplicateBarcodes > 0) {
    warnings.push(`${fmt(summary.duplicateBarcodes)} barcode(s) are shared by two products. Matching by barcode may be affected.`);
  }

  const totalSeen = summary.productsTotal + input.badProducts;
  if (input.badProducts > 0 && totalSeen > 0) {
    const pct = (input.badProducts / totalSeen) * 100;
    const msg = `${fmt(input.badProducts)} product(s) (${pct.toFixed(1)}%) could not be read (for example a missing SKU or barcode).`;
    if (pct > limits.maxBadProductPercent) blocking.push(`${msg} More than the ${limits.maxBadProductPercent}% allowed.`);
    else warnings.push(`${msg} They were skipped.`);
  }

  if (liveCounts) {
    for (const [key, label] of DROP_CHECKS) {
      const was = liveCounts[key];
      const now = summary.counts[key];
      if (was > 0 && now < was) {
        const drop = ((was - now) / was) * 100;
        if (drop > limits.maxDropPercent) {
          blocking.push(
            `${label} dropped from ${fmt(was)} to ${fmt(now)} (−${drop.toFixed(1)}%), more than the ${limits.maxDropPercent}% allowed.`,
          );
        }
      }
    }
    const brokenWas = liveCounts.brokenPartReferences ?? 0;
    const brokenNow = summary.counts.brokenPartReferences;
    if (brokenNow > brokenWas + limits.maxBrokenRefIncrease) {
      blocking.push(
        `Kit parts missing from the file rose from ${fmt(brokenWas)} to ${fmt(brokenNow)}, more than the ${limits.maxBrokenRefIncrease} extra allowed.`,
      );
    }
  }

  if (summary.counts.brokenPartReferences > 0) {
    warnings.push(`${fmt(summary.counts.brokenPartReferences)} kit part reference(s) point to a SKU that isn't in the file.`);
  }
  if (summary.warningsCount > 0) {
    warnings.push(`${fmt(summary.warningsCount)} small data oddities were found while cleaning (see the import details).`);
  }

  return { ok: blocking.length === 0, blocking, warnings };
}

/** Merge stored limits (any subset) over the defaults; ignore invalid values. */
export function mergeLimits(stored: unknown): ImportLimits {
  const out = { ...DEFAULT_IMPORT_LIMITS };
  if (typeof stored === "object" && stored !== null) {
    for (const k of Object.keys(DEFAULT_IMPORT_LIMITS) as Array<keyof ImportLimits>) {
      const v = (stored as Record<string, unknown>)[k];
      if (typeof v === "number" && Number.isFinite(v) && v >= 0) out[k] = k === "keepImports" ? Math.max(1, Math.floor(v)) : v;
    }
  }
  return out;
}
