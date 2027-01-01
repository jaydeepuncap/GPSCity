// Rules engine (R3): shared types. The engine is pure TypeScript: no Shopify,
// no database. It is fed data and returns answers, so it can be tested alone.

import type { BallSize, CleanProduct, DeviceFit, Drilling, Location, VehicleFit } from "../worker/import/normalise";

export type { BallSize, CleanProduct, DeviceFit, Drilling, Location, VehicleFit };

/** Where a value came from: RAM's feed, a staff correction, or inherited from a kit's parts. */
export type Source = "ram" | "correction" | "inherited";

export interface Sourced<T> {
  value: T;
  source: Source;
  /** correction: the correction id; inherited: the SKUs the value came from */
  from?: string | string[];
}

/**
 * What a part can do in a kit. A part can have several roles (RAM-202U-style
 * round plates are both "plate" and "base"). A part with no usable type gets
 * NO role, so it can never be used in an assembled kit.
 */
export type Role = "holder" | "case" | "plate" | "arm" | "base" | "lower_pole" | "upper_pole" | "pole";

/**
 * Input to buildCatalog: a cleaned product. The database loader may pass only
 * the device/vehicle entries that match the shopper's answers, together with
 * the full list sizes.
 */
export type CatalogInput = CleanProduct & { deviceListSize?: number; vehicleListSize?: number };

/** Fields staff can correct (Part data screen). A correction replaces RAM's value for that field. */
export type CorrectableField = "partTypes" | "ballSize" | "holePatterns" | "locations" | "drilling" | "devices";

export interface CorrectionInput {
  id: string;
  sku: string;
  field: CorrectableField;
  /** The corrected value, same shape as the field (e.g. "C" for ballSize, Location[] for locations) */
  value: unknown;
}

export interface EnginePart {
  sku: string;
  title: string;
  solutionType: string | null;
  isKit: boolean;
  isLegacy: boolean;
  roles: Role[];
  partTypes: Sourced<string[]>;
  ballSize: Sourced<BallSize | null>;
  holePatterns: Sourced<string[]>;
  drilling: Sourced<Drilling>;
  mountMethods: string[];
  locations: Sourced<Location[]>;
  devices: Sourced<DeviceFit[]>;
  /** RAM (or a correction) gives this product a device list at all. With the
   *  database loader, `devices` holds only the entries matching the shopper's
   *  device, so this keeps "no list" apart from "doesn't list this device". */
  hasDeviceList: boolean;
  hasVehicleList: boolean;
  deviceTypes: string[];
  vehicles: VehicleFit[];
  /** Direct parts listed by RAM (kits, and some holders/components) */
  components: string[];
  partVariations: CleanProduct["partVariations"];
  // Stored, NOT used for ranking until RAM confirms their meaning.
  /** "Short" | "Medium" | "Long" when RAM gives it (field ball_and_arm.socket_arm_length) */
  armLength: string | null;
  ramBestTag: boolean;
  /** RAM labels it "Supports Device With Case" (a kit: or its holder is) */
  supportsCase: boolean;
  threeMonth: number | null;
  threeYear: number | null;
}

export interface EngineKit extends EnginePart {
  isKit: true;
  /** Loose parts after opening kits inside kits (order carries no meaning) */
  leaves: string[];
  /** Kits inside this kit, opened up */
  subKits: string[];
  /** Plain-English problems found while opening the kit (missing part, loop) */
  expansionProblems: string[];
  /** Contains a pole part (detected by parts, not by the "Tele-Pole" label) */
  isPoleKit: boolean;
}

/* ---------- Answers, settings and what GPS City sells (change 4.2) ---------- */

export type Market = "US" | "CA";
export type PathName = "device" | "vehicle" | "component" | "push_to_talk" | "other";

/** The shopper's answers (or the Kit tester's). Unanswered = no filter for that question. */
export interface Answers {
  path: PathName;
  /** A specific device, e.g. { make: "Apple", model: "iPhone 11" } */
  device?: { make: string; model: string } | null;
  /** A device type when there is no model list, e.g. "Laptop" */
  deviceType?: string | null;
  /** The shopper wasn't asked for a make and model: every model the kits on offer list for this device type gets the same kits */
  anyModelOf?: string | null;
  vehicle?: { year: number; make: string; model: string } | null;
  /** Mounting location, e.g. { area: "Car & Truck", spot: "Dashboard" }; spot null = whole area */
  location?: { area: string; spot: string | null } | null;
  /** false = no drilling allowed; true = drilling OK; null/undefined = not asked */
  drillingOk?: boolean | null;
  market: Market;
}

