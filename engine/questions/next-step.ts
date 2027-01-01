// Question flow (R4a): which question the shopper sees next, and which answers
// it offers. Runs the five rules after every answer:
//
//  1. Narrow: keep only the kits (or, on the Component path, parts) that match
//     every answer so far.
//  2. Take the next question in the path's list (hidden questions are not asked).
//  3. Offer an answer only if at least one kit sits behind it, with its count.
//  4. Skip a question no kit has information for, or one where every answer
//     leaves the same kits. Select the answer automatically when only one is
//     possible (and still show it in the breadcrumb).
//  5. Stop when the list ends, or when few enough kits are left (setting).
//
// Two additions (approved by Nil, 29 Dec 2026):
//  - Drilling is always asked while at least one kit left may need it, even
//    when rule 5 would stop. It always offers "No drilling", "Drilling is OK"
//    and "Not sure"; "No drilling" can then have 0 kits, and choosing it is refused.
//  - Laptop on the Device path: RAM lists no laptop makes or models, only the
//    vehicles its laptop kits fit, so Laptop is followed by the vehicle's year,
//    make and model (worded as on the Vehicle path), or "Skip selection".
//    Staff can choose not to ask for it (approved by Nil, 1 Jan 2027): such a
//    shopper gets only kits RAM ties to no vehicle, as after "Skip selection".
//    While there is no such kit, the vehicle is asked all the same.
//
// Make and model of the device (approved by Nil, 31 Dec 2026): always asked,
// unless staff chose "only when it changes the kits" for that device type AND
// no model makes a difference (see modelChoice). Worked out from the data each
// time, so the questions come back by themselves when RAM's data changes.
//
// Staff conditions (approved by Nil, 1 Jan 2027): "skip when…" and "ask only
// when…" on any question that isn't locked, from earlier answers (conditions.ts).
// They are looked at before rule 5, so a question they skip is skipped with few
// kits left too. Skipping never removes a kit.
//
// Questions of staff's own (approved by Nil, 1 Jan 2027): their answers keep the kits
// with certain values of one detail (flow.ts OWN). They follow the same five rules. An
// answer to one that staff removed or hid since is left out, and the others still count.
// Or their answers keep every kit and only decide which later questions are asked
// (flow.ts steersOnly). Such a question is asked only while its answer can still
// change which questions come: otherwise it is skipped (steers, below).
//
// Two rules for vehicles (approved by Nil, 29 Dec 2026):
//  - The vehicle's model is always asked, even with few kits left or only one
//    model in RAM's data: "the only model we have" isn't "your model".
//  - Vehicle path: Exact spot offers only spots of the shopper's own kind of
//    vehicle. RAM also lists a truck kit under Boat and Aircraft spots.
//
// Nothing is stored: the shopper's own answers come in with every request, so
// a refresh or a shared link rebuilds the same screen. Automatic answers are
// worked out again each time, so "Go Back" (drop the last answer the shopper
// chose) takes them back too. The same answers always give the same screen:
// every order ends in an A–Z tie-break.

import { conditionText, readyCondition, skipsNow, type Answered, type ReadyCondition, answerMatters, answerSign } from "./conditions";
import { FACTS, NO_TYPE, NOT_SURE, OWN, OWN_ID_RE, ruleOf, steersOnly, VIA_VEHICLE_TYPES, type FactId, type KitDetail, type FlowPath, type FlowQuestion, type QuestionFlow } from "./flow";
import type { ComponentFacts, FactsList, KitFacts, KitDevice } from "./facts";
import type { KeptDetail } from "../swap";
import type { Answers, VehicleFit } from "../types";

/* ---------------- Input and output ---------------- */

export interface ChosenAnswer {
  question: string;
  option: string;
}

export interface StepInput {
  flow: QuestionFlow;
  path: string;
  facts: FactsList;
  /** Answers the shopper chose, in order (never the automatic ones) */
  chosen: ChosenAnswer[];
  /** Paths switched on in Settings */
  enabledPaths: string[];
}

export interface StepOption {
  id: string;
  label: string;
  kits: number;
  /** The address of the picture staff chose for this answer (Question flow), if any */
  picture?: string;
}

export interface Crumb {
  question: string;
  questionTitle: string;
  option: string;
  label: string;
  automatic: boolean;
  /** An automatic answer's picture, if staff chose one: the homepage button shows it although the question isn't asked */
  picture?: string;
}

/** What happened at each question, for the Kit tester. */
export interface TrailStep {
  question: string;
  title: string;
  outcome: "asked" | "automatic" | "skipped" | "hidden" | "not_reached";
  /** Plain-English reason for automatic, skipped, hidden and not reached */
  reason?: string;
  /** Skipped by a condition staff set */
  byCondition?: true;
  /** One of staff's own that only steers, and no question that can still come depends on its answer */
  noUse?: true;
  options?: StepOption[];
  /** The answer chosen (asked) or selected automatically */
  answer?: string;
  kitsBefore?: number;
}

interface StepBase {
  path: string;
  breadcrumb: Crumb[];
  trail: TrailStep[];
  kitsLeft: number;
  /** SKUs of the kits (or parts) left, A–Z */
  kitSkus: string[];
  /** The shopper's answers without the last one ("Go Back"); null on the first question */
  back: ChosenAnswer[] | null;
  /**
   * Answers left out, as if never given; absent when there are none. They were sent for a question that
   * a staff condition skips, or for one of staff's own that is gone (then the title is empty).
   */
  unused?: Array<{ question: string; title: string; option: string }>;
  /**
   * The same answers in the Builder's own terms, for the results. One entry,
   * or one per device version when "with case or without" wasn't settled.
   * Results must also be limited to kitSkus (the questions can narrow more
   * finely than the Builder's answers can say).
   */
  builderAnswers: Answers[];
}

export interface QuestionStep extends StepBase {
  status: "question";
  /** steers: every answer keeps every kit (one of staff's own that only decides which questions come) */
  question: { id: string; title: string; help: string | null; options: StepOption[]; steers?: true };
}

export interface ResultsStep extends StepBase {
  status: "results";
  /** Why the questions stopped, in plain English */
  reason: string;
  /** What the answers to staff's own questions keep: "See other options" must obey them too. Absent when there are none. */
  kept?: KeptDetail[];
}

export type ErrorCode = "path_not_available" | "unknown_question" | "invalid_answer" | "answer_no_longer_available" | "too_many_answers";

export interface ErrorStep {
  status: "error";
  code: ErrorCode;
  message: string;
  /** The last screen that still works (for "answer no longer available"), so a shopper is never stuck */
  screen: QuestionStep | ResultsStep | null;
}

export type StepResult = QuestionStep | ResultsStep | ErrorStep;

export { NO_TYPE, NOT_SURE };
const NOT_SURE_DRILLING = "Not sure: show both, and explain the difference";
const SKIP_VEHICLE = "Skip selection";
export const MAX_ANSWERS = 30;
const MAX_YEAR_SPAN = 100;
/** The place RAM lists the spots of each kind of vehicle under (canonical). */
const VEHICLE_AREA: Record<VehicleFit["kind"], string> = { car_truck: "car & truck", motorcycle: "motorcycle" };

/* ---------------- Small helpers ---------------- */

const canon = (s: string) => s.trim().toLowerCase();
const CASE_SUFFIX = /\s+with case$/i;
const baseModel = (model: string) => model.trim().replace(CASE_SUFFIX, "");
const hasCase = (model: string) => CASE_SUFFIX.test(model.trim());
/**
 * Device types RAM never lists as "… with Case": there, its "Supports Device With
 * Case" label says which kits take the device in a case. Every kit takes it without.
 */
const CASE_BY_LABEL = new Set(["phone"]);
const collator = new Intl.Collator("en", { sensitivity: "base", numeric: true });
const byText = (a: string, b: string) => collator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);
const WHOLE_BRAND = /^all\b/i;

/** A short, readable id for a page address, e.g. "Car & Truck" → "car-and-truck". */
export function slug(text: string): string {
  const s = text
    .replace(/[\u2122\u00ae\u00a9]/g, "") // ™ ® ©
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
  return s || "x";
}

/** 4-character fingerprint, used only when two answers would get the same id. */
function shortHash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36).slice(-4).padStart(4, "0");
}

type Item = KitFacts | ComponentFacts;
const isKit = (i: Item): i is KitFacts => "devices" in i;

/* ---------------- The shopper's state so far ---------------- */

interface State {
  /** Device path: the device filters chosen so far (canonical) */
  dev: { type?: string; make?: string; model?: string; withCase?: boolean };
  /** Vehicle path, and Laptop on the Device path: a device type answer, in the Builder's "device type only" sense */
  vehicleDeviceType?: string;
  /** Make and model weren't asked: every model of the device type gets the same kits */
  anyModel?: boolean;
  vehicle: { year?: number; make?: string; model?: string };
  /** "Skip selection" for the vehicle: only kits RAM ties to no vehicle */
  anyVehicle?: boolean;
  area?: string;
  spot?: { area: string; spot: string };
  noDrilling?: boolean;
  component: { group?: string; size?: string; length?: string };
  /** Staff's own questions: what each answer so far keeps */
  own?: Keep[];
  /** Every answer so far, "Not sure" and automatic ones included: what staff conditions look at */
  answered?: Answered;
}

/** The kits an answer of staff's own keeps: those with one of these values (canonical). */
interface Keep {
  detail: KitDetail;
  values: Set<string>;
}
const keeps = (k: KitFacts, { detail, values }: Keep) => !!k.details?.[detail]?.some((v) => values.has(canon(v)));

const keptBy = (st: State): Pick<ResultsStep, "kept"> => (st.own ? { kept: st.own.map(({ detail, values }) => ({ detail, values: [...values] })) } : {});

