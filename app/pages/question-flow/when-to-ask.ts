// "When to ask" on the Question flow screen: what staff can choose, and what
// their choice does to the list. Plain functions, tested on their own; the
// rules themselves are the checker's (engine/questions/flow.ts).
import type { AdminAnswer } from "../../../engine/questions/answers";
import { answerText, conditionText, spotAnswer, orList, usersOf, namedIn } from "../../../engine/questions/conditions";
import { vehicleInstead } from "../../../engine/questions/next-step";
import { isOn, timingChosen, vehicleRow } from "./make-model";
import { LIMITS, NO_TYPE, NOT_SURE, checkFlow, lockedQuestions, ruleOf, steersOnly, type ConditionPart, type FlowPath, type FlowQuestion, type QuestionFlow } from "../../../engine/questions/flow";

export type Mode = "always" | "skip" | "only" | "hidden";
/** What the pop-up is showing; nothing changes on the page until Done. */
export interface AskForm {
  mode: Mode;
  lines: ConditionPart[][];
}
export const MAX_LINES = LIMITS.conditionLines;
export const MAX_PARTS = LIMITS.conditionParts;

const canon = (s: string) => s.trim().toLowerCase();
const upper = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The earlier questions a condition can look at: asked, and answered with cards (not the long make, model and year lists). */
export function sourcesFor(path: FlowPath, q: FlowQuestion): FlowQuestion[] {
  const at = path.questions.findIndex((x) => x.id === q.id);
  return path.questions.slice(0, at).filter((x) => x.shown && ruleOf(x).list === "short");
}

/** A new, empty part: on Where when the line doesn't use it yet, else the first question it doesn't use. */
export function blankPart(sources: FlowQuestion[], used: string[] = []): ConditionPart | null {
  const free = sources.filter((s) => !used.includes(s.id));
  const s = free.find((x) => x.uses === "location.area") ?? free[0];
  return s ? { question: s.id, answers: [] } : null;
}

export function formFor(path: FlowPath, q: FlowQuestion): AskForm {
  const blank = blankPart(sourcesFor(path, q));
  return {
    mode: !q.shown ? "hidden" : (q.when?.mode ?? "always"),
    lines: q.when ? structuredClone(q.when.lines) : blank ? [[blank]] : [],
  };
}

const conditional = (m: Mode): m is "skip" | "only" => m === "skip" || m === "only";

export const isComplete = (form: AskForm) => !conditional(form.mode) || (form.lines.length > 0 && form.lines.every((l) => l.length > 0 && l.every((p) => p.answers.length > 0)));

/** The question with the form's choice. Hiding keeps its condition, like the Hide button, so showing it again brings it back. */
export function withForm(q: FlowQuestion, form: AskForm): FlowQuestion {
  // Every setting keeps its place: the page compares lists as text, so choosing the same thing again is no change.
  if (form.mode === "hidden") return { ...q, shown: false };
  const { when: old, ...rest } = q;
  if (!conditional(form.mode)) return { ...rest, shown: true };
  const when = { mode: form.mode, lines: form.lines };
  if (old) return { ...q, shown: true, when };
  return Object.fromEntries(Object.entries({ ...q, shown: true }).flatMap(([k, v]) => (k === "answers" ? [["when", when], [k, v]] : [[k, v]]))) as unknown as FlowQuestion;
}

/** The list with the form's choice, or why it can't be made (problems the page already had are not this change's fault). */
export function applyForm(flow: QuestionFlow, pathId: string, questionId: string, form: AskForm): { flow: QuestionFlow; why: string | null } {
  const next = { ...flow, paths: flow.paths.map((p) => (p.id === pathId ? { ...p, questions: p.questions.map((q) => (q.id === questionId ? withForm(q, form) : q)) } : p)) };
  const [before, after] = [checkFlow(flow), checkFlow(next)];
  const had = new Set(before.ok ? [] : before.problems);
  return { flow: next, why: after.ok ? null : (after.problems.find((p) => !had.has(p)) ?? null) };
}

/** What a choice means, as a sentence. */
export function formText(flow: QuestionFlow, path: FlowPath, q: FlowQuestion, form: AskForm): string {
  if (form.mode === "always") return "Always asked.";
  if (form.mode === "hidden") return "Hidden for everyone.";
  return `${upper(conditionText(flow, path, { ...q, when: { mode: form.mode, lines: form.lines } })!)}.`;
}

