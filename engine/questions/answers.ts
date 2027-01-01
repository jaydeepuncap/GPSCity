// Admin screen 9 (R14), Answers: every answer of one question with its kit
// count and what staff have set for it (wording, pin, hide), for the draft
// being edited. Counting comes from the shopper questions themselves
// (next-step.ts allAnswers), so the screen and the Builder can't disagree.

import type { FactsList } from "./facts";
import { ruleOf, type FlowQuestion, type QuestionFlow, type SortMode } from "./flow";
import { allAnswers, modelChoices, vehicleChoices, slug, type ModelChoice } from "./next-step";

export interface AdminAnswer {
  /** The id shoppers' answers use ("" for an answer with no kits right now) */
  id: string;
  /** RAM's value: what wording, pins and hides are saved against ("" for the "type not given" answer). For staff's own question: the answer's id */
  ramValue: string;
  /** What shoppers read */
  label: string;
  /** Staff wording is in use */
  renamed: boolean;
  /** Staff chose a picture for its card */
  hasPicture: boolean;
  /** 1 = first; null = not pinned */
  pinned: number | null;
  hidden: boolean;
  kits: number;
  /** "No kits right now. Shoppers don't see this." */
  noKits: boolean;
  /**
   * Kits shoppers could reach through this question ONLY by this answer
   * (every other answer they have is hidden too). Hiding it leaves them to
   * "Not sure / show all", or makes them unreachable when that's off.
   */
  onlyHere: number;
  /** A model's makes, a spot's places */
  context: string[];
  /** The "type not given by RAM" answer */
  noValue: boolean;
}

export interface AdminAnswers {
  question: { id: string; title: string; fact: FlowQuestion["uses"]; factName: string; list: "short" | "long"; sort: SortMode; notSure: boolean; fixed: boolean };
  /** Kits (or parts) on this path */
  items: number;
  answers: AdminAnswer[];
  /** Other spellings counted as one answer, e.g. Fishfinder → Fish Finder */
  sameAs: Record<string, string>;
  /** Device type, on a path that asks make and model: what they change right now, for each type (its RAM value) */
  makeModel?: Array<{ ramValue: string } & ModelChoice>;
  /** Device type: the types asked for the vehicle instead, with their kits and how many RAM ties to no vehicle */
  vehicleInstead?: Array<{ ramValue: string; kits: number; free: number }>;
}

const canon = (s: string) => s.trim().toLowerCase();
const byText = (a: string, b: string) => a.localeCompare(b, "en", { sensitivity: "base", numeric: true });

/**
 * Every answer of one question, in the order shoppers see them (answers with
 * no kits last). `ramValues` are values RAM's data has even without kits on
 * offer (e.g. "Radio (Console)"): they're listed greyed out.
 */
