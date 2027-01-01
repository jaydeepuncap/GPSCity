// P8: what a shopper sees, shared by the Kit tester (question by question) and
// the storefront door (routes/proxy.ts), so the two can never disagree.
//
// stepResults(): the kits a finished question walk leads to, best first (moved
// here unchanged from routes/tester.ts).
// toShopperStep(): copies ONLY the fields a shopper may see (a safe-fields
// list, so a field added to the engine later can't reach shoppers by
// accident). Never sent: prices or any ranking fact, staff pins/hides and why,
// rejected kits, the trail (it names questions staff hid), RAM's raw data
// behind a reason, the Builder's internal answers, engine notes.

import { runBuilder, runSwap } from "./engine-data";
import { withSections, type Section } from "./kit-sections";
import { canSeparate } from "./separate-parts";
import { storeProducts, type StoreProduct } from "./store-products";
import type { Audience } from "../../engine/assemble";
import type { SwapResult } from "../../engine/swap";
import type { ComponentFacts, FactsList, KitFacts } from "../../engine/questions/facts";
import { NOT_SURE, ruleOf, type QuestionFlow } from "../../engine/questions/flow";
import { openPlaces, questionOrder } from "../../engine/questions/next-step";
import type { ChosenAnswer, Crumb, QuestionStep, ResultsStep, StepResult } from "../../engine/questions/next-step";
import type { Answers, Candidate, CandidateSource, NearDuplicate, OptionLabel, Reason, Role } from "../../engine/types";

export interface StepKits {
  ranked: Candidate[];
  duplicates: NearDuplicate[];
  notes: string[];
}

/**
 * At the end of the questions: what a shopper gets, limited to the kits the
 * questions ended with, best first. The Component path ends with loose parts:
 * they are listed as they are (decision D7).
 */
export async function stepResults(
  db: D1Database,
  shopId: string | null,
  step: StepResult,
  path: string,
  facts: FactsList,
): Promise<{ results: StepKits | null; parts: ComponentFacts[] | null; foundWith: Map<string, Answers> }> {
  const foundWith = new Map<string, Answers>();
  if (step.status !== "results") return { results: null, parts: null, foundWith };
  const left = new Set(step.kitSkus);
  if (path === "component") return { results: null, parts: facts.components.filter((p) => left.has(p.sku)), foundWith };
  const ranked = new Map<string, Candidate>();
  const duplicates = new Map<string, NearDuplicate>();
  const notes = new Set<string>();
  for (const answers of step.builderAnswers) {
    // The questions end with RAM's own kits. One put together from parts could push its
    // near-copy out of the list, and then not be shown itself.
    const r = await runBuilder(db, shopId, answers, "shopper", {
      ramKitsOnly: true,
      // The questions can know more than the answers say (any model of a type, staff's own questions):
      // a kit they ruled out must not push out its near-copy that they kept.
      onlyKits: left,
    });
    for (const k of r.ranked) if (left.has(k.sku) && !ranked.has(k.sku)) (ranked.set(k.sku, k), foundWith.set(k.sku, answers));
    for (const d of r.duplicates) if (left.has(d.sku) && !duplicates.has(d.sku)) duplicates.set(d.sku, d);
    for (const n of r.notes) notes.add(n);
  }
  return { results: { ranked: [...ranked.values()], duplicates: [...duplicates.values()], notes: [...notes] }, parts: null, foundWith };
}

/* ---------------- The shopper's answer: safe fields only ---------------- */

export const SHOPPER_MAX_KITS = 3;
const OPTION_LABELS: OptionLabel[] = ["Best Option", "Option 2", "Option 3"];
export const NO_KIT_MESSAGE = "We couldn't find a kit we sell that fits these answers. Please contact us and we'll help.";

export interface ShopperKit {
  rank: number;
  label: OptionLabel;
  sku: string;
  /** GPS City's own product name when it sells the kit as one product (and the name says which one), else RAM's */
  title: string;
  /** "kit": sold as one product; "parts": one cart line per part; "assembled": put together from parts */
  soldAs: "kit" | "parts" | "assembled";
  /** The kit's own product on the store, when it is sold as one product */
  handle: string | null;
  image: string | null;
  /**
   * In the order they are shown: what the shopper buys, so a small kit sold as one
   * product is one part. For a kit sold as one product: what is in it. Empty when RAM lists no parts.
   */
  parts: ShopperPart[];
  /** The shopper may leave parts out. False: only sold whole (one product, and its parts can't be sold separately). */
  separate: boolean;
  /** What goes in the cart (prices come from Shopify on the storefront) */
  lines: Array<{ sku: string; variantId: string }>;
  /** e.g. "Special order" */
  labels: string[];
  whyItFits: string[];
  /** Only when true: the shopper was never asked about drilling, and this kit may need it. Shown on the kit and its parts list. */
  mayNeedDrilling?: true;
}

