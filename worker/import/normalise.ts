// Turns ONE product from RAM's feed into a clean, consistent record (R1 import,
// R3 rules engine). All known data traps are handled here, in one place:
//
//  - Device fields use different orders: device_make_model is Type>Make>Model,
//    but make_device_model and device_make_model_best are Make>Type>Model.
//  - Vehicle fields too: make_model_year(_best) is Make>Model>Year, but
//    make_model_motorcycle and year_make_model are Year>Make>Model.
//  - The field called "vehicle" is a mounting LOCATION ("Car & Truck>Dashboard").
//  - Lists are joined with "|"; JSON metafields are already objects, not text.
//  - "components" maps part SKU -> RAM's OWN Shopify product id. Those ids belong
//    to RAM's store, not GPS City's, so only the SKUs are kept.
//  - A missing mount method means drilling is UNKNOWN, never "not needed".
//
// Pure function: no Shopify, no database. Values that we store but must not use
// for ranking until RAM explains them: the "best" tag, three_month, three_year.

/* ---------- Raw feed shape (only what we read) ---------- */

export interface RawMetafield {
  namespace: string;
  key: string;
  type?: string;
  value: unknown;
}

export interface RawRamProduct {
  handle?: string;
  title?: string;
  product_type?: string;
  tags?: unknown;
  variants?: Array<{
    sku?: unknown;
    barcode?: unknown;
    price?: unknown;
    metafields?: RawMetafield[];
  }>;
  /** RAM's pictures of the product (RAM's own image links). Not part of the clean record: see ramImageUrl. */
  images?: unknown;
}

/* ---------- Clean record ---------- */

export type BallSize = "A" | "B" | "C" | "D" | "E" | "SNAP-LINK";
export type Drilling = "required" | "not_needed" | "unknown";

export interface Location {
  /** e.g. "Car & Truck" */
  area: string;
  /** e.g. "Dashboard"; null when RAM gives only an area */
  spot: string | null;
}

export type DeviceSource = "device_make_model" | "make_device_model" | "compatible_devices" | "device_make_model_best";

export interface DeviceFit {
  make: string;
  model: string;
  /** Device types seen for this device, e.g. ["Handheld PC", "Scanner"]; empty if only from compatible_devices */
  types: string[];
  /** In RAM's own "best fit" list */
  best: boolean;
  /** In RAM's main device lists (not only in the best-fit list) */
  listed: boolean;
  sources: DeviceSource[];
}

export type VehicleKind = "car_truck" | "motorcycle";

export interface VehicleFit {
  make: string;
  model: string;
  /** null when RAM gives no year (e.g. a compatible_vehicles entry without a range) */
  yearFrom: number | null;
  yearTo: number | null;
  kind: VehicleKind;
  best: boolean;
}

export interface PartVariation {
  kind: string; // e.g. "arm_length", "ball_size"
  sku: string;
  label: string | null; // e.g. "Medium Arm"
}

export interface CleanProduct {
  sku: string;
  barcode: string;
  handle: string;
  title: string;
  isLegacy: boolean;
  productType: string | null;

  solutionType: string | null; // "Complete kits" | "Holders" | "Components" | ...
  partTypes: string[]; // e.g. ["Ball", "Adapter Plate", "Base"]: a part can play several roles

  ballSize: BallSize | null;
  ballSizeSource: "ball_and_arm" | "ball_and_socket_size" | null;
  armLength: string | null; // "Short" | "Medium" | "Long"
  holePatterns: string[];

  mountMethods: string[]; // from mount_function
  drilling: Drilling;
  locations: Location[]; // from the field RAM calls "vehicle"

  deviceTypes: string[]; // from the "device" field, e.g. ["Laptop"]
  devices: DeviceFit[];
  vehicles: VehicleFit[];

  components: string[]; // part SKUs inside this product (kits, and some holders/components)
  /** Entries in RAM's own "components" list before cleaning (acceptance count: part references) */
  rawComponentCount: number;
  partVariations: PartVariation[];
  tags: string[];

  // Stored, NOT used for ranking until RAM confirms their meaning.
  ramBestTag: boolean;
  threeMonth: number | null;
  threeYear: number | null;
  ramPrice: number | null; // RAM's price: never shown to shoppers

  /** Oddities found while cleaning (import report shows them); never fatal */
  warnings: string[];
}

export type NormaliseResult = { ok: true; product: CleanProduct } | { ok: false; error: string };