interface Ctx {
  flow: QuestionFlow;
  path: FlowPath;
  facts: FactsList;
  /** Device path (Type > Make > Model): device type comes from the device list */
  deviceMode: boolean;
  /** Device path: device types that lead to the vehicle instead of a make and model */
  viaVehicle: Set<string>;
  /** Of those, the ones not asked for the vehicle: only kits tied to no vehicle count for them */
  vehicleNotAsked: Set<string>;
  /** Vehicle path: only spots of the shopper's own kind of vehicle */
  ownSpots: boolean;
  /** The path's questions, with the vehicle's added on the Device path (asked only after such a type) */
  questions: FlowQuestion[];
  added: Set<FlowQuestion>;
  groupOf: Map<string, string>;
  /** "Same as" spellings per question fact (canonical from → to) */
  same: Map<FactId, Map<string, string>>;
  /** Device type offers an answer for devices with no type */
  noValue: boolean;
  /** Changes whenever device-type spellings or "no type" change (for prepared device data) */
  typeSig: string;
  /** Staff hides for one device: device (make + model) → kit and part SKUs hidden for it */
  hidden: Map<string, Set<string>>;
  /** Devices (make + model) with a staff pin of their own */
  pinned: Set<string>;
  /** Device types whose make and model are asked only when they change the kits */
  modelWhenNeeded: Set<string>;
  /** What each answer of staff's own keeps, by question and answer id, in staff's order */
  own: Map<string, Map<string, Keep | null>>;
  /** Staff conditions, by question id */
  conditions: Map<string, ReadyCondition>;
  /** The reason shown for a question a condition skips, written once per question */
  conditionReasons: Map<string, string>;
}

const NO_SAME = new Map<string, string>();
const sameAsFor = (ctx: Ctx, fact: FactId): Map<string, string> => ctx.same.get(fact) ?? NO_SAME;
const mapped = (v: string, same: Map<string, string>) => same.get(canon(v)) ?? v;
const NO_VALUE_KEY = "\u0000no-type";

function typeKeys(types: string[], ctx: Ctx, same: Map<string, string>): string[] {
  if (types.length) return [...new Set(types.map((t) => canon(mapped(t, same))))];
  return ctx.noValue ? [NO_VALUE_KEY] : [];
}

/** A kit's device, with its comparison values worked out once. */
interface PrepDevice {
  d: KitDevice;
  make: string;
  base: string;
  withCase: boolean;
  types: string[];
  /** make + full model, for staff hides */
  key: string;
}
const prepCache = new WeakMap<KitFacts, { sig: string; devices: PrepDevice[] }>();
const deviceKey = (make: string, model: string) => `${canon(make)}\u0000${canon(model)}`;

function prepDevices(kit: KitFacts, ctx: Ctx): PrepDevice[] {
  const hit = prepCache.get(kit);
  if (hit && hit.sig === ctx.typeSig) return hit.devices;
  const same = sameAsFor(ctx, "device.type");
  const devices = kit.devices.map((d) => ({
    d,
    make: canon(d.make),
    base: canon(baseModel(d.model)),
    withCase: hasCase(d.model),
    types: typeKeys(d.types, ctx, same),
    key: deviceKey(d.make, d.model),
  }));
  prepCache.set(kit, { sig: ctx.typeSig, devices });
  return devices;
}

/** What a kit's device can be answered with on "With case or without". */
function caseAnswers(kit: KitFacts, p: PrepDevice, type: string | undefined): Array<"with" | "without"> {
  if (p.withCase) return ["with"];
  const byLabel = type === undefined ? p.types.some((t) => CASE_BY_LABEL.has(t)) : CASE_BY_LABEL.has(type);
  return byLabel && kit.supportsCase ? ["without", "with"] : ["without"];
}

/** The devices of a kit that match the device answers so far (optionally ignoring one of them). */
function matchingDevices(kit: KitFacts, st: State, ctx: Ctx, ignore?: keyof State["dev"]): PrepDevice[] {
  if (ctx.deviceMode && st.vehicleDeviceType !== undefined) return []; // e.g. Laptop: no makes or models
  const { type, make, model, withCase } = st.dev;
  return prepDevices(kit, ctx).filter((p) => {
    if (type !== undefined && ignore !== "type" && !p.types.includes(type)) return false;
    if (make !== undefined && ignore !== "make" && p.make !== make) return false;
    if (model !== undefined && ignore !== "model" && p.base !== model) return false;
    if (withCase !== undefined && ignore !== "withCase" && !caseAnswers(kit, p, type).includes(withCase ? "with" : "without")) return false;
    return true;
  });
}

/** A kit's vehicle entries, with their comparison values worked out once (some kits fit thousands of vehicles). */
interface PrepVehicle {
  v: KitFacts["vehicles"][number];
  make: string;
  model: string;
  whole: boolean;
}
const prepVehicleCache = new WeakMap<KitFacts, PrepVehicle[]>();
function prepVehicles(kit: KitFacts): PrepVehicle[] {
  let out = prepVehicleCache.get(kit);
  if (!out) {
    out = kit.vehicles.map((v) => ({ v, make: canon(v.make), model: canon(v.model), whole: WHOLE_BRAND.test(v.model.trim()) }));
    prepVehicleCache.set(kit, out);
  }
  return out;
}
function vehicleOk(p: PrepVehicle, st: State, ignore?: keyof State["vehicle"]): boolean {
  const v = p.v;
  if (v.yearFrom === null || v.yearTo === null) return false; // no year: can't match a Year answer (never guessed)
  if (st.vehicle.year !== undefined && ignore !== "year" && (st.vehicle.year < v.yearFrom || st.vehicle.year > v.yearTo)) return false;
  if (st.vehicle.make !== undefined && ignore !== "make" && p.make !== st.vehicle.make) return false;
  if (st.vehicle.model !== undefined && ignore !== "model") {
    const m = st.vehicle.model;
    if (m.startsWith("*")) return p.model === m.slice(1);
    if (p.model !== m && !p.whole) return false;
  }
  return true;
}
function vehicleEntries(kit: KitFacts, st: State, ignore?: keyof State["vehicle"]) {
  return prepVehicles(kit)
    .filter((p) => vehicleOk(p, st, ignore))
    .map((p) => p.v);
}

function hiddenForDevices(kit: KitFacts, devices: PrepDevice[], ctx: Ctx): boolean {
  if (!devices.length || !ctx.hidden.size) return false;
  return devices.every((p) => {
    const skus = ctx.hidden.get(p.key);
    return !!skus && (skus.has(kit.sku) || kit.parts.some((x) => skus.has(x)));
  });
}

export interface ModelChoice {
  /** Makes and models the kits on offer list for the device type */
  models: number;
  /**
   * What a shopper's model changes: which kits they get, or which comes first
   * (RAM's best-fit mark, or a staff pin for one model). Null: nothing.
   */
  changes: "kits" | "best_fit" | "pin" | null;
}

/** Does it matter which make and model of this device type a shopper has? */
function modelChoice(items: Item[], type: string, ctx: Ctx): ModelChoice {
  const st: State = { dev: { type }, vehicle: {}, component: {} };
  const all = new Set<string>();
  const perKit: number[] = [];
  let best = false;
  for (const it of items) {
    if (!isKit(it)) continue;
    const listed = matchingDevices(it, st, ctx);
    if (!listed.length) continue;
    // A model still counts when staff hid this kit for it: that is a difference too.
    for (const p of listed) all.add(p.key);
    const own = listed.filter((p) => !hiddenForDevices(it, [p], ctx));
    perKit.push(new Set(own.map((p) => p.key)).size);
    best ||= own.some((p) => p.d.best);
  }
  const changes = perKit.some((n) => n !== all.size) ? "kits" : [...all].some((k) => ctx.pinned.has(k)) ? "pin" : best ? "best_fit" : null;
  return { models: all.size, changes };
}

/** For staff (Question flow, Device type): what the make and model change right now, for each type that asks them. */
export function modelChoices(flow: QuestionFlow, pathId: string, facts: FactsList): Map<string, ModelChoice> {
  const out = new Map<string, ModelChoice>();
  const path = flow.paths.find((p) => p.id === pathId);
  if (!path) return out;
  const ctx = makeCtx(flow, path, facts);
  if (!ctx.deviceMode) return out;
  const types = new Set(facts.kits.flatMap((k) => prepDevices(k, ctx).flatMap((p) => p.types)));
  for (const t of types) if (t !== NO_VALUE_KEY && !ctx.viaVehicle.has(t)) out.set(t, modelChoice(facts.kits.filter((k) => matches(k, { dev: { type: t }, vehicle: {}, component: {} }, ctx)), t, ctx));
  return out;
}

/** The kits for a device type that leads to the vehicle, and those RAM ties to no vehicle. */
function viaVehicleKits(type: string, ctx: Ctx): { all: KitFacts[]; free: KitFacts[] } {
  const all = ctx.facts.kits.filter((k) => typeKeys(k.deviceTypes, ctx, sameAsFor(ctx, "device.type")).includes(type));
  return { all, free: all.filter((k) => !k.vehicles.length) };
}

/** For staff: each device type that leads to the vehicle, with its kits and how many of them fit any vehicle. */
export function vehicleChoices(flow: QuestionFlow, pathId: string, facts: FactsList): Map<string, { kits: number; free: number }> {
  const path = flow.paths.find((p) => p.id === pathId);
  if (!path) return new Map();
  const ctx = makeCtx(flow, path, facts);
  return new Map([...ctx.viaVehicle].map((t) => [t, viaVehicleKits(t, ctx)] as const).flatMap(([t, k]) => (k.all.length ? [[t, { kits: k.all.length, free: k.free.length }] as const] : [])));
}