export interface ShopperPart {
  /** RAM's part number */
  sku: string;
  /** GPS City's own product name when it sells the part (and the name says which one), else RAM's */
  title: string | null;
  roles: Role[];
  section: Section;
  /** Its product on the store; null when GPS City doesn't sell it on its own */
  handle: string | null;
  image: string | null;
  /** The variant to buy it on its own; null when that isn't possible */
  variantId: string | null;
  labels: string[];
}

interface ShopperBase {
  path: string;
  /** This path's questions in staff's order, without the ones staff hid: for the progress bar */
  order: string[];
  /** The short names of staff's own questions among them: the page only knows the Builder's. Absent when there are none. */
  names?: Record<string, string>;
  breadcrumb: Array<{ question: string; questionTitle: string; option: string; label: string; automatic: boolean; image?: string }>;
  /** The answers for "Go Back"; null on the first question */
  back: ChosenAnswer[] | null;
  /** Answers that were sent but aren't asked any more (a staff condition, or a question staff removed): the page drops them, and names the ones with a title */
  unused?: Array<{ question: string; questionTitle: string }>;
}
export interface ShopperQuestion extends ShopperBase {
  status: "question";
  question: { id: string; title: string; help: string | null; options: ShopperOption[] };
}
export interface ShopperOption {
  id: string;
  label: string;
  /** Only when "show counts" is on */
  kits?: number;
  /** false: no kit for this answer ("No drilling", which is always shown); the page explains instead of asking */
  hasKits?: false;
  /** The picture staff chose on Question flow (published list only); without one the page shows its own drawing */
  image?: string;
}
export interface ShopperResults extends ShopperBase {
  status: "results";
  /** Up to three, best first. Fewer than three is a correct answer. */
  kits: ShopperKit[];
  /** Plain message when there are no kits; null otherwise */
  noKit: string | null;
}
export interface ShopperError {
  status: "error";
  code: string;
  message: string;
  /** The last screen that still works, so a shopper is never stuck */
  screen: ShopperQuestion | ShopperResults | null;
}
export type ShopperStep = ShopperQuestion | ShopperResults | ShopperError;

const SOLD_AS: Record<CandidateSource, ShopperKit["soldAs"]> = { sold_as_kit: "kit", sold_as_parts: "parts", assembled: "assembled" };

/** The reasons that say why a kit fits. Others are about how GPS City sells it, or for staff. */
const ABOUT_FIT = new Set(["device", "vehicle", "location"]);
/** Where a value came from: for staff only. */
const FOR_STAFF = / \((?:taken from its (?:holder|parts)|staff correction)\)/g;

/**
 * "Why this fits", in words for shoppers. Drilling is always said, also when the
 * shopper wasn't sure: that is the difference between the kits they then see.
 */
export function shopperReasons(reasons: Reason[], noDrilling: boolean | undefined): string[] {
  const fits = reasons.filter((r) => ABOUT_FIT.has(r.rule) && r.text !== "No device chosen.").map((r) => r.text.replace(FOR_STAFF, ""));
  if (noDrilling === undefined) return fits;
  return [...fits, noDrilling ? "No drilling needed." : "Drilling may be needed."];
}

const MAX_PLACES = 5;
/**
 * What the shopper must still be told about a kit, because it was never asked.
 * Drilling: nobody asked (skipped, hidden, or one answer for all kits), and RAM doesn't
 * say it goes on without. Places: staff skip or hide that question, so the kits can be for
 * different ones.
 */
export function notAsked(flow: QuestionFlow, step: ResultsStep, kit: Pick<KitFacts, "noDrilling" | "locations" | "vehicles"> | undefined): { mayNeedDrilling: boolean; places: string | null } {
  const questions = flow.paths.find((p) => p.id === step.path)?.questions ?? [];
  const idOf = (uses: string) => questions.find((q) => q.uses === uses)?.id;
  const drilling = idOf("drilling");
  const asked = step.breadcrumb.some((c) => c.question === drilling && !c.automatic);
  const byStaff = (id: string | undefined) => step.trail.some((t) => t.question === id && (t.byCondition || t.outcome === "hidden"));
  const spot = idOf("location.spot");
  let places: string[] = [];
  if (!step.breadcrumb.some((c) => c.question === spot) && (byStaff(spot) || byStaff(idOf("location.area")))) {
    // The place they chose is said already ("Mounts on Boat."): only its spots add something.
    const where = step.builderAnswers.some((a) => a.location);
    const known = (kit ? openPlaces(flow, step, kit) : []).filter((l) => l.spot || !where);
    places = [...new Set(known.map((l) => (l.spot ? `${l.area} › ${l.spot}` : l.area)))];
  }
  const more = places.length - MAX_PLACES;
  return {
    mayNeedDrilling: !asked && !kit?.noDrilling,
    places: places.length ? `Where it mounts: ${places.slice(0, MAX_PLACES).join(", ")}${more > 0 ? ` and ${more} more` : ""}.` : null,
  };
}