/**
 * RAM's first picture of a product (lowest "position"; ties keep RAM's order),
 * or null. Only plain https links up to 2000 characters are kept; anything else
 * is ignored. Kept OUT of the clean record on purpose: the clean record is the
 * product's fingerprint, so a picture change must not count as a RAM change
 * (no new version, no History line). It's saved beside the product in
 * import_products.image_url instead.
 */
export function ramImageUrl(raw: RawRamProduct): string | null {
  if (!Array.isArray(raw?.images)) return null;
  const pictures = raw.images
    .map((img, i) => {
      const src = img && typeof img === "object" ? (img as { src?: unknown }).src : null;
      const pos = img && typeof img === "object" ? Number((img as { position?: unknown }).position) : NaN;
      return { src: httpsLink(src), pos: Number.isFinite(pos) ? pos : Infinity, i };
    })
    .filter((x) => x.src !== null)
    .sort((a, b) => a.pos - b.pos || a.i - b.i);
  return pictures[0]?.src ?? null;
}

function httpsLink(v: unknown): string | null {
  if (typeof v !== "string" || v.length > 2000) return null;
  try {
    return new URL(v).protocol === "https:" ? v : null;
  } catch {
    return null;
  }
}

/* ---------- Helpers ---------- */

const str = (v: unknown): string | null => {
  if (typeof v === "string") {
    const t = v.trim();
    return t === "" ? null : t;
  }
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return null;
};

/** Split a "|"-joined text value into trimmed, non-empty, de-duplicated items (order kept). */
export function splitList(v: unknown): string[] {
  const s = str(v);
  if (!s) return [];
  return [...new Set(s.split("|").map((x) => x.trim()).filter(Boolean))];
}

const num = (v: unknown): number | null => {
  const s = str(v);
  if (s === null) return null;
  const n = Number(s.replace(/,/g, ""));
  return Number.isFinite(n) ? n : null;
};

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** "B Size 1\" (Holds 2 lbs)" -> "B"; "Snap-Link 3/4\" ..." -> "SNAP-LINK"; "C" -> "C". */
export function parseBallSize(v: unknown): BallSize | null {
  const s = str(v);
  if (!s) return null;
  if (/^snap-?link/i.test(s)) return "SNAP-LINK";
  const m = /^([A-E])(?:\b|\s|$)/i.exec(s);
  return m ? (m[1].toUpperCase() as BallSize) : null;
}

/** Split "a>b>c" into exactly 3 trimmed, non-empty parts, else null. */
function triple(entry: string): [string, string, string] | null {
  const p = entry.split(">").map((x) => x.trim());
  if (p.length !== 3 || p.some((x) => x === "")) return null;
  return [p[0], p[1], p[2]];
}

const YEAR_MIN = 1900;
const YEAR_MAX = 2100;
const year = (s: string): number | null => {
  if (!/^\d{4}$/.test(s)) return null;
  const n = Number(s);
  return n >= YEAR_MIN && n <= YEAR_MAX ? n : null;
};

/** Merge single years per vehicle into continuous ranges: 2015,2016,2017,2019 -> 2015–2017, 2019–2019. */
function yearsToRanges(years: number[]): Array<[number, number]> {
  const sorted = [...new Set(years)].sort((a, b) => a - b);
  const out: Array<[number, number]> = [];
  for (const y of sorted) {
    const last = out[out.length - 1];
    if (last && y === last[1] + 1) last[1] = y;
    else out.push([y, y]);
  }
  return out;
}

/* ---------- Main ---------- */

