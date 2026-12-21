// Question flow (R4a): the "kit facts" list. One compact entry for every RAM
// kit GPS City can sell in a market, with the facts the questions ask about.
// The questions count answers from this list, so menus are fast and can never
// offer an answer with no kit behind it.
//
// Which kits are in the list is decided by the SAME code the Builder uses for
// results (selectCandidates, saleChecks, applyPinsHides), so the menus and the
// results can't disagree:
//  - in: sold as a kit, or sold as parts; in the shopper's market (or market
//    not checked yet, like the results); special order kept with its label
//    unless Settings hides it;
//  - out: not sold, "(Legacy)" (when hidden in Settings), discontinued,
//    linked to two GPS City products, parts missing from RAM's data, hidden by
//    staff everywhere (or using a part hidden everywhere).
// Hides for ONE device are applied when that device is chosen (they are kept
// here in `deviceHides`). Kits the Builder assembles from loose parts are NOT
// counted: shoppers don't see them yet.
//
// Facts a kit borrows (device list from its holder, locations from its parts,
// device types from its holder) are marked "inherited" (Nil's decision D1).

import type { Catalog } from "../catalog";
import { applyPinsHides } from "../rank";
import { DEFAULT_RULES, type ConnectionRules } from "../rules";
import { drillingCheck, isSold, saleChecks, selectCandidates } from "../select";
import type { Answers, CandidateSource, EngineSettings, Location, Market, PinHide, SaleInfo, Source, VehicleFit } from "../types";

export interface KitDevice {
  make: string;
  model: string;
  /** Device types RAM gives for this device; empty when RAM gives none */
  types: string[];
}

export interface KitFacts {
  sku: string;
  title: string;
  source: Exclude<CandidateSource, "assembled">;
  /** Every loose part of the kit, at every level (a hidden part hides the kit) */
  parts: string[];
  /** e.g. "Special order" */
  labels: string[];
  devices: KitDevice[];
  devicesFrom: Source;
  /** Device types for a "device type only" answer (Vehicle path): the kit's own, or its holder's */
  deviceTypes: string[];
  deviceTypesFrom: Source;
  locations: Location[];
  locationsFrom: Source;
  /** Can be put up without drilling (RAM says how it mounts, and it isn't drill-down) */
  noDrilling: boolean;
  vehicles: VehicleFit[];
}

export interface ComponentFacts {
  sku: string;
  title: string;
  labels: string[];
  /** RAM part-type labels (after staff corrections) */
  partTypes: string[];
  ballSize: string | null;
  armLength: string | null;
}

export interface FactsList {
  market: Market;
  kits: KitFacts[];
  /** Loose parts GPS City sells (Component path) */
  components: ComponentFacts[];
  /** Staff hides for one device only: applied when that device is chosen */
  deviceHides: PinHide[];
  /** e.g. "Market not checked: …" */
  notes: string[];
}

const NO_DRILLING: Answers = { path: "device", drillingOk: false, market: "US" };

/** Build the facts list for one market from the Builder's own data and checks. */
export function buildFactsList(
  catalog: Catalog,
  sales: Map<string, SaleInfo>,
  settings: EngineSettings,
  pins: PinHide[],
  market: Market,
  rules: ConnectionRules = DEFAULT_RULES,
): FactsList {
  // Every kit the Builder could offer when nothing narrows it yet: no device,
  // vehicle, location or drilling answer. The path is switched on for this
  // check only; which paths are on is the shopper screens' business.
  const answers: Answers = { path: "device", market };
  const selected = selectCandidates(catalog, sales, answers, { ...settings, enabledPaths: ["device"] }, rules);
  const { kept } = applyPinsHides(selected.eligible, pins, answers);

  const kits: KitFacts[] = [];
  for (const c of kept) {
    const kit = catalog.kits.get(c.sku);
    if (!kit || c.source === "assembled") continue;
    let deviceTypes = kit.deviceTypes;
    let deviceTypesFrom: Source = "ram";
    if (!deviceTypes.length) {
      deviceTypes = [...new Set(kit.leaves.flatMap((s) => (catalog.parts.get(s)?.roles.includes("holder") ? catalog.parts.get(s)!.deviceTypes : [])))];
      deviceTypesFrom = "inherited";
    }
    kits.push({
      sku: kit.sku,
      title: kit.title,
      source: c.source,
      parts: [...kit.leaves],
      labels: c.labels,
      devices: kit.devices.value.map((d) => ({ make: d.make, model: d.model, types: [...d.types] })),
      devicesFrom: kit.devices.source,
      deviceTypes,
      deviceTypesFrom,
      locations: kit.locations.value.map((l) => ({ ...l })),
      locationsFrom: kit.locations.source,
      noDrilling: drillingCheck(kit, { ...NO_DRILLING, market }, settings)?.ok === true,
      vehicles: kit.vehicles.map((v) => ({ ...v })),
    });
  }

  // Loose parts for the Component path: sold, not "(Legacy)" when hidden, and
  // passing the same sale checks and hides as kits.
  const notes = new Set(selected.notes);
  const hiddenEverywhere = new Set(pins.filter((p) => p.action === "hide" && !p.device).map((p) => p.kitSku));
  const components: ComponentFacts[] = [];
  for (const part of [...catalog.parts.values()].sort((a, b) => (a.sku < b.sku ? -1 : 1))) {
    if (part.isKit || !isSold(sales, part.sku) || hiddenEverywhere.has(part.sku)) continue;
    if (part.isLegacy && settings.hideLegacy) continue;
    const sc = saleChecks([part.sku], sales, answers, settings, notes);
    if (sc.reasons.length) continue;
    components.push({
      sku: part.sku,
      title: part.title,
      labels: sc.labels,
      partTypes: [...part.partTypes.value],
      ballSize: part.ballSize.value,
      armLength: part.armLength,
    });
  }

  return {
    market,
    kits,
    components,
    deviceHides: pins.filter((p) => p.action === "hide" && p.device),
    notes: [...notes],
  };
}
