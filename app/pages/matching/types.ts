// Shapes from /api/matching (worker/routes/matching.ts).

export type View = "unmatched" | "problems" | "matched" | "all";

export interface MatchingSummary {
  gpsRamProducts: number;
  matched: number;
  unmatched: number;
  ramSkusCarried: number;
  ramSkusLinkedTwice: number;
  computedAt: number;
}

export interface SummaryResponse {
  summary: MatchingSummary | null;
  lastProductRead: { status: string; variantsSaved: number | null; startedBy: string | null; startedAt: number } | null;
}

export interface MatchRow {
  variantId: string;
  productId: string;
  handle: string;
  title: string | null;
  gpsSku: string | null;
  mpn: string | null;
  barcode: string | null;
  availability: string | null;
  status: string | null;
  ramSku: string | null;
  method: "manual" | "mpn" | "barcode" | null;
  problems: string[];
  manual: { reason: string | null; by: string; at: number } | null;
}

export interface ProductsResponse {
  view: View;
  search: string;
  page: number;
  pageSize: number;
  total: number;
  products: MatchRow[];
}

export const METHOD_LABEL: Record<string, string> = { manual: "Staff link", mpn: "MPN", barcode: "Barcode" };

export const PROBLEM_LABEL: Record<string, string> = {
  no_match: "No RAM product has this MPN or barcode",
  no_barcode: "No barcode",
  duplicate_mpn: "Another product in your store has the same MPN",
  duplicate_barcode: "Another product in your store has the same barcode",
  mpn_barcode_conflict: "MPN and barcode point to different RAM products (MPN used)",
  ram_sku_linked_twice: "This RAM product is linked to two products in your store: choose one",
  manual_sku_not_in_feed: "Linked by staff to a SKU that's no longer in RAM's data",
};

export const AVAILABILITY_LABEL: Record<string, string> = { special_order: "Special order", discontinued: "Discontinued" };
