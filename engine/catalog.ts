// Rules engine (R3): the "effective" part data the engine works with.
//
//  1. Corrections: a staff correction REPLACES RAM's value for that field. Every
//     value remembers where it came from (RAM / correction / inherited).
//  2. Roles: from RAM's broad type (solution_type) and detailed type
//     (part_type). See ROLE_BY_PART_TYPE: any part type NOT listed gives no
//     role, so the part can't be used in an assembled kit (never guessed).
//  3. Kits inside kits are opened into loose parts; loops and missing parts are
//     reported, never guessed.
//  4. Inheritance: a kit with no location takes its parts' locations; a kit
//     with no device list takes its holder's. Both are marked "inherited".
//  5. Pole kits are detected by their parts (part type Lower/Upper Pole, or a
//     SKU starting RAM-VP-), not by the "Tele-Pole" label.

import type { CatalogInput, CorrectionInput, EngineKit, EnginePart, Location, Role, Sourced } from "./types";

/**
 * RAM detailed part types (field part_type) → roles. Deliberately narrow:
 * combined parts ("Arm with Base", "Arm with Ball"), flexible/extension/swing
 * arms, bare "Ball", docks, hardware and accessories get NO role from their
 * part type. Holders get their role from the broad type "Holders".
 */
export const ROLE_BY_PART_TYPE: Record<string, Role[]> = {
  "Base": ["base"],
  "Socket Arm": ["arm"],
  "Adapter Plate": ["plate"],
  "Ball Adapter": ["plate"],
  "Holder": ["holder"],
  "Case": ["case"],
  "Lower Pole": ["lower_pole"],
  "Upper Pole": ["upper_pole"],
  "Tele-Pole & Swing Arm": ["upper_pole"],
};

/** Broad types (field solution_type) → roles. */
export const ROLE_BY_SOLUTION_TYPE: Record<string, Role[]> = {
  "Holders": ["holder"],
  "IntelliSkin®": ["case"],
};

export const KIT_SOLUTION_TYPE = "Complete kits";

/** RAM's label for a kit or holder that takes the device in its case. No label means "not stated", never "doesn't fit". */
export const SUPPORTS_CASE_TAG = "Supports Device With Case";

export function isPolePart(sku: string, partTypes: string[]): boolean {
  return /^RAM-VP-/i.test(sku) || partTypes.some((t) => t === "Lower Pole" || t === "Upper Pole");
}

export function rolesFor(sku: string, solutionType: string | null, partTypes: string[]): Role[] {
  const roles = new Set<Role>();
  for (const r of ROLE_BY_SOLUTION_TYPE[solutionType ?? ""] ?? []) roles.add(r);
  for (const t of partTypes) for (const r of ROLE_BY_PART_TYPE[t] ?? []) roles.add(r);
  if (/^RAM-VP-/i.test(sku) && !roles.has("lower_pole") && !roles.has("upper_pole")) roles.add("pole");
  return [...roles];
}

/* ---------- corrections ---------- */

const isStringArray = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");
const BALL_SIZES = new Set(["A", "B", "C", "D", "E", "SNAP-LINK"]);
const DRILLING = new Set(["required", "not_needed", "unknown"]);
const isLocations = (v: unknown): v is Location[] =>
  Array.isArray(v) && v.every((l) => typeof l === "object" && l !== null && typeof (l as Location).area === "string" && ((l as Location).spot === null || typeof (l as Location).spot === "string"));
const isDevices = (v: unknown): boolean =>
  Array.isArray(v) && v.every((d) => typeof d === "object" && d !== null && typeof (d as { make: unknown }).make === "string" && typeof (d as { model: unknown }).model === "string");

/** Is a correction's value the right shape for its field? Invalid corrections are ignored (and reported). */
export function validCorrectionValue(field: CorrectionInput["field"], v: unknown): boolean {
  switch (field) {
    case "partTypes":
    case "holePatterns":
      return isStringArray(v);
    case "ballSize":
      return v === null || (typeof v === "string" && BALL_SIZES.has(v));
    case "drilling":
      return typeof v === "string" && DRILLING.has(v);
    case "locations":
      return isLocations(v);
    case "devices":
      return isDevices(v);
  }
}

/* ---------- catalog ---------- */

export interface Catalog {
  parts: Map<string, EnginePart>;
  kits: Map<string, EngineKit>;
  /** Corrections that couldn't be applied (unknown SKU or wrong shape), with the reason */
  ignoredCorrections: Array<{ id: string; reason: string }>;
}

const ram = <T>(value: T): Sourced<T> => ({ value, source: "ram" });

function basePart(p: CatalogInput): EnginePart {
  return {
    sku: p.sku,
    title: p.title,
    solutionType: p.solutionType,
    isKit: p.solutionType === KIT_SOLUTION_TYPE,
    isLegacy: p.isLegacy,
    roles: [],
    partTypes: ram(p.partTypes),
    ballSize: ram(p.ballSize),
    holePatterns: ram(p.holePatterns),
    drilling: ram(p.drilling),
    mountMethods: p.mountMethods,
    locations: ram(p.locations),
    devices: ram(p.devices),
    hasDeviceList: (p.deviceListSize ?? p.devices.length) > 0,
    hasVehicleList: (p.vehicleListSize ?? p.vehicles.length) > 0,
    deviceTypes: p.deviceTypes,
    vehicles: p.vehicles,
    components: p.components,
    partVariations: p.partVariations,
    armLength: p.armLength,
    ramBestTag: p.ramBestTag,
    supportsCase: p.tags.includes(SUPPORTS_CASE_TAG),
    threeMonth: p.threeMonth,
    threeYear: p.threeYear,
  };
}