/** Does an item match every answer so far? */
function matches(item: Item, st: State, ctx: Ctx): boolean {
  if (!isKit(item)) {
    const c = st.component;
    if (c.group !== undefined && !item.partTypes.some((t) => ctx.groupOf.get(t) === c.group)) return false;
    if (c.size !== undefined && canon(item.ballSize ?? "") !== c.size) return false;
    if (c.length !== undefined && canon(item.armLength ?? "") !== c.length) return false;
    return true;
  }
  const k = item;
  const devFiltered = st.dev.type !== undefined || st.dev.make !== undefined || st.dev.model !== undefined || st.dev.withCase !== undefined;
  if (devFiltered) {
    // Hidden by staff for every device these answers can still lead to → out.
    const ds = matchingDevices(k, st, ctx);
    if (!ds.length || hiddenForDevices(k, ds, ctx)) return false;
  }
  if (st.vehicleDeviceType !== undefined) {
    if (!typeKeys(k.deviceTypes, ctx, sameAsFor(ctx, "device.type")).includes(st.vehicleDeviceType)) return false;
    if (k.vehicles.length && ctx.vehicleNotAsked.has(st.vehicleDeviceType)) return false;
  }
  if (st.anyVehicle && k.vehicles.length) return false;
  if (st.vehicle.year !== undefined || st.vehicle.make !== undefined || st.vehicle.model !== undefined) {
    if (!prepVehicles(k).some((p) => vehicleOk(p, st))) return false;
  }
  if (st.area !== undefined && !k.locations.some((l) => canon(mapped(l.area, sameAsFor(ctx, "location.area"))) === st.area)) return false;
  if (st.spot !== undefined) {
    const s = st.spot;
    const areaSame = sameAsFor(ctx, "location.area");
    const spotSame = sameAsFor(ctx, "location.spot");
    if (!k.locations.some((l) => l.spot && canon(mapped(l.area, areaSame)) === s.area && canon(mapped(l.spot, spotSame)) === s.spot)) return false;
  }
  if (st.noDrilling && !k.noDrilling) return false;
  return !st.own || st.own.every((one) => keeps(k, one));
}

/* ---------------- Answers a question can have ---------------- */

interface Value {
  key: string;
  /** The RAM value staff wording, pins and hides are keyed by */
  staffKey: string;
  display: string;
  /** Scope for ids (models are unique within a make) */
  scope?: string;
  /** Part of the id (e.g. a spot's place) */
  idPrefix?: string;
  /** A spot's place, as RAM spells it */
  area?: string;
}

/** The answers one item gives to a question, given the answers so far. `vehicleKnown`: only spots of its own kind of vehicle. */
function valuesOf(q: FlowQuestion, item: Item, st: State, ctx: Ctx, vehicleKnown = st.vehicle.year !== undefined): Value[] {
  const out: Value[] = [];
  if (q.uses === OWN) {
    if (isKit(item)) for (const [id, one] of ctx.own.get(q.id)!) if (!one || keeps(item, one)) out.push({ key: id, staffKey: id, display: ruleOf(q).fixedValues![id] });
    return out;
  }
  const fact = q.uses;
  if (!isKit(item)) {
    if (fact === "component.group") {
      for (const t of item.partTypes) {
        const g = ctx.groupOf.get(t);
        if (g) out.push({ key: g, staffKey: g, display: ctx.flow.componentGroups.find((x) => x.id === g)!.name.en });
      }
    } else if (fact === "component.size" && item.ballSize) {
      const v = mapped(item.ballSize, sameAsFor(ctx, fact));
      out.push({ key: canon(v), staffKey: v, display: v });
    } else if (fact === "component.length" && item.armLength) {
      const v = mapped(item.armLength, sameAsFor(ctx, fact));
      out.push({ key: canon(v), staffKey: v, display: v });
    }
    return out;
  }
  const k = item;
  switch (fact) {
    case "device.type": {
      const same = sameAsFor(ctx, fact);
      if (ctx.deviceMode) {
        for (const { d } of matchingDevices(k, st, ctx, "type")) {
          if (d.types.length) for (const t of d.types) out.push({ key: canon(mapped(t, same)), staffKey: mapped(t, same), display: mapped(t, same) });
          else if (typeKeys([], ctx, same).length) out.push({ key: NO_VALUE_KEY, staffKey: NO_VALUE_KEY, display: "" });
        }
        for (const t of k.deviceTypes) {
          const v = mapped(t, same);
          if (ctx.viaVehicle.has(canon(v)) && !(k.vehicles.length && ctx.vehicleNotAsked.has(canon(v)))) out.push({ key: canon(v), staffKey: v, display: v });
        }
      } else {
        if (k.deviceTypes.length) for (const t of k.deviceTypes) out.push({ key: canon(mapped(t, same)), staffKey: mapped(t, same), display: mapped(t, same) });
        else if (typeKeys([], ctx, same).length) out.push({ key: NO_VALUE_KEY, staffKey: NO_VALUE_KEY, display: "" });
      }
      break;
    }
    case "device.make":
      for (const { d } of matchingDevices(k, st, ctx, "make")) out.push({ key: canon(d.make), staffKey: d.make.trim(), display: d.make.trim() });
      break;
    case "device.model":
      for (const { d } of matchingDevices(k, st, ctx, "model")) {
        const b = baseModel(d.model);
        out.push({ key: canon(b), staffKey: b, display: b, scope: canon(d.make) });
      }
      break;
    case "device.withCase":
      for (const p of matchingDevices(k, st, ctx, "withCase")) {
        for (const w of caseAnswers(k, p, st.dev.type)) out.push({ key: w, staffKey: w, display: FACTS["device.withCase"].fixedValues![w] });
      }
      break;
    case "location.area": {
      const same = sameAsFor(ctx, fact);
      for (const l of k.locations) {
        const a = mapped(l.area, same).trim();
        out.push({ key: canon(a), staffKey: a, display: a });
      }
      break;
    }
    case "location.spot": {
      const areaSame = sameAsFor(ctx, "location.area");
      const same = sameAsFor(ctx, fact);
      const own = ctx.ownSpots && vehicleKnown ? new Set(vehicleEntries(k, st).map((v) => VEHICLE_AREA[v.kind])) : null;
      for (const l of k.locations) {
        if (!l.spot || !l.spot.trim()) continue;
        if (own && !own.has(canon(l.area))) continue;
        const a = mapped(l.area, areaSame).trim();
        if (st.area !== undefined && canon(a) !== st.area) continue;
        const s = mapped(l.spot, same).trim();
        out.push({ key: `${canon(a)}>${canon(s)}`, staffKey: s, display: s, scope: canon(a), idPrefix: slug(a), area: a });
      }
      break;
    }
    case "drilling":
      out.push({ key: "ok", staffKey: "ok", display: FACTS.drilling.fixedValues!.ok });
      if (k.noDrilling) out.push({ key: "no", staffKey: "no", display: FACTS.drilling.fixedValues!.no });
      break;
    case "vehicle.year":
      for (const v of vehicleEntries(k, st, "year")) {
        if (v.yearTo! - v.yearFrom! > MAX_YEAR_SPAN) continue;
        for (let y = v.yearFrom!; y <= v.yearTo!; y++) out.push({ key: String(y), staffKey: String(y), display: String(y) });
      }
      break;
    case "vehicle.make":
      for (const v of vehicleEntries(k, st, "make")) out.push({ key: canon(v.make), staffKey: v.make.trim(), display: v.make.trim() });
      break;
    case "vehicle.model":
      for (const v of vehicleEntries(k, st, "model")) {
        const whole = WHOLE_BRAND.test(v.model.trim());
        out.push({ key: (whole ? "*" : "") + canon(v.model), staffKey: v.model.trim(), display: v.model.trim(), scope: canon(v.make) });
      }
      break;
    default:
      break;
  }
  return out;
}

/* ---------------- Stable ids for answers ---------------- */

const idCache = new WeakMap<FactsList, Map<string, Map<string, string>>>();

/**
 * Ids are worked out from EVERY value in the facts list (not only the ones
 * left), so an answer keeps the same id whatever was answered before. Two
 * values that would share an id both get a short fingerprint added.
 */
function idsFor(q: FlowQuestion, ctx: Ctx): Map<string, string> {
  if (q.uses === OWN) return new Map(q.own!.answers.map((a) => [a.id, a.id]));
  const fact = q.uses;
  let byFact = idCache.get(ctx.facts);
  if (!byFact) idCache.set(ctx.facts, (byFact = new Map()));
  // Everything the values depend on: the same facts are used for the published list, a draft and the Kit tester.
  const sameOf = (f: FactId) => ctx.path.questions.find((q) => q.uses === f)?.answers.sameAs ?? {};
  const cacheKey = `${ctx.path.id}|${fact}|${JSON.stringify([sameOf(fact), sameOf("location.area"), ctx.typeSig, ctx.flow.componentGroups])}`;
  const hit = byFact.get(cacheKey);
  if (hit) return hit;

  const empty: State = { dev: {}, vehicle: {}, component: {} };
  const items: Item[] = fact.startsWith("component.") ? ctx.facts.components : ctx.facts.kits;
  const values = new Map<string, Value>();
  for (const it of items) for (const v of valuesOf(q, it, empty, ctx)) if (!values.has(v.key)) values.set(v.key, v);
  const base = (v: Value) => (v.idPrefix ? `${v.idPrefix}--` : "") + slug(v.display || v.key);
  const groups = new Map<string, string[]>();
  for (const [key, v] of values) {
    const g = `${v.scope ?? ""}\u0000${base(v)}`;
    groups.set(g, [...(groups.get(g) ?? []), key]);
  }
  const ids = new Map<string, string>();
  for (const [key, v] of values) {
    const clash = (groups.get(`${v.scope ?? ""}\u0000${base(v)}`) ?? []).length > 1;
    // Answers the app defines itself (drilling, case) and component groups keep their own short ids.
    const own = FACTS[fact].fixedValues !== undefined || fact === "component.group";
    ids.set(key, key === NO_VALUE_KEY ? NO_TYPE : own ? key : clash ? `${base(v)}-${shortHash(key)}` : base(v));
  }
  byFact.set(cacheKey, ids);
  return ids;
}

