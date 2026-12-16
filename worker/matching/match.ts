// Product matching rules (R2): link each GPS City RAM product to RAM's SKU.
//
// Order (proven on the data, see REPORT.md Q3):
//   1. A staff MANUAL link always wins (or a manual "no RAM match").
//   2. GPS City's MPN field (mm-google-shopping.mpn) = RAM SKU.
//   3. GPS City's barcode = RAM barcode (catches small MPN typos, e.g. a missing "U").
// NEVER GPS City's own SKU: it drops RAM's dashes and trailing "U"
// (RAMB101G1 vs RAM-B-101-G1U), and different RAM SKUs collapse together.
//
// Problems are flagged, never resolved silently: two GPS City products on one
// RAM SKU, duplicate MPNs/barcodes, missing barcodes, MPN and barcode pointing
// at different RAM products.
//
// Pure function: no Shopify, no database.

export interface RamKey {
  sku: string;
  barcode: string;
}

export interface GpsVariant {
  productId: string; // Shopify product GID (or the handle, when read from a CSV)
  variantId: string; // Shopify variant GID (or the handle, when read from a CSV)
  handle: string;
  title: string | null;
  vendor: string | null;
  sku: string | null; // GPS City's own SKU: shown to staff, never used to match
  barcode: string | null;
  mpn: string | null;
  availability: string | null; // custom.availability_type (placeholder field): special_order, discontinued, or empty
  status: string | null; // ACTIVE / DRAFT / ARCHIVED when read from Shopify
}

export interface ManualLink {
  variantId: string;
  /** RAM SKU chosen by staff, or null = staff confirmed "no RAM match" */
  ramSku: string | null;
}

export type MatchMethod = "manual" | "mpn" | "barcode";

export type MatchProblem =
  | "no_match" // neither MPN nor barcode found in RAM's feed
  | "no_barcode" // GPS City product has no barcode
  | "duplicate_mpn" // another GPS City product has the same MPN
  | "duplicate_barcode" // another GPS City product has the same barcode
  | "mpn_barcode_conflict" // MPN and barcode point at different RAM products (MPN used)
  | "ram_sku_linked_twice" // this RAM SKU is linked to more than one GPS City product
  | "manual_sku_not_in_feed"; // a manual link points at a SKU that's not in RAM's feed

export interface GpsMatch {
  variant: GpsVariant;
  ramSku: string | null;
  method: MatchMethod | null;
  problems: MatchProblem[];
}

export interface MatchStats {
  gpsRamProducts: number; // GPS City products with a RAM vendor
  matched: number;
  byMethod: Record<MatchMethod, number>;
  unmatched: number;
  unmatchedByAvailability: Record<string, number>; // "discontinued" | "special_order" | "regular"
  ramSkusCarried: number; // distinct RAM SKUs linked to at least one GPS City product
  ramSkusLinkedTwice: number;
  ramSkusNotCarried: number; // RAM feed products GPS City doesn't sell
}

export interface MatchResult {
  matches: GpsMatch[];
  /** RAM SKU -> the GPS City products linked to it (more than one = problem) */
  byRamSku: Map<string, GpsMatch[]>;
  stats: MatchStats;
}

export interface MatchOptions {
  /** Vendors that count as RAM products. Default: ["RAM Mount"]. */
  ramVendors?: string[];
  manualLinks?: ManualLink[];
}

const clean = (v: string | null | undefined): string | null => {
  const t = (v ?? "").trim();
  return t === "" ? null : t;
};

function countBy<T>(items: T[], key: (t: T) => string | null): Map<string, number> {
  const m = new Map<string, number>();
  for (const it of items) {
    const k = key(it);
    if (k !== null) m.set(k, (m.get(k) ?? 0) + 1);
  }
  return m;
}

export function matchProducts(ram: RamKey[], gps: GpsVariant[], opts: MatchOptions = {}): MatchResult {
  const vendors = new Set((opts.ramVendors ?? ["RAM Mount"]).map((v) => v.toLowerCase()));
  const ramBySku = new Map<string, RamKey>();
  const ramByBarcode = new Map<string, RamKey>();
  for (const r of ram) {
    const sku = clean(r.sku);
    if (!sku) continue;
    ramBySku.set(sku, r);
    const bc = clean(r.barcode);
    if (bc && !ramByBarcode.has(bc)) ramByBarcode.set(bc, r);
  }
  const manual = new Map((opts.manualLinks ?? []).map((l) => [l.variantId, l.ramSku]));

  const ramGps = gps.filter((g) => vendors.has((g.vendor ?? "").trim().toLowerCase()));
  const mpnCount = countBy(ramGps, (g) => clean(g.mpn));
  const barcodeCount = countBy(ramGps, (g) => clean(g.barcode));

  const matches: GpsMatch[] = ramGps.map((variant) => {
    const problems: MatchProblem[] = [];
    const mpn = clean(variant.mpn);
    const bc = clean(variant.barcode);
    if (!bc) problems.push("no_barcode");
    if (mpn && (mpnCount.get(mpn) ?? 0) > 1) problems.push("duplicate_mpn");
    if (bc && (barcodeCount.get(bc) ?? 0) > 1) problems.push("duplicate_barcode");

    if (manual.has(variant.variantId)) {
      const sku = manual.get(variant.variantId) ?? null;
      if (sku !== null && !ramBySku.has(sku)) problems.push("manual_sku_not_in_feed");
      return { variant, ramSku: sku, method: "manual", problems };
    }

    const byMpn = mpn ? ramBySku.get(mpn) : undefined;
    const byBarcode = bc ? ramByBarcode.get(bc) : undefined;
    if (byMpn) {
      if (byBarcode && byBarcode.sku !== byMpn.sku) problems.push("mpn_barcode_conflict");
      return { variant, ramSku: byMpn.sku, method: "mpn", problems };
    }
    if (byBarcode) return { variant, ramSku: byBarcode.sku, method: "barcode", problems };

    problems.push("no_match");
    return { variant, ramSku: null, method: null, problems };
  });

  // One RAM SKU on several GPS City products: flag every one of them.
  const byRamSku = new Map<string, GpsMatch[]>();
  for (const m of matches) {
    if (!m.ramSku) continue;
    const list = byRamSku.get(m.ramSku) ?? [];
    list.push(m);
    byRamSku.set(m.ramSku, list);
  }
  let linkedTwice = 0;
  for (const list of byRamSku.values()) {
    if (list.length > 1) {
      linkedTwice++;
      for (const m of list) m.problems.push("ram_sku_linked_twice");
    }
  }

  const byMethod: Record<MatchMethod, number> = { manual: 0, mpn: 0, barcode: 0 };
  const unmatchedByAvailability: Record<string, number> = {};
  let matched = 0;
  for (const m of matches) {
    if (m.ramSku) {
      matched++;
      byMethod[m.method!]++;
    } else {
      const a = clean(m.variant.availability) ?? "regular";
      unmatchedByAvailability[a] = (unmatchedByAvailability[a] ?? 0) + 1;
    }
  }
  const carried = new Set([...byRamSku.keys()].filter((s) => ramBySku.has(s)));

  return {
    matches,
    byRamSku,
    stats: {
      gpsRamProducts: ramGps.length,
      matched,
      byMethod,
      unmatched: ramGps.length - matched,
      unmatchedByAvailability,
      ramSkusCarried: carried.size,
      ramSkusLinkedTwice: linkedTwice,
      ramSkusNotCarried: ramBySku.size - carried.size,
    },
  };
}