/** What GPS City sells for one RAM SKU, from product matching (R2). */
/** Why a linked Shopify product can't be offered (P1): only ACTIVE products are sold. */
export type NotActiveStatus = "draft" | "archived" | "unlisted" | "unknown";

export interface SaleInfo {
  /**
   * Linked Shopify variants of ACTIVE products: none = not sold, more than
   * one = linked twice (staff must choose).
   */
  variantIds: string[];
  /** Linked products that aren't Active in Shopify (draft, archived, …): never offered, kept for the reason */
  notActive?: NotActiveStatus[];
  /** GPS City's availability field: special order / discontinued / normal */
  availability: "special_order" | "discontinued" | null;
  /** Shopify "available for sale" (in stock or sellable); null = unknown */
  availableForSale: boolean | null;
  /** Sold in each market? true / false / null-or-missing = unknown (not checked) */
  soldIn?: Partial<Record<Market, boolean | null>>;
  /** For ranking by price only (never shown to shoppers) */
  price?: Partial<Record<Market, number | null>>;
}

export interface EngineSettings {
  enabledPaths: PathName[];
  /** Hide "(Legacy)" products (default: true) */
  hideLegacy: boolean;
  /** Special-order products: show with a label (default) or hide */
  specialOrder: "show" | "hide";
  /** Mount methods that count as drilling; "unknown" (no method) always counts as drilling */
  drillMethods: string[];
  /** Kits we assemble from loose parts (path c): off, Kit tester only (default), or live */
  assembledKits: "off" | "tester_only" | "live";
  /** Treat two options whose parts differ only in the arm as near-duplicates (default: true) */
  nearDuplicateByArm: boolean;
}

export const DEFAULT_SETTINGS: EngineSettings = {
  enabledPaths: ["device", "vehicle"],
  hideLegacy: true,
  specialOrder: "show",
  drillMethods: ["Drill-Down"],
  assembledKits: "tester_only",
  nearDuplicateByArm: true,
};

export type CandidateSource = "sold_as_kit" | "sold_as_parts" | "assembled";

/** One line to put in the cart. */
export interface CartLine {
  sku: string;
  variantId: string;
}

/** A plain-English reason, with the rule and the data behind it. */
export interface Reason {
  rule: string;
  text: string;
  data?: Array<{ sku: string; field: string; value: unknown; source: Source }>;
}

export interface Candidate {
  sku: string;
  title: string;
  source: CandidateSource;
  /** Loose parts with their roles (order carries no meaning, except for pole kits later) */
  parts: Array<{ sku: string; title: string | null; roles: Role[] }>;
  /** What goes in the cart: the kit itself, or one line per part */
  lines: CartLine[];
  /** Cart lines that are a smaller RAM kit inside this one, with the loose parts each stands for */
  assemblies?: Array<{ sku: string; title: string | null; parts: Candidate["parts"] }>;
  /** e.g. "Special order" */
  labels: string[];
  /** Why it fits */
  reasons: Reason[];
  /** Facts used by ranking (change 4.4) */
  facts: {
    inStock: boolean | null;
    ramBestFit: boolean;
    price: number | null;
    isPoleKit: boolean;
    /** Arm length of the option ("Medium" = standard), when known */
    armLength: string | null;
  };
}

export interface Rejection {
  sku: string;
  title: string;
  source: CandidateSource | null;
  /** Every reason it failed, in plain English */
  reasons: Reason[];
}

/* ---------- Ranking, pins/hides and the final answer (change 4.4) ---------- */

/** Ranking steps staff can reorder. SKU is ALWAYS the final tie-break, so results never shuffle. */
export type RankCriterion = "pinned" | "source" | "in_stock" | "ram_best_fit" | "lower_price";

/** PROPOSED default (Nil's brief), not yet approved by GPS City. */
export const DEFAULT_RANKING: RankCriterion[] = ["pinned", "source", "in_stock", "ram_best_fit", "lower_price"];

export const RANK_LABELS: Record<RankCriterion, string> = {
  pinned: "Pinned by staff first",
  source: "RAM kit sold as a kit, then sold as parts, then assembled",
  in_stock: "In stock first",
  ram_best_fit: "RAM's best-fit devices first",
  lower_price: "Lower price first",
};

/** Staff pin or hide a kit, everywhere or for one device only. */
export interface PinHide {
  id: string;
  kitSku: string;
  action: "pin" | "hide";
  /** null = everywhere */
  device: { make: string; model: string } | null;
  /** For pins: 1 = top. Lower numbers come first. */
  position?: number;
}

export type OptionLabel = "Best Option" | "Option 2" | "Option 3";

export interface RankedOption extends Candidate {
  label: OptionLabel;
  rank: number;
}

export interface NearDuplicate {
  sku: string;
  title: string;
  duplicateOf: string;
  why: string;
}
