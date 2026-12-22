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
import type { Audience } from "../../engine/assemble";
import type { SwapResult } from "../../engine/swap";
import type { ComponentFacts, FactsList } from "../../engine/questions/facts";
import type { ChosenAnswer, Crumb, QuestionStep, ResultsStep, StepResult } from "../../engine/questions/next-step";
import type { Answers, Candidate, CandidateSource, NearDuplicate, OptionLabel, Role } from "../../engine/types";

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
    const r = await runBuilder(db, answers, "shopper");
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
  title: string;
  /** "kit": sold as one product; "parts": one cart line per part; "assembled": put together from parts */
  soldAs: "kit" | "parts" | "assembled";
  parts: Array<{ sku: string; title: string | null; roles: Role[] }>;
  /** What goes in the cart (prices come from Shopify on the storefront) */
  lines: Array<{ sku: string; variantId: string }>;
  /** e.g. "Special order" */
  labels: string[];
  whyItFits: string[];
}

interface ShopperBase {
  path: string;
  breadcrumb: Array<{ question: string; questionTitle: string; option: string; label: string; automatic: boolean }>;
  /** The answers for "Go Back"; null on the first question */
  back: ChosenAnswer[] | null;
}
export interface ShopperQuestion extends ShopperBase {
  status: "question";
  question: { id: string; title: string; help: string | null; options: Array<{ id: string; label: string; kits?: number }> };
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

export function toShopperKit(c: Candidate, i: number): ShopperKit {
  return {
    rank: i + 1,
    label: OPTION_LABELS[i],
    sku: c.sku,
    title: c.title,
    soldAs: SOLD_AS[c.source],
    parts: c.parts.map((p) => ({ sku: p.sku, title: p.title, roles: [...p.roles] })),
    lines: c.lines.map((l) => ({ sku: l.sku, variantId: l.variantId })),
    labels: [...c.labels],
    whyItFits: c.reasons.map((r) => r.text),
  };
}

const crumbs = (b: Crumb[]): ShopperBase["breadcrumb"] =>
  b.map((c) => ({ question: c.question, questionTitle: c.questionTitle, option: c.option, label: c.label, automatic: c.automatic }));
const back = (b: ChosenAnswer[] | null) => (b ? b.map((x) => ({ question: x.question, option: x.option })) : null);

function screen(s: QuestionStep | ResultsStep, kits: Candidate[], showCounts: boolean): ShopperQuestion | ShopperResults {
  const base = { path: s.path, breadcrumb: crumbs(s.breadcrumb), back: back(s.back) };
  if (s.status === "question") {
    return {
      status: "question",
      ...base,
      question: {
        id: s.question.id,
        title: s.question.title,
        help: s.question.help,
        options: s.question.options.map((o) => (showCounts ? { id: o.id, label: o.label, kits: o.kits } : { id: o.id, label: o.label })),
      },
    };
  }
  const top = kits.slice(0, SHOPPER_MAX_KITS).map(toShopperKit);
  return { status: "results", ...base, kits: top, noKit: top.length ? null : NO_KIT_MESSAGE };
}

/** The shopper's answer for one step of the questions. Results only on the device and vehicle paths. */
export async function toShopperStep(db: D1Database, step: StepResult, facts: FactsList, showCounts: boolean): Promise<ShopperStep> {
  const kitsFor = async (s: QuestionStep | ResultsStep) =>
    s.status === "results" ? ((await stepResults(db, s, s.path, facts)).results?.ranked ?? []) : [];
  if (step.status === "error") {
    const s = step.screen;
    return { status: "error", code: step.code, message: step.message, screen: s ? screen(s, await kitsFor(s), showCounts) : null };
  }
  return screen(step, await kitsFor(step), showCounts);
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
 * its list. Shoppers get swaps only while Settings → "See other options" is on.
 */
export async function otherOptionsFor(
  db: D1Database,
  step: StepResult,
  facts: FactsList,
  kitSku: string,
  partSku: string,
  audience: Audience,
): Promise<OptionsOutcome> {
  if (step.status !== "results" || step.path === "component") return { kind: "not_results" };
  const { results, foundWith } = await stepResults(db, step, step.path, facts);
  const offered = (results?.ranked ?? []).slice(0, audience === "shopper" ? SHOPPER_MAX_KITS : undefined);
  const kit = offered.find((k) => k.sku === kitSku);
  if (!kit) return { kind: "kit_not_shown" };
  const result = await runSwap(db, foundWith.get(kit.sku)!, kit, partSku, audience);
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
    message: r.refused ? r.refused.text : r.options.length ? null : `No other part GPS City sells is proven to fit in place of ${r.replaces}.`,
  };
}