/* ---------------- One question ---------------- */

interface BuiltOption extends StepOption {
  key: string;
  staffKey: string;
  items: Item[];
  notSure?: boolean;
  area?: string;
}

interface Built {
  /** Answers with kits, before staff hides (for "no information") */
  anyValue: boolean;
  options: BuiltOption[];
  /** "Not sure / show all", when it keeps more kits than any other answer */
  notSure: BuiltOption | null;
}

function staffLabel(q: FlowQuestion, staffKey: string): string | null {
  const want = canon(staffKey);
  for (const [k, t] of Object.entries(q.answers.labels)) if (canon(k) === want && t.en.trim()) return t.en.trim();
  return null;
}
/** The picture staff chose, found like their wording. "Not sure" is ours, not an answer of RAM's: it has none. */
function staffPicture(q: FlowQuestion, o: BuiltOption): string | undefined {
  if (o.notSure) return undefined;
  if (o.key === NO_VALUE_KEY) return q.answers.noValuePicture?.url;
  const want = canon(o.staffKey);
  return Object.entries(q.answers.pictures ?? {}).find(([k]) => canon(k) === want)?.[1].url;
}
const inList = (list: string[], staffKey: string) => list.some((x) => canon(x) === canon(staffKey));

function buildOptions(q: FlowQuestion, items: Item[], st: State, ctx: Ctx): Built {
  const fact = q.uses;
  const groups = new Map<string, { v: Value; items: Item[]; displays: string[] }>();
  const wholeBrand: Item[] = [];
  for (const it of items) {
    const seen = new Set<string>();
    for (const v of valuesOf(q, it, st, ctx)) {
      if (seen.has(v.key)) continue;
      seen.add(v.key);
      if (fact === "vehicle.model" && v.key.startsWith("*")) wholeBrand.push(it);
      const g = groups.get(v.key) ?? { v, items: [], displays: [] };
      g.items.push(it);
      g.displays.push(v.display);
      groups.set(v.key, g);
    }
  }
  // "All Kenworth Trucks"-style entries fit every model of that make: count
  // them under each model, and offer them on their own only when there is no model.
  if (fact === "vehicle.model") {
    const specific = [...groups.keys()].filter((k) => !k.startsWith("*"));
    if (specific.length) {
      for (const k of [...groups.keys()]) if (k.startsWith("*")) groups.delete(k);
      for (const k of specific) {
        const g = groups.get(k)!;
        for (const it of wholeBrand) if (!g.items.includes(it)) g.items.push(it);
      }
    }
  }

  const ids = idsFor(q, ctx);
  const all: BuiltOption[] = [];
  for (const [key, g] of groups) {
    // The spelling shown: the most common one, then A–Z (deterministic).
    const tally = new Map<string, number>();
    for (const d of g.displays) tally.set(d, (tally.get(d) ?? 0) + 1);
    const display = [...tally.entries()].sort((a, b) => b[1] - a[1] || byText(a[0], b[0]))[0][0];
    const staffKey = key === NO_VALUE_KEY ? NO_VALUE_KEY : g.v.staffKey;
    const label = key === NO_VALUE_KEY ? (q.answers.noValueOption?.en ?? "") : (staffLabel(q, staffKey) ?? display);
    // Count exactly the kits this answer leads to (after hides for one device, etc.):
    // an answer whose count would be 0 is never offered.
    const nextSt = apply(st, q, { key }, ctx);
    const leadsTo = g.items.filter((it) => matches(it, nextSt, ctx));
    if (!leadsTo.length) continue;
    all.push({ id: ids.get(key) ?? slug(key), key, staffKey, label, kits: leadsTo.length, items: leadsTo, area: g.v.area });
  }

  // Exact spot without a chosen place: name the place when spots come from more than one.
  if (fact === "location.spot" && st.area === undefined) {
    const places = new Set(all.map((o) => o.key.split(">")[0]));
    if (places.size > 1) {
      const whereQ = ctx.path.questions.find((x) => x.uses === "location.area");
      for (const o of all) if (o.area) o.label = `${o.label} (${(whereQ && staffLabel(whereQ, o.area)) ?? o.area})`;
    }
  }

  const visible = all.filter((o) => !(o.key === NO_VALUE_KEY ? false : inList(q.answers.hidden, o.staffKey)));
  // Drilling: "no" is always offered, with 0 kits when there are none (staff's order applies to it too).
  const asksDrilling = fact === "drilling" && !ctx.added.has(q) && drillingMatters(items);
  if (asksDrilling && !all.some((o) => o.key === "no") && !inList(q.answers.hidden, "no")) {
    visible.push({ id: "no", key: "no", staffKey: "no", label: staffLabel(q, "no") ?? FACTS.drilling.fixedValues!.no, kits: 0, items: [] });
  }
  sortOptions(q, visible);

  let notSure: BuiltOption | null = null;
  if (ctx.added.has(q)) {
    const free = q.uses === "vehicle.year" ? items.filter((it) => isKit(it) && !it.vehicles.length) : [];
    if (free.length) notSure = { id: NOT_SURE, key: NOT_SURE, staffKey: NOT_SURE, label: SKIP_VEHICLE, kits: free.length, items: free, notSure: true };
  } else if (asksDrilling) {
    // As designed, unless staff pinned an order: "No drilling" first.
    if (!q.answers.pinned.length) visible.sort((a, b) => byText(a.key, b.key));
    notSure = { id: NOT_SURE, key: NOT_SURE, staffKey: NOT_SURE, label: (q.notSure && q.notSureLabel?.en) || NOT_SURE_DRILLING, kits: items.length, items, notSure: true };
  } else if (q.notSure && all.length) {
    const most = visible.reduce((m, o) => Math.max(m, o.kits), 0);
    if (items.length > most) notSure = { id: NOT_SURE, key: NOT_SURE, staffKey: NOT_SURE, label: q.notSureLabel?.en ?? "Not sure / show all", kits: items.length, items, notSure: true };
  }
  return { anyValue: all.length > 0, options: visible, notSure };
}

/** Some kit left needs drilling, or RAM doesn't say: the shopper must be asked. */
const drillingMatters = (items: Item[]) => items.some((it) => isKit(it) && !it.noDrilling);

function sortOptions(q: FlowQuestion, options: BuiltOption[]) {
  const pins = q.answers.pinned.map(canon);
  const pinPos = (o: BuiltOption) => {
    const i = pins.indexOf(canon(o.staffKey));
    return i === -1 ? Number.MAX_SAFE_INTEGER : i;
  };
  const last = (o: BuiltOption) => (o.key === NO_VALUE_KEY ? 1 : 0);
  const mode = q.answers.sort;
  if (q.own) {
    // Staff wrote the answers in the order they want.
    const order = q.own.answers.map((a) => a.id);
    options.sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
    return;
  }
  options.sort((a, b) => {
    if (mode === "pinned_then_count" || mode === "pinned_then_az") {
      const p = pinPos(a) - pinPos(b);
      if (p) return p;
    }
    const l = last(a) - last(b);
    if (l) return l;
    if (mode === "pinned_then_count" || mode === "count") {
      const c = b.kits - a.kits;
      if (c) return c;
    }
    if (mode === "newest_year") {
      const y = Number(b.key) - Number(a.key);
      if (y) return y;
    }
    return byText(a.label, b.label) || byText(a.id, b.id);
  });
}

/** Chain questions (device type/make/model, year/make/model): asked even when kits are the same, because later lists depend on them. */
const CHAIN_FACTS = new Set<FlowQuestion["uses"]>(["device.type", "device.make", "device.model", "vehicle.year", "vehicle.make", "vehicle.model"]);

function apply(st: State, q: FlowQuestion, opt: { key: string; notSure?: boolean }, ctx: Ctx): State {
  const fact = q.uses;
  const next: State = { ...st, dev: { ...st.dev }, vehicle: { ...st.vehicle }, component: { ...st.component }, answered: { ...st.answered, [q.id]: opt.notSure ? NOT_SURE : opt.key } };
  if (opt.notSure) {
    if (fact === "vehicle.year" && ctx.deviceMode) next.anyVehicle = true;
    return next;
  }
  switch (fact) {
    case OWN:
      // null: it only steers, and keeps every kit.
      for (const one of [ctx.own.get(q.id)!.get(opt.key)]) if (one) next.own = [...(st.own ?? []), one];
      break;
    case "device.type":
      if (ctx.deviceMode && !ctx.viaVehicle.has(opt.key)) next.dev.type = opt.key;
      else next.vehicleDeviceType = opt.key;
      break;
    case "device.make":
      next.dev.make = opt.key;
      break;
    case "device.model":
      next.dev.model = opt.key;
      break;
    case "device.withCase":
      next.dev.withCase = opt.key === "with";
      break;
    case "location.area":
      next.area = opt.key;
      break;
    case "location.spot": {
      const [area, spot] = opt.key.split(">");
      next.spot = { area, spot };
      break;
    }
    case "drilling":
      if (opt.key === "no") next.noDrilling = true;
      break;
    case "vehicle.year":
      next.vehicle.year = Number(opt.key);
      break;
    case "vehicle.make":
      next.vehicle.make = opt.key;
      break;
    case "vehicle.model":
      next.vehicle.model = opt.key;
      break;
    case "component.group":
      next.component.group = opt.key;
      break;
    case "component.size":
      next.component.size = opt.key;
      break;
    case "component.length":
      next.component.length = opt.key;
      break;
  }
  return next;
}