/* ---------------- A question's row ---------------- */

export interface AskStatus {
  badge: "Always asked" | "Skipped sometimes" | "Asked sometimes" | "Not asked yet" | "Hidden";
  /** Under the badge */
  lines: string[];
}

export function askStatus(flow: QuestionFlow, path: FlowPath, q: FlowQuestion): AskStatus {
  const lines: string[] = [];
  const text = conditionText(flow, path, q);
  if (text) lines.push(q.shown ? `${upper(text)}.` : `When shown again: ${text}.`);
  const makeOrModel = q.uses === "device.make" || q.uses === "device.model";
  if (makeOrModel) {
    const type = path.questions.find((x) => x.uses === "device.type");
    const when = type?.answers.modelWhenNeeded ?? [];
    if (type && when.length) lines.push(`${list(when.map((v) => answerText(flow, path, type, v)))}: asked only when it changes the kits.`);
    const instead = vehicleInstead(flow, path);
    if (type && instead.length) lines.push(`${list(instead.map((v) => upper(answerText(flow, path, type, v))))}: not asked while RAM lists no models for it.${instead.every((v) => isOn(timingChosen(path, "vehicle"), v)) ? "" : " Shoppers choose their vehicle instead."}`);
  }
  if (q.uses.startsWith("vehicle.")) lines.push("Can't be skipped: the kits depend on the vehicle, and no earlier question could decide it.");
  const someTypes = makeOrModel && lines.length > 0;
  const users = namedIn(path, q.id).map((x) => `"${ruleOf(x).name}"`);
  const noUse = q.shown && whyNotAsked(path, q);
  if (noUse) lines.push(noUse);
  else if (steersOnly(q) && q.shown) lines.push("Only while its answer can change which questions come.");
  // Locked questions can't move or be hidden anyway: their lock says why.
  if (users.length && !lockedQuestions(path).has(q.id)) lines.push(`Used by the condition on ${list(users)}, so it can't be hidden${q.own ? ", removed" : ""} or moved after ${users.length === 1 ? "it" : "them"}.`);
  return { badge: !q.shown ? "Hidden" : noUse ? "Not asked yet" : !q.when ? (steersOnly(q) || someTypes ? "Asked sometimes" : "Always asked") : q.when.mode === "skip" ? "Skipped sometimes" : "Asked sometimes", lines };
}
/** The row of the vehicle's questions on the Device path (make-model.ts vehicleRow). Null when no device type gets them. */
export function vehicleStatus(flow: QuestionFlow, path: FlowPath): { badge: string; lines: string[] } | null {
  const row = vehicleRow(flow, path);
  if (!row) return null;
  const type = path.questions.find((x) => x.uses === "device.type")!;
  const words = (ts: string[]) => list(ts.map((v) => upper(answerText(flow, path, type, v))));
  const asked = row.types.filter((t) => !row.notAsked.includes(t));
  return {
    badge: asked.length ? `Only for ${words(asked)}` : "Not asked if possible",
    lines: [
      ...(asked.length ? ['Instead of make and model. Shoppers can also choose "Skip selection" while some kits aren\'t for certain vehicles.'] : []),
      ...(row.notAsked.length ? [`${words(row.notAsked)}: not asked while some kits aren't for certain vehicles. Shoppers see only those kits. If there are none, they're asked.`] : []),
    ],
  };
}

/** A question that only steers: why no shopper is asked it yet, and what to do. Null when one can be. `path` has the question in it. */
export function whyNotAsked(path: FlowPath, q: FlowQuestion): string | null {
  if (!steersOnly(q) || usersOf(path, q.id).length) return null;
  const named = namedIn(path, q.id);
  const words = list(named.map((x) => `"${ruleOf(x).name}"`));
  if (named.length) return `Only ${words} ${named.length === 1 ? "uses" : "use"} its answers, and shoppers don't get ${named.length === 1 ? "that question" : "those questions"} now, so they aren't asked this one either.`;
  const later = path.questions.slice(path.questions.findIndex((x) => x.id === q.id) + 1).filter((x) => x.shown);
  if (!later.length) return "No question comes after it, so there is nothing for its answers to decide. Move it up.";
  return `Shoppers aren't asked it until a later question uses its answers: click "When to ask" on ${orList(later.map((x) => `"${ruleOf(x).name}"`))}.`;
}
const list = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