function applyCorrection(part: EnginePart, c: CorrectionInput) {
  const corrected = <T>(value: T): Sourced<T> => ({ value, source: "correction", from: c.id });
  switch (c.field) {
    case "partTypes":
      part.partTypes = corrected(c.value as string[]);
      break;
    case "ballSize":
      part.ballSize = corrected(c.value as EnginePart["ballSize"]["value"]);
      break;
    case "holePatterns":
      part.holePatterns = corrected(c.value as string[]);
      break;
    case "drilling":
      part.drilling = corrected(c.value as EnginePart["drilling"]["value"]);
      break;
    case "locations":
      part.locations = corrected(c.value as Location[]);
      break;
    case "devices":
      part.hasDeviceList = (c.value as unknown[]).length > 0;
      part.devices = corrected(
        (c.value as Array<{ make: string; model: string; types?: string[]; best?: boolean }>).map((d) => ({
          make: d.make,
          model: d.model,
          types: d.types ?? [],
          best: d.best ?? false,
          listed: true,
          sources: [],
        })),
      );
      break;
  }
}

/** Open a kit into loose parts. Kits inside kits are opened too; loops and missing parts are reported. */
function expand(sku: string, parts: Map<string, EnginePart>) {
  const leaves: string[] = [];
  const subKits: string[] = [];
  const problems: string[] = [];
  const walk = (current: string, path: string[]) => {
    const part = parts.get(current)!;
    for (const child of part.components) {
      if (path.includes(child)) {
        problems.push(`Loop: ${[...path, child].join(" → ")}. ${child} was not opened again.`);
        continue;
      }
      const cp = parts.get(child);
      if (!cp) {
        problems.push(`${child} is listed as a part but isn't in RAM's data.`);
        leaves.push(child);
        continue;
      }
      if (cp.isKit && cp.components.length) {
        subKits.push(child);
        walk(child, [...path, child]);
      } else {
        leaves.push(child);
      }
    }
  };
  walk(sku, [sku]);
  return { leaves: [...new Set(leaves)], subKits: [...new Set(subKits)], problems };
}

function locationKey(l: Location) {
  return `${l.area}>${l.spot ?? ""}`;
}

export function buildCatalog(products: CatalogInput[], corrections: CorrectionInput[] = []): Catalog {
  const parts = new Map<string, EnginePart>();
  for (const p of products) parts.set(p.sku, basePart(p));

  const ignoredCorrections: Catalog["ignoredCorrections"] = [];
  for (const c of corrections) {
    const part = parts.get(c.sku);
    if (!part) {
      ignoredCorrections.push({ id: c.id, reason: `${c.sku} isn't in RAM's live data.` });
      continue;
    }
    if (!validCorrectionValue(c.field, c.value)) {
      ignoredCorrections.push({ id: c.id, reason: `The corrected ${c.field} value has the wrong shape.` });
      continue;
    }
    applyCorrection(part, c);
  }

  for (const part of parts.values()) part.roles = rolesFor(part.sku, part.solutionType, part.partTypes.value);

  const kits = new Map<string, EngineKit>();
  for (const part of parts.values()) {
    if (!part.isKit) continue;
    const { leaves, subKits, problems } = expand(part.sku, parts);
    const kit: EngineKit = {
      ...part,
      isKit: true,
      leaves,
      subKits,
      expansionProblems: problems,
      // RAM labels some holders but not the kits they're in: the holder is what grips the device.
      supportsCase: part.supportsCase || leaves.some((s) => parts.get(s)?.supportsCase && parts.get(s)!.roles.includes("holder")),
      isPoleKit: leaves.some((s) => {
        const lp = parts.get(s);
        return isPolePart(s, lp?.partTypes.value ?? []);
      }),
    };

    // Inherit locations from the parts when the kit has none.
    if (kit.locations.value.length === 0) {
      const seen = new Map<string, Location>();
      const from: string[] = [];
      for (const s of leaves) {
        const lp = parts.get(s);
        if (!lp?.locations.value.length) continue;
        from.push(s);
        for (const l of lp.locations.value) seen.set(locationKey(l), l);
      }
      if (seen.size) kit.locations = { value: [...seen.values()], source: "inherited", from };
    }

    // Inherit the device list from the holder(s) when the kit has none.
    if (!kit.hasDeviceList) {
      const holders = leaves.filter((s) => parts.get(s)?.roles.includes("holder") && parts.get(s)!.devices.value.length);
      if (holders.length) {
        const byKey = new Map<string, EnginePart["devices"]["value"][number]>();
        for (const h of holders) for (const d of parts.get(h)!.devices.value) byKey.set(`${d.make}\u0000${d.model}`, d);
        kit.devices = { value: [...byKey.values()], source: "inherited", from: holders };
      }
    }
    kits.set(kit.sku, kit);
  }

  return { parts, kits, ignoredCorrections };
}