/* ---------------- The Builder's answers, for the results ---------------- */

function toBuilderAnswers(st: State, items: Item[], ctx: Ctx): Answers[] {
  const base: Answers = { path: ctx.path.id as Answers["path"], market: ctx.facts.market };
  const kits = items.filter(isKit);
  const { year, make, model } = st.vehicle;
  if (year !== undefined && make !== undefined && model !== undefined) {
    const entries = kits.flatMap((k) => vehicleEntries(k, st));
    const entry = entries.find((v) => canon(v.model) === model.replace(/^\*/, "")) ?? entries[0];
    if (entry) base.vehicle = { year, make: entry.make.trim(), model: entry.model.trim() };
  }
  if (st.vehicleDeviceType !== undefined && st.vehicleDeviceType !== NO_VALUE_KEY) {
    const t = kits.flatMap((k) => k.deviceTypes).find((x) => canon(mapped(x, sameAsFor(ctx, "device.type"))) === st.vehicleDeviceType);
    if (t) base.deviceType = t;
  }
  const loc = st.spot ?? (st.area !== undefined ? { area: st.area, spot: null } : null);
  if (loc) {
    const l = kits.flatMap((k) => k.locations).find((x) => canon(x.area) === loc.area && (loc.spot === null || canon(x.spot ?? "") === loc.spot));
    if (l) base.location = { area: l.area, spot: loc.spot === null ? null : l.spot };
  }
  if (st.noDrilling) base.drillingOk = false;
  else if (ctx.path.questions.some((q) => q.uses === "drilling")) base.drillingOk = null;

  if (st.anyModel && st.dev.type !== undefined) {
    const typeQ = ctx.path.questions.find((x) => x.uses === "device.type");
    const type = kits.flatMap((k) => k.devices.flatMap((d) => d.types)).map((t) => mapped(t, sameAsFor(ctx, "device.type"))).find((t) => canon(t) === st.dev.type);
    if (type) base.anyModelOf = (typeQ && staffLabel(typeQ, type)) ?? type;
  }
  if (st.dev.model === undefined) return [base];
  const versions = new Map<string, { make: string; model: string }>();
  for (const k of kits) for (const { d } of matchingDevices(k, st, ctx)) versions.set(`${canon(d.make)}\u0000${canon(d.model)}`, { make: d.make.trim(), model: d.model.trim() });
  if (!versions.size) return [base];
  return [...versions.values()].sort((a, b) => byText(a.model, b.model)).map((device) => ({ ...base, device }));
}

/* ---------------- The five rules ---------------- */

const err = (code: ErrorCode, message: string, screen: QuestionStep | ResultsStep | null = null): ErrorStep => ({ status: "error", code, message, screen });

const listedTypesCache = new WeakMap<FactsList, Set<string>>();
/** Every device type RAM lists a make and model for. */
function listedTypes(facts: FactsList): Set<string> {
  let out = listedTypesCache.get(facts);
  if (!out) listedTypesCache.set(facts, (out = new Set(facts.kits.flatMap((k) => k.devices.flatMap((d) => d.types.map(canon))))));
  return out;
}

const VEHICLE_FACTS: Array<FlowQuestion["uses"]> = ["vehicle.year", "vehicle.make", "vehicle.model"];

/**
 * Device types that get the vehicle's questions instead of make and model on this path, while
 * RAM lists no makes and models for them (as RAM spells them, in small letters). For staff.
 */
export function vehicleInstead(flow: QuestionFlow, path: FlowPath): string[] {
  const type = path.questions.find((q) => q.uses === "device.type");
  if (!type || !path.questions.some((q) => q.uses === "device.make") || !vehicleQuestions(flow, path).length) return [];
  const off = new Set([...type.answers.hidden, ...Object.keys(type.answers.sameAs ?? {})].map(canon));
  return VIA_VEHICLE_TYPES.filter((t) => !off.has(t));
}

/** The vehicle's questions for the Device path, worded as on the Vehicle path. */
function vehicleQuestions(flow: QuestionFlow, path: FlowPath): FlowQuestion[] {
  if (path.questions.some((q) => VEHICLE_FACTS.includes(q.uses))) return [];
  const from = flow.paths.find((p) => VEHICLE_FACTS.every((f) => p.questions.some((q) => q.uses === f)));
  if (!from) return [];
  // Never picked for the shopper: "the only model we have" isn't "your model".
  return VEHICLE_FACTS.map((f) => ({ ...from.questions.find((q) => q.uses === f)!, id: f.replace(".", "_"), shown: true, autoSelect: false, notSure: false }));
}

/** The path's questions with the vehicle's added after the device's. */
function withAdded(path: FlowPath, added: FlowQuestion[]): FlowQuestion[] {
  const afterDevice = path.questions.reduce((at, q, i) => (q.uses.startsWith("device.") ? i + 1 : at), 0);
  return [...path.questions.slice(0, afterDevice), ...added, ...path.questions.slice(afterDevice)];
}

/**
 * The questions of this screen's path in the order they are asked, without the ones staff
 * hid or that their conditions skip for the answers so far (one that isn't decided yet
 * stays): for the shopper's progress bar. The Device path's own vehicle questions (e.g. for a
 * laptop) are in it only for a shopper who gets them.
 */
export function questionOrder(flow: QuestionFlow, screen: QuestionStep | ResultsStep): string[] {
  const path = flow.paths.find((p) => p.id === screen.path);
  if (!path) return [];
  const added = path.questions.some((q) => q.uses === "device.make") ? vehicleQuestions(flow, path) : [];
  const met = new Set([...screen.breadcrumb.map((c) => c.question), ...(screen.status === "question" ? [screen.question.id] : [])]);
  const skipped = new Set(screen.trail.filter((t) => t.byCondition || t.noUse).map((t) => t.question));
  return withAdded(path, added.some((q) => met.has(q.id)) ? added : []).filter((q) => q.shown && !skipped.has(q.id)).map((q) => q.id);
}

/**
 * The kit's places that can still be meant after these answers: in the place the shopper
 * chose (also one staff count as it), or, on the Vehicle path, for their own kind of
 * vehicle, as in the spots offered there. RAM also lists truck kits under Boat and Aircraft.
 */
export function openPlaces(flow: QuestionFlow, screen: ResultsStep, kit: Pick<KitFacts, "locations" | "vehicles">): KitFacts["locations"] {
  const questions = flow.paths.find((p) => p.id === screen.path)?.questions ?? [];
  const where = questions.find((q) => q.uses === "location.area");
  const chosen = screen.breadcrumb.find((c) => c.question === where?.id && c.option !== NOT_SURE)?.option;
  if (chosen !== undefined) {
    const same = new Map(Object.entries(where!.answers.sameAs ?? {}).map(([from, to]) => [canon(from), to]));
    return kit.locations.filter((l) => slug(mapped(l.area, same)) === chosen);
  }
  const vehicles = questions.some((q) => q.uses === "device.make") ? [] : screen.builderAnswers.flatMap((a) => a.vehicle ?? []);
  if (!vehicles.length) return kit.locations;
  const own = new Set(
    kit.vehicles
      .filter((v) => vehicles.some((x) => canon(x.make) === canon(v.make) && canon(x.model) === canon(v.model) && (v.yearFrom ?? x.year) <= x.year && x.year <= (v.yearTo ?? x.year)))
      .map((v) => VEHICLE_AREA[v.kind]),
  );
  return kit.locations.filter((l) => own.has(canon(l.area)));
}

function makeCtx(flow: QuestionFlow, path: FlowPath, facts: FactsList): Ctx {
  const groupOf = new Map<string, string>();
  for (const g of flow.componentGroups) for (const l of g.ramLabels) groupOf.set(l, g.id);
  const deviceMode = path.questions.some((q) => q.uses === "device.make");
  const added = deviceMode ? vehicleQuestions(flow, path) : [];
  const ctx: Ctx = {
    flow,
    path,
    facts,
    deviceMode,
    ownSpots: !deviceMode && path.questions.some((q) => q.uses === "vehicle.year"),
    viaVehicle: new Set(added.length ? VIA_VEHICLE_TYPES.filter((t) => !listedTypes(facts).has(t)) : []),
    vehicleNotAsked: new Set(),
    questions: withAdded(path, added),
    added: new Set(added),
    groupOf,
    same: new Map(
      path.questions.flatMap((q) => (q.uses === OWN ? [] : [[q.uses, new Map(Object.entries(q.answers.sameAs ?? {}).map(([from, to]) => [canon(from), to]))] as const])),
    ),
    noValue: !!path.questions.find((q) => q.uses === "device.type")?.answers.noValueOption,
    typeSig: JSON.stringify([path.questions.find((q) => q.uses === "device.type")?.answers.sameAs ?? {}, !!path.questions.find((q) => q.uses === "device.type")?.answers.noValueOption]),
    hidden: new Map(),
    pinned: new Set((facts.pinnedDevices ?? []).map((d) => deviceKey(d.make, d.model))),
    modelWhenNeeded: new Set(),
    own: new Map(path.questions.flatMap(({ id, own }) => (own ? [[id, new Map(own.answers.map((a) => [a.id, own.detail ? { detail: own.detail, values: new Set(a.keeps.map(canon)) } : null]))]] : []))),
    conditions: new Map(),
    conditionReasons: new Map(),
  };
  const typeQ = path.questions.find((q) => q.uses === "device.type");
  for (const v of typeQ?.answers.vehicleNotAsked ?? []) {
    const t = canon(mapped(v, sameAsFor(ctx, "device.type")));
    if (ctx.viaVehicle.has(t) && viaVehicleKits(t, ctx).free.length) ctx.vehicleNotAsked.add(t);
  }
  for (const t of typeQ?.answers.modelWhenNeeded ?? []) ctx.modelWhenNeeded.add(canon(mapped(t, sameAsFor(ctx, "device.type"))));
  for (const h of facts.deviceHides) {
    if (!h.device) continue;
    const key = deviceKey(h.device.make, h.device.model);
    ctx.hidden.set(key, (ctx.hidden.get(key) ?? new Set()).add(h.kitSku));
  }
  for (const q of path.questions) {
    const c = readyCondition(
      path,
      q,
      (source, answer) => answerKey(source, answer, ctx),
      (source, key) => (source.uses === OWN ? steersOnly(source) || facts.kits.some((k) => keeps(k, ctx.own.get(source.id)!.get(key)!)) : idsFor(source, ctx).has(key)),
    );
    if (c) ctx.conditions.set(q.id, c);
  }
  return ctx;
}

