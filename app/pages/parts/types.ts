// Shapes from /api/parts (worker/routes/parts.ts) and plain-English display helpers.

export type FieldName = "partTypes" | "ballSize" | "holePatterns" | "locations" | "drilling" | "devices";
export interface Location {
  area: string;
  spot: string | null;
}
export interface Device {
  make: string;
  model: string;
  types: string[];
}

export interface FieldInfo {
  field: FieldName;
  ram: unknown;
  inUse: unknown;
  source: "ram" | "correction" | "inherited";
  correctionId: string | null;
}

export interface PartDetail {
  sku: string;
  title: string;
  solutionType: string | null;
  isKit: boolean;
  isLegacy: boolean;
  roles: string[];
  mountMethods: string[];
  armLength: string | null;
  soldByGpsCity: boolean;
  fields: FieldInfo[];
  parts: Array<{ sku: string; title: string | null; roles: string[]; inRamData: boolean }>;
  usedIn: Array<{ sku: string; title: string }>;
  history: Array<{ id: string; field: FieldName; value: unknown; reason: string | null; by: string; at: number; undoneBy: string | null; undoneAt: number | null; active: boolean }>;
  ignoredCorrections: Array<{ id: string; reason: string }>;
}

export interface PartListItem {
  sku: string;
  title: string;
  solutionType: string | null;
  isKit: boolean;
  isLegacy: boolean;
  corrections: number;
  soldByGpsCity: boolean;
}

export const FIELD_LABEL: Record<FieldName, string> = {
  partTypes: "Part type",
  ballSize: "Ball size",
  holePatterns: "Screw-hole patterns",
  locations: "Where it mounts",
  drilling: "Drilling",
  devices: "Devices it fits",
};

export const SOURCE_LABEL: Record<FieldInfo["source"], string> = { ram: "RAM", correction: "Staff correction", inherited: "Taken from its parts" };

const ROLE_LABEL: Record<string, string> = { holder: "Holder", case: "Case", plate: "Plate", arm: "Arm", base: "Base", lower_pole: "Lower pole", upper_pole: "Upper pole", pole: "Pole part" };
export const roleText = (roles: string[]) => (roles.length ? roles.map((r) => ROLE_LABEL[r] ?? r).join(" / ") : "No role (not used to assemble kits)");

const DRILLING: Record<string, string> = { required: "Needs drilling", not_needed: "No drilling needed", unknown: "Unknown (counts as drilling)" };

/** A field's value in plain words. */
export function show(field: FieldName, v: unknown): string {
  switch (field) {
    case "partTypes":
    case "holePatterns":
      return Array.isArray(v) && v.length ? v.join(", ") : "—";
    case "ballSize":
      return v === null || v === undefined ? "None" : v === "SNAP-LINK" ? "Snap-Link" : `${v} ball`;
    case "drilling":
      return DRILLING[String(v)] ?? String(v);
    case "locations":
      return Array.isArray(v) && v.length ? (v as Location[]).map((l) => (l.spot ? `${l.area} › ${l.spot}` : l.area)).join("; ") : "—";
    case "devices": {
      const list = Array.isArray(v) ? (v as Device[]) : [];
      if (!list.length) return "—";
      const first = list.slice(0, 5).map((d) => `${d.make} ${d.model}`).join(", ");
      return `${list.length} device${list.length === 1 ? "" : "s"}: ${first}${list.length > 5 ? ", …" : ""}`;
    }
  }
}
