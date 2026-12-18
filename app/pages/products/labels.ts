// Plain-English wording for the Products screen, in one place.

import type { Availability, Filter, LinkedProduct, ProductRow } from "./types";

type Tone = "success" | "caution" | "critical" | "neutral" | "info" | "warning";

/** Filter buttons, in the order shown (approved design). */
export const FILTER_BUTTONS: Array<{ id: Filter; label: string }> = [
  { id: "all", label: "All" },
  { id: "kits", label: "Complete kits" },
  { id: "parts", label: "Parts" },
  { id: "sold", label: "Sold by GPS City" },
  { id: "not_sold", label: "Not sold" },
  { id: "gps_only", label: "GPS City, no RAM match" },
  { id: "problems", label: "Link problems" },
  { id: "corrected", label: "Corrected by staff" },
  { id: "hidden", label: "Hidden" },
];

export const AVAILABILITY: Record<Availability, { label: string; tone: Tone }> = {
  sold: { label: "Sold", tone: "success" },
  special_order: { label: "Special order", tone: "caution" },
  discontinued: { label: "Discontinued", tone: "critical" },
  not_sold: { label: "Not sold", tone: "neutral" },
  no_ram_match: { label: "No RAM match", tone: "info" },
};

/** What to say when a filter has nothing in it and nothing was searched. */
export const EMPTY_FILTER: Record<Filter, string> = {
  all: "There are no products yet.",
  kits: "There are no complete kits.",
  parts: "There are no parts.",
  sold: "No RAM products are linked to a GPS City product yet.",
  not_sold: "Every RAM product is linked to a GPS City product.",
  gps_only: "Every GPS City RAM product has a RAM match.",
  problems: "No link problems: no duplicate MPNs or barcodes, and no RAM product is linked twice.",
  corrected: "No products have been corrected by staff yet.",
  hidden: "No products are hidden from the Builder.",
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
  duplicate_mpn: "Another GPS City product has the same MPN",
  duplicate_barcode: "Another GPS City product has the same barcode",
  mpn_barcode_conflict: "MPN and barcode point to different RAM products (MPN used)",
  ram_sku_linked_twice: "More than one GPS City product links here",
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