/** The parts as the shopper buys them. */
function boughtParts(c: Candidate) {
  if (c.source === "sold_as_kit") return c.parts;
  return c.lines.map(({ sku }) => {
    const small = c.assemblies?.find((one) => one.sku === sku);
    if (small) return { sku, title: small.title, roles: [...new Set(small.parts.flatMap((p) => p.roles))], madeOf: small.parts };
    return c.parts.find((p) => p.sku === sku) ?? { sku, title: null, roles: [] };
  });
}

export function toShopperKit(c: Candidate, i: number, store: Map<string, StoreProduct>, about?: Pick<KitFacts, "noDrilling" | "devices" | "deviceTypes">, hideSpecialOrder = false): ShopperKit {
  const own = c.source === "sold_as_kit" ? store.get(c.sku) : undefined;
  const canBuy = (one?: StoreProduct) => Boolean(one?.variantId) && !(hideSpecialOrder && one?.labels.includes("Special order"));
  const sold = c.parts.map((p) => ({ ...p, sold: canBuy(store.get(p.sku)) }));
  const forDevice = Boolean(about?.devices.length || about?.deviceTypes.length);
  return {
    rank: i + 1,
    label: OPTION_LABELS[i],
    sku: c.sku,
    title: own?.title ?? c.title,
    soldAs: SOLD_AS[c.source],
    handle: own?.handle ?? null,
    image: own?.image ?? null,
    // Sections first: they go by RAM's own names.
    parts: withSections(boughtParts(c), c.facts.isPoleKit).map((p) => {
      const sold = store.get(p.sku);
      return {
        sku: p.sku,
        title: sold?.title ?? p.title,
        roles: [...p.roles],
        section: p.section,
        handle: sold?.handle ?? null,
        image: sold?.image ?? null,
        variantId: sold?.variantId ?? null,
        labels: [...(sold?.labels ?? [])],
      };
    }),
    separate: c.source !== "sold_as_kit" || canSeparate({ title: c.title, poleKit: c.facts.isPoleKit, forDevice, parts: sold }),
    lines: c.lines.map((l) => ({ sku: l.sku, variantId: l.variantId })),
    labels: [...c.labels],
    whyItFits: shopperReasons(c.reasons, about?.noDrilling),
  };
}

const crumbs = (b: Crumb[]): ShopperBase["breadcrumb"] =>
  b.map((c) => ({ question: c.question, questionTitle: c.questionTitle, option: c.option, label: c.label, automatic: c.automatic, ...(c.picture ? { image: c.picture } : {}) }));
const back = (b: ChosenAnswer[] | null) => (b ? b.map((x) => ({ question: x.question, option: x.option })) : null);

/** "Not sure" left out changes nothing for the shopper, but the page must know to drop it: its title stays empty. */
const unusedOf = (list: NonNullable<QuestionStep["unused"]>) => list.map((u) => ({ question: u.question, questionTitle: u.option === NOT_SURE ? "" : u.title }));

/** The questions for the progress bar, with the names of staff's own. */
function bar(flow: QuestionFlow, s: QuestionStep | ResultsStep): Pick<ShopperBase, "order" | "names"> {
  const order = questionOrder(flow, s);
  const own = (flow.paths.find((p) => p.id === s.path)?.questions ?? []).filter((q) => q.own && order.includes(q.id));
  return { order, ...(own.length ? { names: Object.fromEntries(own.map((q) => [q.id, ruleOf(q).name])) } : {}) };
}