export function adminAnswers(flow: QuestionFlow, pathId: string, questionId: string, facts: FactsList, ramValues: string[] = []): AdminAnswers | null {
  const path = flow.paths.find((p) => p.id === pathId);
  const q = path?.questions.find((x) => x.id === questionId);
  const all = allAnswers(flow, pathId, questionId, facts);
  if (!path || !q || !all) return null;

  const fact = ruleOf(q);
  const s = q.answers;
  const pinIdx = (v: string) => {
    const i = s.pinned.findIndex((p) => canon(p) === canon(v));
    return i === -1 ? null : i + 1;
  };
  const isHidden = (v: string) => s.hidden.some((h) => canon(h) === canon(v));
  const hasLabel = (v: string) => Object.entries(s.labels).some(([k, t]) => canon(k) === canon(v) && t.en.trim() !== "");

  const hasPicture = (v: string) => Object.keys(s.pictures ?? {}).some((k) => canon(k) === canon(v));

  // Which answers each kit has, by answer id; "only here" ignores answers that are hidden anyway.
  const hiddenIds = new Set(all.answers.filter((a) => !a.noValue && isHidden(a.ramValue)).map((a) => a.id));
  const idsBySku = new Map<string, string[]>();
  for (const [sku, keys] of all.keysBySku) idsBySku.set(sku, keys.map((k) => all.idOf.get(k) ?? slug(k)));

  const answers: AdminAnswer[] = all.answers.map((a) => {
    const reach = new Set(a.skus);
    let onlyHere = 0;
    for (const sku of reach) if ((idsBySku.get(sku) ?? []).every((id) => id === a.id || hiddenIds.has(id))) onlyHere++;
    return {
      id: a.id,
      ramValue: a.ramValue,
      label: a.label,
      renamed: !a.noValue && hasLabel(a.ramValue),
      hasPicture: a.noValue ? !!s.noValuePicture : hasPicture(a.ramValue),
      pinned: a.noValue ? null : pinIdx(a.ramValue),
      hidden: !a.noValue && isHidden(a.ramValue),
      kits: a.kits,
      noKits: a.kits === 0,
      onlyHere,
      context: a.context,
      noValue: a.noValue,
    };
  });

  // Values staff set or RAM has, with no kits right now: listed greyed out, never sent to shoppers.
  const known = new Set(answers.map((a) => canon(a.ramValue)));
  const sameFrom = new Set(Object.keys(s.sameAs ?? {}).map(canon));
  const extra = [...(q.own?.answers.map((a) => a.id) ?? []), ...s.pinned, ...s.hidden, ...Object.keys(s.labels), ...Object.keys(s.pictures ?? {}), ...(fact.fixedValues ? [] : ramValues)];
  for (const v of extra) {
    const c = canon(v);
    if (!c || known.has(c) || sameFrom.has(c)) continue;
    known.add(c);
    const label = Object.entries(s.labels).find(([k]) => canon(k) === c)?.[1].en.trim();
    const own = q.own?.answers.find((a) => a.id === c)?.label.en.trim();
    answers.push({ id: "", ramValue: v.trim(), label: label || own || v.trim(), renamed: !!label, hasPicture: hasPicture(v), pinned: pinIdx(v), hidden: isHidden(v), kits: 0, noKits: true, onlyHere: 0, context: [], noValue: false });
  }

  sortAnswers(answers, s.sort);

  const choices = q.uses === "device.type" ? modelChoices(flow, pathId, facts) : null;
  const makeModel = answers.flatMap((a) => {
    const choice = a.noValue || a.noKits ? undefined : choices?.get(canon(a.ramValue));
    return choice ? [{ ramValue: a.ramValue, ...choice }] : [];
  });

  const viaVehicle = q.uses === "device.type" ? vehicleChoices(flow, pathId, facts) : null;
  const vehicleInstead = answers.flatMap((a) => {
    const kits = a.noValue || a.hidden ? undefined : viaVehicle?.get(canon(a.ramValue));
    return kits ? [{ ramValue: a.ramValue, ...kits }] : [];
  });

  return {
    question: { id: q.id, title: q.title.en, fact: q.uses, factName: fact.name, list: fact.list, sort: s.sort, notSure: q.notSure, fixed: !!fact.fixedValues },
    items: all.items,
    answers,
    sameAs: { ...(s.sameAs ?? {}) },
    ...(makeModel.length ? { makeModel } : {}),
    ...(vehicleInstead.length ? { vehicleInstead } : {}),
  };
}

/**
 * Shoppers' order: pinned first (short lists), the "type not given" answer
 * last, then the sort; answers with no kits at the very end. The screen uses
 * it too, to show unsaved pins in place.
 */
export function sortAnswers(answers: AdminAnswer[], sort: SortMode): AdminAnswer[] {
  const pinsFirst = sort === "pinned_then_count" || sort === "pinned_then_az";
  return answers.sort((a, b) => {
    if (a.noKits !== b.noKits) return a.noKits ? 1 : -1;
    if (pinsFirst) {
      const p = (a.pinned ?? Infinity) - (b.pinned ?? Infinity);
      if (p) return p;
    }
    if (a.noValue !== b.noValue) return a.noValue ? 1 : -1;
    if (sort === "pinned_then_count" || sort === "count") {
      const c = b.kits - a.kits;
      if (c) return c;
    }
    if (sort === "newest_year") {
      const y = Number(b.ramValue) - Number(a.ramValue);
      if (y) return y;
    }
    return byText(a.label, b.label) || byText(a.context.join(), b.context.join()) || byText(a.id, b.id);
  });
}

/** Search and page a long list (Make, Model, Year). */
export function pageAnswers(list: AdminAnswer[], search: string, offset: number, limit: number): { answers: AdminAnswer[]; total: number } {
  const want = canon(search);
  const found = want ? list.filter((a) => [a.label, a.ramValue, ...a.context].some((x) => canon(x).includes(want))) : list;
  return { answers: found.slice(offset, offset + limit), total: found.length };
}
