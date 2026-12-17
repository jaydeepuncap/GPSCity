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
  deviceTypes: string[];
  vehicles: VehicleFit[];
  /** Direct parts listed by RAM (kits, and some holders/components) */
  components: string[];
  partVariations: CleanProduct["partVariations"];
  // Stored, NOT used for ranking until RAM confirms their meaning.
  ramBestTag: boolean;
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