/* ---------------- The answers to choose from ---------------- */

export interface AnswerChoice {
  /** As a condition stores it */
  value: string;
  label: string;
  /** Exact spot: its place */
  group: string;
  /** Chosen, but shoppers can't give this answer now */
  gone: boolean;
}

/** An answer as conditions compare it: capitals, spaces and "same as" spellings don't matter. */
function compareKey(path: FlowPath, source: FlowQuestion, answer: string): string {
  const mapped = (v: string, q: FlowQuestion | undefined) => canon(Object.entries(q?.answers.sameAs ?? {}).find(([k]) => canon(k) === canon(v))?.[1] ?? v);
  if (source.uses !== "location.spot" || answer === NOT_SURE) return mapped(answer, source);
  const at = answer.indexOf(">");
  return `${mapped(answer.slice(0, at), path.questions.find((x) => x.uses === "location.area"))}>${mapped(answer.slice(at + 1), source)}`;
}

/**
 * The answers staff can tick. Which answers have kits comes from the server
 * (the saved draft); hides, wording and component groups are the page's own,
 * saved or not. Those shoppers can give now, "Not sure" when it's offered, and ticked ones
 * that are gone (so they can be unticked).
 */
export function answerChoices(flow: QuestionFlow, path: FlowPath, source: FlowQuestion, answers: AdminAnswer[], chosen: string[]): AnswerChoice[] {
  const text = (v: string) => answerText(flow, path, source, v);
  const out: AnswerChoice[] = [];
  const add = (value: string, label: string, group = "") => {
    if (!out.some((o) => compareKey(path, source, o.value) === compareKey(path, source, value))) out.push({ value, label, group, gone: false });
  };
  const isHidden = (v: string) => source.answers.hidden.some((h) => canon(h) === canon(v));
  const fixed = ruleOf(source).fixedValues;
  if (fixed) {
    for (const v of Object.keys(fixed)) if (!isHidden(v)) add(v, text(v));
  } else if (source.uses === "component.group") {
    const empty = new Set(answers.filter((a) => a.noKits).map((a) => a.ramValue));
    for (const g of flow.componentGroups) if (!isHidden(g.id) && !empty.has(g.id)) add(g.id, text(g.id));
  } else {
    const area = path.questions.find((x) => x.uses === "location.area");
    for (const a of answers) {
      if (a.noKits || (!a.noValue && isHidden(a.ramValue))) continue;
      if (a.noValue) add(NO_TYPE, text(NO_TYPE));
      else {
        const staff = Object.entries(source.answers.labels).find(([k, t]) => canon(k) === canon(a.ramValue) && t.en.trim())?.[1].en.trim();
        const label = staff ?? (a.renamed ? a.ramValue : a.label);
        if (source.uses !== "location.spot") add(a.ramValue, label);
        else for (const place of a.context) add(spotAnswer(place, a.ramValue), label, area ? answerText(flow, path, area, place) : place);
      }
    }
  }
  if (source.notSure || source.uses === "drilling") add(NOT_SURE, "Not sure");
  const have = new Set(out.map((o) => compareKey(path, source, o.value)));
  for (const v of chosen) if (!have.has(compareKey(path, source, v))) out.push({ value: v, label: text(v), group: "", gone: true });
  return out;
}

export const isChosen = (path: FlowPath, source: FlowQuestion, chosen: string[], value: string) => chosen.some((c) => compareKey(path, source, c) === compareKey(path, source, value));

/** The stored answers after one group of boxes changed: others stay, and a ticked answer keeps its stored spelling. */
export function withTicks(path: FlowPath, source: FlowQuestion, chosen: string[], shownHere: AnswerChoice[], ticked: string[]): string[] {
  const here = chosen.filter((c) => !shownHere.some((o) => compareKey(path, source, o.value) === compareKey(path, source, c)) || isChosen(path, source, ticked, c));
  return [...here, ...ticked.filter((t) => !isChosen(path, source, here, t))];
}