/** A condition's stored answer as the key answers are compared by ("same as" spellings followed). */
function answerKey(q: FlowQuestion, answer: string, ctx: Ctx): string {
  if (q.uses === OWN) return answer;
  const fact = q.uses;
  if (fact === "device.type" && answer === NO_TYPE) return NO_VALUE_KEY;
  if (fact === "component.group" || FACTS[fact].fixedValues) return answer;
  if (fact === "location.spot") {
    const at = answer.indexOf(">");
    const place = mapped(answer.slice(0, at), sameAsFor(ctx, "location.area"));
    return `${canon(place)}>${canon(mapped(answer.slice(at + 1), sameAsFor(ctx, fact)))}`;
  }
  return canon(mapped(answer, sameAsFor(ctx, fact)));
}

/** Answers named in conditions that no kit on offer has now: RAM stopped listing them, or nothing with them is sold. */
export function goneFromConditions(flow: QuestionFlow, pathId: string, facts: FactsList): Map<string, Array<{ question: string; answer: string }>> {
  const out = new Map<string, Array<{ question: string; answer: string }>>();
  const path = flow.paths.find((p) => p.id === pathId);
  if (!path) return out;
  for (const [id, c] of makeCtx(flow, path, facts).conditions) {
    const gone = c.lines.flat().flatMap((p) => p.gone.map((answer) => ({ question: p.question, answer })));
    if (gone.length) out.set(id, gone);
  }
  return out;
}

/* ---------------- Every answer of one question (admin screen 9) ---------------- */

export interface AnswerFacts {
  /** The id shoppers' answers use */
  id: string;
  /** The value as RAM gives it: what staff wording, pins and hides are keyed by */
  ramValue: string;
  /** RAM's spelling */
  display: string;
  /** What shoppers read (staff wording, else RAM's spelling) */
  label: string;
  /** Kits (or parts) this answer leads to on its own, counted exactly as for shoppers (hides ignored) */
  kits: number;
  skus: string[];
  /** Where it belongs: a model's makes, a spot's places */
  context: string[];
  /** The "type not given by RAM" answer */
  noValue: boolean;
}

/**
 * Every answer a question can have when nothing else is answered yet, with
 * its kit count, and which answers each kit has (for "only here" counts).
 * Uses the same values and counting as the shopper questions. Null when the
 * path or question doesn't exist.
 */
export function allAnswers(
  flow: QuestionFlow,
  pathId: string,
  questionId: string,
  facts: FactsList,
): { answers: AnswerFacts[]; keysBySku: Map<string, string[]>; items: number; idOf: Map<string, string> } | null {
  const path = flow.paths.find((p) => p.id === pathId);
  const q = path?.questions.find((x) => x.id === questionId);
  if (!path || !q) return null;
  const ctx = makeCtx(flow, path, facts);
  const fact = q.uses;
  const items: Item[] = fact.startsWith("component.") ? facts.components : facts.kits;
  const empty: State = { dev: {}, vehicle: {}, component: {} };
  const groups = new Map<string, { v: Value; items: Item[]; displays: string[]; context: Set<string> }>();
  const keysBySku = new Map<string, string[]>();
  const contextOf = (v: Value, it: Item): string | null => {
    if (fact === "location.spot") return v.area ?? null;
    if (fact === "device.model" && isKit(it)) return it.devices.find((d) => canon(d.make) === v.scope)?.make.trim() ?? null;
    if (fact === "vehicle.model" && isKit(it)) return it.vehicles.find((x) => canon(x.make) === v.scope)?.make.trim() ?? null;
    return null;
  };
  for (const it of items) {
    const keys: string[] = [];
    for (const v of valuesOf(q, it, empty, ctx, true)) {
      if (keys.includes(v.key)) continue;
      keys.push(v.key);
      const g = groups.get(v.key) ?? { v, items: [], displays: [], context: new Set<string>() };
      g.items.push(it);
      g.displays.push(v.display);
      const c = contextOf(v, it);
      if (c) g.context.add(c);
      groups.set(v.key, g);
    }
    keysBySku.set(it.sku, keys);
  }
  // "All Kenworth Trucks": counted under every model of that make, never listed itself when models exist.
  if (fact === "vehicle.model") {
    for (const [key, g] of [...groups]) {
      if (!key.startsWith("*")) continue;
      const models = [...groups.keys()].filter((k) => !k.startsWith("*") && groups.get(k)!.v.scope === g.v.scope);
      if (!models.length) continue;
      for (const m of models) for (const it of g.items) if (!groups.get(m)!.items.includes(it)) groups.get(m)!.items.push(it);
      for (const it of g.items) keysBySku.set(it.sku, [...new Set([...(keysBySku.get(it.sku) ?? []).filter((k) => k !== key), ...models])]);
      groups.delete(key);
    }
  }
  const ids = idsFor(q, ctx);
  const answers: AnswerFacts[] = [];
  for (const [key, g] of groups) {
    const tally = new Map<string, number>();
    for (const d of g.displays) tally.set(d, (tally.get(d) ?? 0) + 1);
    const display = [...tally.entries()].sort((a, b) => b[1] - a[1] || byText(a[0], b[0]))[0][0];
    const noValue = key === NO_VALUE_KEY;
    const ramValue = noValue ? NO_VALUE_KEY : g.v.staffKey;
    const next = apply(empty, q, { key }, ctx);
    const leadsTo = g.items.filter((it) => matches(it, next, ctx));
    answers.push({
      id: ids.get(key) ?? slug(key),
      ramValue: noValue ? "" : ramValue,
      display: noValue ? "" : display,
      label: noValue ? (q.answers.noValueOption?.en ?? "") : (staffLabel(q, ramValue) ?? display),
      kits: leadsTo.length,
      skus: leadsTo.map((i) => i.sku).sort(),
      context: [...g.context].sort(byText),
      noValue,
    });
  }
  const idOf = new Map<string, string>();
  for (const [key] of groups) idOf.set(key, ids.get(key) ?? slug(key));
  return { answers, keysBySku, items: items.length, idOf };
}