export function normaliseProduct(raw: RawRamProduct): NormaliseResult {
  const variant = raw?.variants?.[0];
  if (!variant) return { ok: false, error: "no variant" };

  const sku = str(variant.sku);
  if (!sku) return { ok: false, error: "missing SKU" };
  const barcode = str(variant.barcode);
  if (!barcode) return { ok: false, error: `missing barcode (${sku})` };

  const warnings: string[] = [];
  if ((raw.variants?.length ?? 0) > 1) warnings.push("more than one variant: only the first is used");

  // Metafields by key. Both namespaces (ss_context, variant_attrs) use distinct keys.
  const mf = new Map<string, unknown>();
  for (const m of variant.metafields ?? []) {
    if (m && typeof m.key === "string" && !mf.has(m.key)) mf.set(m.key, m.value);
  }

  const title = str(raw.title) ?? sku;
  const tags = Array.isArray(raw.tags) ? [...new Set(raw.tags.map(str).filter((t): t is string => t !== null))] : [];

  /* Ball size: ball_and_arm.ball_size (JSON) first, then ball_and_socket_size (text). */
  const ballAndArm = mf.get("ball_and_arm");
  const fromArm = isObject(ballAndArm) ? parseBallSize(ballAndArm.ball_size) : null;
  const fromSocket = parseBallSize(mf.get("ball_and_socket_size"));
  let ballSize: BallSize | null = null;
  let ballSizeSource: CleanProduct["ballSizeSource"] = null;
  if (fromArm) {
    ballSize = fromArm;
    ballSizeSource = "ball_and_arm";
  } else if (fromSocket) {
    ballSize = fromSocket;
    ballSizeSource = "ball_and_socket_size";
  }
  if (fromArm && fromSocket && fromArm !== fromSocket) {
    warnings.push(`ball size disagrees: ball_and_arm=${fromArm}, ball_and_socket_size=${fromSocket}`);
  }
  const armLength = isObject(ballAndArm) ? str(ballAndArm.socket_arm_length) : null;

  /* Mounting method and drilling. */
  const mountMethods = splitList(mf.get("mount_function"));
  const drilling: Drilling =
    mountMethods.length === 0 ? "unknown" : mountMethods.some((m) => /^drill-?down$/i.test(m)) ? "required" : "not_needed";

  /* Locations: the field RAM calls "vehicle" is a mounting location. */
  const locations: Location[] = [];
  const seenLoc = new Set<string>();
  for (const entry of splitList(mf.get("vehicle"))) {
    const [area, ...rest] = entry.split(">").map((x) => x.trim());
    if (!area) continue;
    const spot = rest.join(">") || null;
    const key = `${area}>${spot ?? ""}`;
    if (seenLoc.has(key)) continue;
    seenLoc.add(key);
    locations.push({ area, spot });
  }

  /* Devices: merge 4 sources, each read in ITS OWN order. */
  const devMap = new Map<string, DeviceFit>();
  const addDevice = (make: string, model: string, type: string | null, source: DeviceSource) => {
    const key = `${make}\u0000${model}`;
    let d = devMap.get(key);
    if (!d) {
      d = { make, model, types: [], best: false, listed: false, sources: [] };
      devMap.set(key, d);
    }
    if (type && !d.types.includes(type)) d.types.push(type);
    if (!d.sources.includes(source)) d.sources.push(source);
    if (source === "device_make_model_best") d.best = true;
    else d.listed = true;
  };
  let badDeviceEntries = 0;
  for (const e of splitList(mf.get("device_make_model"))) {
    const t = triple(e); // Type>Make>Model
    if (t) addDevice(t[1], t[2], t[0], "device_make_model");
    else badDeviceEntries++;
  }
  for (const e of splitList(mf.get("make_device_model"))) {
    const t = triple(e); // Make>Type>Model
    if (t) addDevice(t[0], t[2], t[1], "make_device_model");
    else badDeviceEntries++;
  }
  for (const e of splitList(mf.get("device_make_model_best"))) {
    const t = triple(e); // Make>Type>Model (same order as make_device_model)
    if (t) addDevice(t[0], t[2], t[1], "device_make_model_best");
    else badDeviceEntries++;
  }
  const compatible = mf.get("compatible");
  if (isObject(compatible) && isObject(compatible.compatible_devices)) {
    for (const [make, models] of Object.entries(compatible.compatible_devices)) {
      const mk = str(make);
      if (!mk || !Array.isArray(models)) continue;
      for (const m of models) {
        const model = str(m);
        if (model) addDevice(mk, model, null, "compatible_devices");
      }
    }
  }
  if (badDeviceEntries) warnings.push(`${badDeviceEntries} device entr${badDeviceEntries === 1 ? "y" : "ies"} not in a>b>c form`);

  /* Vehicles: collect single years per (make, model, kind, best), then make ranges. */
  type VKey = string;
  const yearSets = new Map<VKey, { make: string; model: string; kind: VehicleKind; best: boolean; years: number[] }>();
  let badVehicleEntries = 0;
  const addYear = (make: string, model: string, y: string, kind: VehicleKind, best: boolean) => {
    const n = year(y);
    if (n === null) {
      badVehicleEntries++;
      return;
    }
    const key = [make, model, kind, best ? 1 : 0].join("\u0000");
    let v = yearSets.get(key);
    if (!v) {
      v = { make, model, kind, best, years: [] };
      yearSets.set(key, v);
    }
    v.years.push(n);
  };
  for (const e of splitList(mf.get("make_model_year"))) {
    const t = triple(e); // Make>Model>Year
    if (t) addYear(t[0], t[1], t[2], "car_truck", false);
    else badVehicleEntries++;
  }
  for (const e of splitList(mf.get("year_make_model"))) {
    const t = triple(e); // Year>Make>Model (same vehicles as make_model_year, other order)
    if (t) addYear(t[1], t[2], t[0], "car_truck", false);
    else badVehicleEntries++;
  }
  for (const e of splitList(mf.get("make_model_motorcycle"))) {
    const t = triple(e); // Year>Make>Model
    if (t) addYear(t[1], t[2], t[0], "motorcycle", false);
    else badVehicleEntries++;
  }
  for (const e of splitList(mf.get("make_model_year_best"))) {
    const t = triple(e); // Make>Model>Year
    if (t) addYear(t[0], t[1], t[2], "car_truck", true);
    else badVehicleEntries++;
  }
  const vehicles: VehicleFit[] = [];
  for (const v of yearSets.values()) {
    for (const [from, to] of yearsToRanges(v.years)) {
      vehicles.push({ make: v.make, model: v.model, yearFrom: from, yearTo: to, kind: v.kind, best: v.best });
    }
  }
  // compatible_vehicles: { "Kenworth": ["T680 (2000-2024)", ...] }: years inside the model text.
  if (isObject(compatible) && isObject(compatible.compatible_vehicles)) {
    for (const [make, models] of Object.entries(compatible.compatible_vehicles)) {
      const mk = str(make);
      if (!mk || !Array.isArray(models)) continue;
      for (const m of models) {
        const s = str(m);
        if (!s) continue;
        const r = /^(.*?)\s*\((\d{4})\s*-\s*(\d{4})\)\s*$/.exec(s);
        const from = r ? year(r[2]) : null;
        const to = r ? year(r[3]) : null;
        if (r && from !== null && to !== null && from <= to) {
          vehicles.push({ make: mk, model: r[1].trim(), yearFrom: from, yearTo: to, kind: "car_truck", best: false });
        } else {
          vehicles.push({ make: mk, model: s, yearFrom: null, yearTo: null, kind: "car_truck", best: false });
        }
      }
    }
  }
  // Same vehicle range from two sources (e.g. make_model_year + compatible_vehicles): keep once.
  const vehSeen = new Set<string>();
  const vehiclesUnique = vehicles.filter((v) => {
    const k = [v.make, v.model, v.yearFrom, v.yearTo, v.kind, v.best].join("\u0000");
    if (vehSeen.has(k)) return false;
    vehSeen.add(k);
    return true;
  });
  if (badVehicleEntries) warnings.push(`${badVehicleEntries} vehicle entr${badVehicleEntries === 1 ? "y" : "ies"} not readable`);

  /* Kit contents: keep part SKUs only (values are RAM's own store ids). */
  const compRaw = mf.get("components");
  const components = isObject(compRaw)
    ? [...new Set(Object.keys(compRaw).map((k) => k.trim()).filter(Boolean))].filter((k) => k !== sku)
    : [];
  if (isObject(compRaw) && Object.keys(compRaw).some((k) => k.trim() === sku)) warnings.push("kit lists itself as a part (ignored)");

  /* Alternatives: { arm_length: ["RAM-B-166-UN10U_Medium Arm", ...] } */
  const partVariations: PartVariation[] = [];
  const pv = mf.get("part_variation");
  if (isObject(pv)) {
    for (const [kind, list] of Object.entries(pv)) {
      if (!Array.isArray(list)) continue;
      for (const item of list) {
        const s = str(item);
        if (!s) continue;
        const i = s.indexOf("_");
        const vSku = (i === -1 ? s : s.slice(0, i)).trim();
        const label = i === -1 ? null : s.slice(i + 1).trim() || null;
        if (vSku) partVariations.push({ kind, sku: vSku, label });
      }
    }
  }

  return {
    ok: true,
    product: {
      sku,
      barcode,
      handle: str(raw.handle) ?? sku,
      title,
      isLegacy: /\(legacy\)/i.test(title),
      productType: str(raw.product_type),
      solutionType: str(mf.get("solution_type")),
      partTypes: splitList(mf.get("part_type")),
      ballSize,
      ballSizeSource,
      armLength,
      holePatterns: splitList(mf.get("hole_pattern")),
      mountMethods,
      drilling,
      locations,
      deviceTypes: splitList(mf.get("device")),
      devices: [...devMap.values()],
      vehicles: vehiclesUnique,
      components,
      rawComponentCount: isObject(compRaw) ? Object.keys(compRaw).length : 0,
      partVariations,
      tags,
      ramBestTag: tags.some((t) => t.toLowerCase() === "best"),
      threeMonth: num(mf.get("three_month")),
      threeYear: num(mf.get("three_year")),
      ramPrice: num(variant.price),
      warnings,
    },
  };
}