function screen(s: QuestionStep | ResultsStep, kits: ShopperKit[], showCounts: boolean, { order, names }: Pick<ShopperBase, "order" | "names">): ShopperQuestion | ShopperResults {
  const base = { path: s.path, order, ...(names ? { names } : {}), breadcrumb: crumbs(s.breadcrumb), back: back(s.back), ...(s.unused ? { unused: unusedOf(s.unused) } : {}) };
  if (s.status === "question") {
    return {
      status: "question",
      ...base,
      question: {
        id: s.question.id,
        title: s.question.title,
        help: s.question.help,
        options: s.question.options.map((o) => ({
          id: o.id,
          label: o.label,
          // Every answer of a question that only steers keeps every kit: a count would say nothing.
          ...(showCounts && !s.question.steers ? { kits: o.kits } : {}),
          ...(o.kits === 0 ? { hasKits: false as const } : {}),
          ...(o.picture ? { image: o.picture } : {}),
        })),
      },
    };
  }
  return { status: "results", ...base, kits, noKit: kits.length ? null : NO_KIT_MESSAGE };
}

/** The shopper's answer for one step of the questions. Results only on the device and vehicle paths. */
export async function toShopperStep(db: D1Database, shopId: string | null, step: StepResult, facts: FactsList, flow: QuestionFlow, hideSpecialOrder = false): Promise<ShopperStep> {
  const { showCounts } = flow.settings;
  const kitsFor = async (s: QuestionStep | ResultsStep): Promise<ShopperKit[]> => {
    if (s.status !== "results") return [];
    const top = ((await stepResults(db, shopId, s, s.path, facts)).results?.ranked ?? []).slice(0, SHOPPER_MAX_KITS);
    if (!top.length) return [];
    const store = await storeProducts(db, shopId, top.flatMap((k) => [k.sku, ...k.parts.map((p) => p.sku), ...k.lines.map((l) => l.sku)]));
    return top.map((k, i) => {
      const about = facts.kits.find((one) => one.sku === k.sku);
      const kit = toShopperKit(k, i, store, about, hideSpecialOrder);
      const { mayNeedDrilling, places } = notAsked(flow, s, about);
      if (places) kit.whyItFits.push(places);
      return mayNeedDrilling ? { ...kit, mayNeedDrilling } : kit;
    });
  };
  if (step.status === "error") {
    const s = step.screen;
    return { status: "error", code: step.code, message: step.message, screen: s ? screen(s, await kitsFor(s), showCounts, bar(flow, s)) : null };
  }
  return screen(step, await kitsFor(step), showCounts, bar(flow, step));
}

/* ---------------- P9: "See other options" ---------------- */

export type OptionsOutcome =
  | { kind: "not_results" }
  | { kind: "kit_not_shown" }
  | { kind: "unavailable" }
  | { kind: "ok"; kit: Candidate; result: SwapResult };

/**
 * Other options for one part of a kit the questions ended with. The kit is
 * found again on the server (never taken from the browser): for shoppers it
 * must be one of the three they were shown; the Kit tester may use any kit in
 * its list. Whether swaps are offered follows Settings → Assembled kits.
 */
export async function otherOptionsFor(
  db: D1Database,
  shopId: string | null,
  step: StepResult,
  facts: FactsList,
  kitSku: string,
  partSku: string,
  audience: Audience,
): Promise<OptionsOutcome> {
  if (step.status !== "results" || step.path === "component") return { kind: "not_results" };
  const { results, foundWith } = await stepResults(db, shopId, step, step.path, facts);
  const offered = (results?.ranked ?? []).slice(0, audience === "shopper" ? SHOPPER_MAX_KITS : undefined);
  const kit = offered.find((k) => k.sku === kitSku);
  if (!kit) return { kind: "kit_not_shown" };
  const result = await runSwap(db, shopId, foundWith.get(kit.sku)!, kit, partSku, audience, step.kept);
  return "unavailable" in result ? { kind: "unavailable" } : { kind: "ok", kit, result };
}

export const OPTIONS_UNAVAILABLE = "Other options aren't available yet.";

export interface ShopperOptions {
  status: "options";
  replaces: string;
  /** Up to 10, best first; each with the whole kit's cart lines after the swap */
  options: Array<{ sku: string; title: string; roles: Role[]; lines: Array<{ sku: string; variantId: string }>; labels: string[]; whyItFits: string[] }>;
  /** Plain message when there are none; null otherwise */
  message: string | null;
}

/** The shopper's answer: safe fields only (no facts, no rule data, no count of what failed). */
export function toShopperOptions(r: SwapResult): ShopperOptions {
  return {
    status: "options",
    replaces: r.replaces,
    options: r.options.map((o) => ({
      sku: o.sku,
      title: o.title,
      roles: [...o.roles],
      lines: o.lines.map((l) => ({ sku: l.sku, variantId: l.variantId })),
      labels: [...o.labels],
      whyItFits: o.reasons.map((x) => x.text),
    })),
    message: r.refused ? r.refused.text : r.options.length ? null : `No other part we sell is proven to fit in place of ${r.replaces}.`,
  };
}