export function nextStep(input: StepInput): StepResult {
  const path = input.flow.paths.find((p) => p.id === input.path);
  if (!path || !input.enabledPaths.includes(input.path)) {
    return err("path_not_available", `The "${input.path}" path isn't available.`);
  }
  if (input.chosen.length > MAX_ANSWERS) return err("too_many_answers", `At most ${MAX_ANSWERS} answers can be sent.`);

  const ctx = makeCtx(input.flow, path, input.facts);

  const componentPath = path.questions.some((q) => q.uses.startsWith("component."));
  let items: Item[] = componentPath ? [...input.facts.components] : [...input.facts.kits];
  let st: State = { dev: {}, vehicle: {}, component: {} };
  const breadcrumb: Crumb[] = [];
  const trail: TrailStep[] = [];
  const stopAt = input.flow.settings.stopAtKits;
  /** The answers, without the ones a condition made unnecessary (see leaveOut). */
  let chosen = input.chosen;
  const unused: NonNullable<StepBase["unused"]> = [];
  let used = 0;

  const finish = <T extends QuestionStep | ResultsStep>(step: Omit<T, keyof StepBase>): T =>
    ({
      ...step,
      path: path.id,
      breadcrumb,
      trail,
      kitsLeft: items.length,
      kitSkus: items.map((i) => i.sku).sort(),
      back: chosen.length ? chosen.slice(0, -1) : null,
      ...(unused.length ? { unused } : {}),
      builderAnswers: toBuilderAnswers(st, items, ctx),
    }) as T;

  /** The screen for the answers before index i, for "no longer available" errors. */
  const screenBefore = (i: number) => {
    const s = nextStep({ ...input, chosen: chosen.slice(0, i) });
    if (s.status === "error") return null;
    return unused.length ? { ...s, unused } : s;
  };

  /**
   * A staff condition skips this question: an answer to it (an older link, or an earlier
   * answer that was changed since) is left out, wherever it stands, and the rest still count.
   */
  const leaveOut = (q: { question: string; title: string }) => {
    const mine = chosen.slice(used).filter((c) => c.question === q.question);
    if (!mine.length) return;
    unused.push(...mine.map((c) => ({ question: q.question, title: q.title, option: c.option })));
    chosen = chosen.filter((c, i) => i < used || c.question !== q.question);
  };

  const onPath = new Map(ctx.questions.map((q) => [q.id, q]));
  const gone = new Set<ChosenAnswer>();
  for (const c of input.chosen) {
    if (typeof c?.question !== "string" || typeof c?.option !== "string") return err("invalid_answer", "An answer isn't in the right format.");
    // Staff's own question, removed or hidden since this link was made: the other answers still count.
    if (OWN_ID_RE.test(c.question) && !onPath.get(c.question)?.shown) gone.add(c);
    else if (!onPath.has(c.question)) return err("unknown_question", `"${c.question}" isn't a question on the ${path.label.en} path.`);
  }

  if (gone.size) {
    unused.push(...[...gone].map((c) => ({ question: c.question, title: "", option: c.option })));
    chosen = chosen.filter((c) => !gone.has(c));
  }

  const questions = ctx.questions;
  /** The questions still to come, for the trail (the added vehicle ones only when they apply). */
  const rest = (from: number) => questions.slice(from).filter((q) => applies(q, st, ctx));
  let qi = 0;
  for (;;) {
    const a = advance(questions, qi, items, st, ctx, stopAt);
    // Questions passed without asking: an answer sent for one of them no longer applies.
    for (const ev of a.passed) {
      if (ev.byCondition) leaveOut(ev);
      // Its answer never touched the kits, so nothing is lost and there is nothing to tell the shopper.
      else if (ev.outcome === "skipped" && steersOnly(onPath.get(ev.question)!)) leaveOut({ question: ev.question, title: "" });
      else if (ev.outcome !== "hidden" && used < chosen.length && chosen[used].question === ev.question) {
        return err("answer_no_longer_available", ev.outcome === "skipped" ? `"${ev.title}" is no longer asked for these answers.` : `"${ev.title}" is now answered automatically.`, screenBefore(used));
      }
      trail.push(ev);
      if (ev.outcome === "automatic") breadcrumb.push(ev.crumb!);
    }
    for (const ev of a.passed) delete (ev as { crumb?: Crumb }).crumb;
    items = a.items;
    st = a.st;

    if (a.kind === "stop") {
      // Rule 5: stop early.
      for (const r of rest(a.qi)) {
        if (r.shown && skippedByCondition(r, a.st, ctx)) {
          trail.push({ question: r.id, title: r.title.en, outcome: "skipped", reason: conditionReason(r, ctx), byCondition: true, kitsBefore: items.length });
          leaveOut({ question: r.id, title: r.title.en });
          continue;
        }
        if (steersOnly(r)) leaveOut({ question: r.id, title: "" });
        trail.push({ question: r.id, title: r.title.en, outcome: r.shown ? "not_reached" : "hidden", reason: r.shown ? "The questions stopped earlier." : "Hidden on the Question flow screen." });
      }
      if (used < chosen.length) {
        return err("answer_no_longer_available", "Some answers no longer apply: the list was shortened.", screenBefore(used));
      }
      return finish<ResultsStep>({ status: "results", reason: a.reason, ...keptBy(st) });
    }
    if (a.kind === "end") break;

    // Rules 2 and 3: ask it.
    const q = a.q;
    const title = q.title.en;
    const offered = a.offered;
    const kitsBefore = items.length;
    const answer = chosen[used];
    if (!answer) {
      trail.push({ question: q.id, title, outcome: "asked", options: publicOptions(q, offered), kitsBefore });
      for (const r of rest(a.qi + 1)) {
        // Decided already, whatever the answer to this one: the progress bar leaves it out.
        if (r.shown && skippedByCondition(r, st, ctx)) {
          trail.push({ question: r.id, title: r.title.en, outcome: "skipped", reason: conditionReason(r, ctx), byCondition: true });
          continue;
        }
        if (r.shown && steersOnly(r) && !steers(questions, questions.indexOf(r), a.qi, items, st, ctx)) {
          trail.push({ question: r.id, title: r.title.en, outcome: "skipped", reason: NO_USE, noUse: true });
          continue;
        }
        trail.push({ question: r.id, title: r.title.en, outcome: r.shown ? "not_reached" : "hidden", reason: r.shown ? "Waiting for the answer above." : "Hidden on the Question flow screen." });
      }
      return finish<QuestionStep>({
        status: "question",
        question: { id: q.id, title, help: q.help?.en?.trim() || null, options: publicOptions(q, offered), ...(steersOnly(q) && { steers: true as const }) },
      });
    }
    if (answer.question !== q.id) {
      return err("answer_no_longer_available", `The answers don't follow the questions any more ("${title}" comes next).`, screenBefore(used));
    }
    const chosenOpt = offered.find((o) => o.id === answer.option);
    if (!chosenOpt) {
      const known = answer.option === NOT_SURE || answer.option === NO_TYPE || [...idsFor(q, ctx).values()].includes(answer.option);
      return known
        ? err("answer_no_longer_available", `"${answer.option}" is no longer an answer to "${title}".`, screenBefore(used))
        : err("invalid_answer", `"${answer.option}" isn't an answer to "${title}".`, screenBefore(used));
    }
    if (!chosenOpt.kits) return err("answer_no_longer_available", `No kits are left for "${chosenOpt.label}".`, screenBefore(used));
    used++;
    st = apply(st, q, chosenOpt, ctx);
    items = chosenOpt.items.filter((it) => matches(it, st, ctx));
    breadcrumb.push({ question: q.id, questionTitle: title, option: chosenOpt.id, label: chosenOpt.label, automatic: false });
    trail.push({ question: q.id, title, outcome: "asked", answer: chosenOpt.label, options: publicOptions(q, offered), kitsBefore });
    qi = a.qi + 1;
  }

  if (used < chosen.length) {
    return err("answer_no_longer_available", "Some answers no longer apply.", screenBefore(used));
  }
  return finish<ResultsStep>({ status: "results", reason: "Every question has been answered.", ...keptBy(st) });
}

/* ---------------- The rules between two asked questions (shared by shoppers and the dead-end walk) ---------------- */

type Passed = TrailStep & { crumb?: Crumb };
type Advanced =
  | { kind: "ask"; qi: number; q: FlowQuestion; offered: BuiltOption[]; passed: Passed[]; items: Item[]; st: State }
  | { kind: "stop"; qi: number; reason: string; passed: Passed[]; items: Item[]; st: State }
  | { kind: "end"; passed: Passed[]; items: Item[]; st: State };

/** The vehicle questions added to the Device path are asked only after a type such as Laptop. */
const applies = (q: FlowQuestion, st: State, ctx: Ctx) => !ctx.added.has(q) || st.vehicleDeviceType !== undefined;

function conditionReason(q: FlowQuestion, ctx: Ctx): string {
  if (ctx.added.has(q)) return "Your choice: the vehicle isn't asked for this device type. Only kits for no certain vehicle are left.";
  let text = ctx.conditionReasons.get(q.id);
  if (!text) ctx.conditionReasons.set(q.id, (text = `Your condition: ${conditionText(ctx.flow, ctx.path, q)}.`));
  return text;
}

function skippedByCondition(q: FlowQuestion, st: State, ctx: Ctx): boolean {
  if (ctx.added.has(q)) return st.vehicleDeviceType !== undefined && ctx.vehicleNotAsked.has(st.vehicleDeviceType);
  const c = ctx.conditions.get(q.id);
  return !!c && skipsNow(c, st.answered ?? {});
}

const NO_USE = "No question that can still come depends on the answer, so asking would change nothing.";

/**
 * Can the answer to this question, which narrows nothing, still change what comes? Only when a
 * later question's condition looks at it, isn't decided yet, and that question could be asked.
 * `openFrom`: questions before this one are done (answered, or passed for good).
 * Judged on the kits left now: later there can only be fewer, so a "no" stays a "no".
 */
function steers(questions: FlowQuestion[], qi: number, openFrom: number, items: Item[], st: State, ctx: Ctx): boolean {
  const q = questions[qi];
  const answers = q.own!.answers.map((a) => a.id);
  const open = (id: string) => questions.findIndex((x) => x.id === id) >= openFrom;
  const offer = (r: FlowQuestion) => {
    const built = buildOptions(r, items, st, ctx);
    return { anyValue: built.anyValue, offered: [...built.options, ...(built.notSure ? [built.notSure] : [])] };
  };
  const known = new Map<string, Set<string>>();
  const can = (id: string, answer: string) => {
    if (!known.has(id)) known.set(id, new Set(offer(questions.find((x) => x.id === id)!).offered.map((o) => o.key)));
    return known.get(id)!.has(answer);
  };
  return questions.slice(qi + 1).some((r, i) => {
    const c = ctx.conditions.get(r.id);
    if (!r.shown || !c || !applies(r, st, ctx) || !answerMatters(c, st.answered ?? {}, q.id, answers, open, can)) return false;
    if (steersOnly(r)) return steers(questions, qi + 1 + i, openFrom, items, st, ctx);
    if (r.uses === "drilling" && drillingMatters(items)) return true;
    const { anyValue, offered } = offer(r);
    if (!anyValue || !offered.length) return false;
    if (offered.some((o) => o.kits !== items.length)) return true;
    // Every answer leaves the same kits. Skipped then, as in advance(), unless later lists depend on it.
    if (offered.length > 1) return CHAIN_FACTS.has(r.uses);
    // Its only answer is selected by itself. That can still count: in a condition, or a place when staff hid others (only its own spots are offered).
    return (!r.autoSelect || (r.uses === "location.area" && r.answers.hidden.length > 0) || [...ctx.conditions.values()].some((x) => x.lines.flat().some((p) => p.question === r.id)));
  });
}

/**
 * From question qi on: pass hidden questions, stop early (rule 5), skip
 * questions nobody has information for or that change nothing (rule 4), and
 * select single answers automatically (rule 4), until a question must be
 * asked, the questions stop, or they run out.
 */
