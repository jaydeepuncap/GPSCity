// Plain-English wording for the Products screen, in one place.

import type { Availability, Filter, FilterGroup, GroupChoices, LinkedProduct, ProductRow } from "./types";

type Tone = "success" | "caution" | "critical" | "neutral" | "info" | "warning";

/**
 * The "Add filter" groups (R.1/R.2, approved design): choices in one group are
 * "any of these", different groups must all match. Same keys as the server
 * (worker/products/list.ts FILTER_GROUPS).
 */
export const FILTER_GROUP_LABELS: { [G in FilterGroup]: { label: string; choices: Record<GroupChoices[G][number], string> } } = {
  type: { label: "Type", choices: { kits: "Complete kits", parts: "Parts", gps_only: "Your store only" } },
  gps: { label: "In your store", choices: { sold: "Sold", special_order: "Special order", discontinued: "Discontinued", not_sold: "Not sold" } },
  attention: { label: "Attention", choices: { problems: "Link problems", corrected: "Corrected", hidden: "Hidden" } },
};
export const GROUP_ORDER: FilterGroup[] = ["type", "gps", "attention"];
export const NO_GROUPS: GroupChoices = { type: [], gps: [], attention: [] };

/** Old links (?filter=…, e.g. from the old Product matching screen) as the new groups. */
export const LEGACY_FILTER: Record<Filter, Partial<GroupChoices>> = {
  all: {},
  kits: { type: ["kits"] },
  parts: { type: ["parts"] },
  sold: { gps: ["sold", "special_order", "discontinued"] },
  not_sold: { gps: ["not_sold"] },
  gps_only: { type: ["gps_only"] },
  problems: { attention: ["problems"] },
  corrected: { attention: ["corrected"] },
  hidden: { attention: ["hidden"] },
};

export const AVAILABILITY: Record<Availability, { label: string; tone: Tone }> = {
  sold: { label: "Sold", tone: "success" },
  special_order: { label: "Special order", tone: "caution" },
  discontinued: { label: "Discontinued", tone: "critical" },
  not_sold: { label: "Not sold", tone: "neutral" },
  not_active: { label: "Not Active in Shopify", tone: "caution" },
  no_ram_match: { label: "No RAM match", tone: "info" },
};

/** "C ball", "Snap-Link", or "—". */
export function ballText(ball: string | null): string {
  if (!ball) return "—";
  if (/^snap-?link$/i.test(ball)) return "Snap-Link";
  return /^[A-Z]$/.test(ball) ? `${ball} ball` : ball;
}

export const HOW_LINKED: Record<string, string> = {
  mpn: "by MPN",
  barcode: "by barcode",
  manual: "chosen by staff",
};

/** Link problems that need a decision (the "Link problems" filter, worker/products/list.ts LINK_PROBLEMS). */
const LINK_WARNINGS: Record<string, string> = {
  duplicate_mpn: "Another product in your store has the same MPN",
  duplicate_barcode: "Another product in your store has the same barcode",
  mpn_barcode_conflict: "MPN and barcode point to different RAM products (MPN used)",
  ram_sku_linked_twice: "More than one product in your store links here",
  manual_sku_not_in_feed: "Linked by staff to a SKU that's no longer in RAM's data",
};
export function linkWarnings(linked: LinkedProduct[]): string[] {
  return [...new Set(linked.flatMap((l) => l.problems.map((p) => LINK_WARNINGS[p]).filter((w): w is string => !!w)))];
}

export function hiddenText(h: ProductRow["hidden"]): string | null {
  if (!h) return null;
  if (h.everywhere) return "Hidden from Builder";
  return `Hidden for ${h.devices.toLocaleString("en-US")} device${h.devices === 1 ? "" : "s"}`;
}

export function locationText(l: { area: string; spot: string | null }): string {
  return l.spot ? `${l.area}: ${l.spot}` : l.area;
}

/** Long titles are shortened on the list; the full title is in the details panel. */
export function shorten(text: string | null, max = 110): string {
  if (!text) return "—";
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