function advance(questions: FlowQuestion[], from: number, items: Item[], st: State, ctx: Ctx, stopAt: number): Advanced {
  const passed: Passed[] = [];
  let modelSkip = "Every model of this device type gets the same kits.";
  for (let qi = from; qi < questions.length; qi++) {
    const q = questions[qi];
    const title = q.title.en;

    if (!applies(q, st, ctx)) continue;
    if (!q.shown) {
      passed.push({ question: q.id, title, outcome: "hidden", reason: "Hidden on the Question flow screen." });
      continue;
    }

    // Staff conditions, before rule 5: skipped with few kits left too.
    if (skippedByCondition(q, st, ctx)) {
      passed.push({ question: q.id, title, outcome: "skipped", reason: conditionReason(q, ctx), byCondition: true, kitsBefore: items.length });
      continue;
    }

    // Rule 5: stop early.
    // Not before drilling, while it matters; and not halfway through the
    // vehicle or the device, where the kits left could be for another make or model.
    // Nor on a question that comes before the vehicle ones added after Laptop.
    const vehicleToCome = questions.slice(qi).some((x) => ctx.added.has(x) && applies(x, st, ctx) && !skippedByCondition(x, st, ctx));
    const asksDrilling = (x: FlowQuestion) => x.shown && x.uses === "drilling" && !skippedByCondition(x, st, ctx);
    if (items.length === 0 || (stopAt > 0 && items.length <= stopAt && !vehicleToCome && ![...VEHICLE_FACTS, "device.make", "device.model"].includes(q.uses))) {
      const left = `Only ${items.length} kit${items.length === 1 ? " is" : "s are"} left (stop at ${stopAt} or fewer)`;
      const drilling = drillingMatters(items) && questions.slice(qi).some(asksDrilling);
      if (!drilling) return { kind: "stop", qi, reason: items.length === 0 ? "No kits are left." : `${left}.`, passed, items, st };
      if (!asksDrilling(q)) {
        passed.push({ question: q.id, title, outcome: "skipped", reason: `${left}, so only drilling is still asked.`, kitsBefore: items.length });
        continue;
      }
    }

    const kitsBefore = items.length;
    // The make decides for both: once it's asked, so is the model.
    if (q.uses === "device.make" && st.dev.type !== undefined && ctx.modelWhenNeeded.has(st.dev.type)) {
      const { models, changes } = modelChoice(items, st.dev.type, ctx);
      if (!changes) st = { ...st, anyModel: true };
      if (!changes) modelSkip = `All ${models} models get the same ${items.length} kit${items.length === 1 ? "" : "s"}, so make and model aren't asked for this device type.`;
    }
    if (st.anyModel && (q.uses === "device.make" || q.uses === "device.model")) {
      passed.push({ question: q.id, title, outcome: "skipped", reason: modelSkip, kitsBefore });
      continue;
    }

    // One that only steers: rule 4 in its own way. It never changes the kits, only what is asked next.
    if (steersOnly(q) && !steers(questions, qi, qi, items, st, ctx)) {
      passed.push({ question: q.id, title, outcome: "skipped", reason: NO_USE, noUse: true, kitsBefore });
      continue;
    }

    const built = buildOptions(q, items, st, ctx);
    const offered = [...built.options, ...(built.notSure ? [built.notSure] : [])];

    // Rule 4: skip a question nobody has information for, or that changes nothing.
    let skipReason: string | null = null;
    if (!built.anyValue) {
      skipReason =
        items.length === 1
          ? `The kit left doesn't have "${ruleOf(q).name}" in RAM's data.`
          : `None of the ${items.length} kits left has "${ruleOf(q).name}" in RAM's data.`;
      if (q.uses === OWN) skipReason = `None of its answers keeps any of the ${items.length} kit${items.length === 1 ? "" : "s"} left.`;
    } else if (offered.length === 0) skipReason = ALL_HIDDEN;
    else if (!CHAIN_FACTS.has(q.uses) && !steersOnly(q) && offered.length > 1 && offered.every((o) => o.kits === items.length)) {
      skipReason = `Every answer leaves the same ${items.length} kits, so asking wouldn't change anything.`;
    }
    if (skipReason) {
      passed.push({ question: q.id, title, outcome: "skipped", reason: skipReason, kitsBefore });
      continue;
    }

    // Rule 4: only one answer possible → select it automatically.
    if (offered.length === 1 && q.autoSelect && q.uses !== "vehicle.model") {
      const o = offered[0];
      const reason =
        o.kits === items.length
          ? `Only one answer is possible: "${o.label}" (all ${items.length} kits).`
          : `Only one answer has kits: "${o.label}" (${o.kits} of ${items.length} kits).`;
      const picture = staffPicture(q, o);
      st = apply(st, q, o, ctx);
      items = o.items.filter((it) => matches(it, st, ctx));
      passed.push({
        question: q.id,
        title,
        outcome: "automatic",
        reason,
        answer: o.label,
        options: publicOptions(q, offered),
        kitsBefore,
        crumb: { question: q.id, questionTitle: title, option: o.id, label: o.label, automatic: true, ...(picture && { picture }) },
      });
      continue;
    }

    return { kind: "ask", qi, q, offered, passed, items, st };
  }
  return { kind: "end", passed, items, st };
}

/** The skip reason when every answer with kits is hidden (the live flow's safety net). */
const ALL_HIDDEN = "Every answer is hidden on the Question flow screen.";

const publicOptions = (q: FlowQuestion, offered: BuiltOption[]): StepOption[] =>
  offered.map((o) => {
    const picture = staffPicture(q, o);
    return { id: o.id, label: o.label, kits: o.kits, ...(picture && { picture }) };
  });

/* ---------------- Walking every answer (the dead-end check) ---------------- */

export interface WalkEvents {
  /** A question shoppers are asked. `trail` is the answers that lead there ("Make: Apple"). */
  screen?(e: { question: string; title: string; options: number; kits: number; trail: string[] }): void;
  /** Where the questions end: the kits (or parts) shoppers would see */
  results?(e: { skus: string[]; trail: string[]; notAsked: string[] }): void;
  /** A question a staff condition skips */
  condition?(e: { question: string; kits: number; trail: string[] }): void;
  /** A question answered automatically */
  automatic?(e: { question: string }): void;
  /** A question passed by the live flow's safety net: kits are left, but every answer with kits is hidden */
  allHidden?(e: { question: string; title: string; kits: number; trail: string[] }): void;
}

export interface WalkSummary {
  screens: number;
  results: number;
  /** Stopped at maxScreens before every answer was tried */
  truncated: boolean;
}

/**
 * Try every answer of every screen on one path (answers that can only lead to the same screens once), with the same rules shoppers
 * get (each screen continues from the one before instead of starting over).
 * Null when the path doesn't exist.
 */
export function walkFlow(flow: QuestionFlow, pathId: string, facts: FactsList, events: WalkEvents, maxScreens = 2_000_000): WalkSummary | null {
  const path = flow.paths.find((p) => p.id === pathId);
  if (!path) return null;
  const ctx = makeCtx(flow, path, facts);
  const componentPath = path.questions.some((q) => q.uses.startsWith("component."));
  const stopAt = flow.settings.stopAtKits;
  const conditions = [...ctx.conditions.values()];
  const trail: string[] = [];
  /** Hidden, or skipped by a condition, on the way here (only for what results() reports) */
  const notAsked: string[] = [];
  const sum: WalkSummary = { screens: 0, results: 0, truncated: false };

  const go = (qi: number, items: Item[], st: State) => {
    if (sum.screens >= maxScreens) {
      sum.truncated = true;
      return;
    }
    const a = advance(ctx.questions, qi, items, st, ctx, stopAt);
    let pushed = 0;
    const before = notAsked.length;
    for (const ev of a.passed) {
      if (ev.outcome === "hidden" || ev.byCondition) notAsked.push(ev.question);
      if (ev.byCondition) events.condition?.({ question: ev.question, kits: ev.kitsBefore ?? 0, trail: [...trail] });
      if (ev.outcome === "automatic") events.automatic?.({ question: ev.question });
      if (ev.outcome === "skipped" && ev.reason === ALL_HIDDEN) events.allHidden?.({ question: ev.question, title: ev.title, kits: ev.kitsBefore ?? 0, trail: [...trail] });
      if (ev.outcome === "automatic") {
        trail.push(`${ev.title}: ${ev.answer}`);
        pushed++;
      }
    }
    // Stopped with few kits left: drilling would still have been asked, if it weren't hidden or skipped by its condition.
    if (a.kind === "stop" && drillingMatters(a.items)) {
      const d = ctx.questions.slice(a.qi).find((q) => q.uses === "drilling");
      if (d) notAsked.push(d.id);
      if (d?.shown) events.condition?.({ question: d.id, kits: a.items.length, trail: [...trail] });
    }
    if (a.kind === "ask") {
      sum.screens++;
      events.screen?.({ question: a.q.id, title: a.q.title.en, options: a.offered.filter((o) => o.kits > 0).length, kits: a.items.length, trail: [...trail] });
      const tried = new Set<string>();
      for (const o of a.offered.filter((x) => x.kits > 0)) {
        // Answers that keep every kit and mean the same to every condition lead to the same screens: one of them is enough.
        if (steersOnly(a.q)) {
          const sign = answerSign(conditions, a.q.id, o.key);
          if (tried.has(sign)) continue;
          tried.add(sign);
        }
        const st2 = apply(a.st, a.q, o, ctx);
        trail.push(`${a.q.title.en}: ${o.label}`);
        go(a.qi + 1, o.items.filter((it) => matches(it, st2, ctx)), st2);
        trail.pop();
        if (sum.truncated) break;
      }
    } else {
      sum.results++;
      events.results?.({ skus: a.items.map((i) => i.sku), trail: [...trail], notAsked: [...notAsked] });
    }
    trail.length -= pushed;
    notAsked.length = before;
  };
  go(0, componentPath ? [...facts.components] : [...facts.kits], { dev: {}, vehicle: {}, component: {} });
  return sum;
}
