// Rules engine (R3): the single front door. Answers in → up to three options
// out, each with its parts, Shopify variant IDs and "why this fits", or a clear
// "no match" with the reason. Never fills a gap with a guess.
//
// Steps: select (a)+(b) → maybe assembled (c) → staff pins/hides → rank →
// remove near-duplicates → top three. The Kit tester gets everything else too:
// every eligible kit in order, near-duplicates and every rejection.

import type { Catalog } from "./catalog";
import { withAssembledKits, type Audience } from "./assemble";
import { applyPinsHides, rankCandidates, removeNearDuplicates } from "./rank";
import { DEFAULT_RULES, type ConnectionRules } from "./rules";
import { selectCandidates, type SelectResult } from "./select";
import {
  DEFAULT_RANKING,
  DEFAULT_SETTINGS,
  type Answers,
  type Candidate,
  type EngineSettings,
  type NearDuplicate,
  type OptionLabel,
  type PinHide,
  type RankCriterion,
  type RankedOption,
  type Rejection,
  type SaleInfo,
} from "./types";

export interface EngineInput {
  catalog: Catalog;
  sales: Map<string, SaleInfo>;
  answers: Answers;
  settings?: EngineSettings;
  rules?: ConnectionRules;
  ranking?: RankCriterion[];
  pins?: PinHide[];
  /** Only these RAM kits may be offered (the ones the questions ended with) */
  onlyKits?: Set<string>;
  audience: Audience;
}

export interface EngineOutput {
  /** Up to three: "Best Option", "Option 2", "Option 3" */
  options: RankedOption[];
  /** Every eligible kit after pins/hides and near-duplicates, in rank order */
  ranked: Candidate[];
  duplicates: NearDuplicate[];
  rejected: Rejection[];
  stages: SelectResult["stages"];
  notes: string[];
  /** Plain-English reason when there are no options; null otherwise */
  noMatch: string | null;
  /** The ranking actually used (SKU is always the final tie-break) */
  rankingUsed: RankCriterion[];
}

const LABELS: OptionLabel[] = ["Best Option", "Option 2", "Option 3"];

const RULE_PHRASES: Record<string, string> = {
  drilling: "need drilling (or RAM doesn't say how they mount)",
  location: "don't suit that location",
  not_sold: "include parts your store doesn't sell",
  legacy: 'are "(Legacy)" products, which are hidden',
  discontinued: "are discontinued",
  market: "aren't sold in that market",
  duplicate_link: "are linked to two store products (staff must choose)",
  special_order: "are special order, which is hidden",
  hidden_by_staff: "were hidden by staff",
  kit_data: "have parts missing from RAM's data",
};

function describeAsked(a: Answers): string {
  if (a.device) return `the ${a.device.make} ${a.device.model}`;
  if (a.deviceType && a.vehicle) return `a ${a.deviceType} in a ${a.vehicle.year} ${a.vehicle.make} ${a.vehicle.model}`;
  if (a.deviceType) return `a ${a.deviceType}`;
  if (a.vehicle) return `a ${a.vehicle.year} ${a.vehicle.make} ${a.vehicle.model}`;
  return "these answers";
}

function noMatchText(a: Answers, rejected: Rejection[], assembledTried: boolean): string {
  const asked = describeAsked(a);
  const assembled = assembledTried ? ", and no kit could be assembled with every connection proven" : "";
  if (!rejected.length) return `No RAM kit lists ${asked}${assembled}.`;
  const counts = new Map<string, number>();
  for (const r of rejected) for (const rule of new Set(r.reasons.map((x) => x.rule))) counts.set(rule, (counts.get(rule) ?? 0) + 1);
  const parts = [...counts.entries()]
    .sort((x, y) => y[1] - x[1] || (x[0] < y[0] ? -1 : 1))
    .slice(0, 3)
    .map(([rule, n]) => `${n} ${RULE_PHRASES[rule] ?? `failed "${rule}"`}`);
  return `${rejected.length} RAM kit${rejected.length === 1 ? "" : "s"} list ${asked}, but none can be offered: ${parts.join("; ")}${assembled}.`;
}

export function runEngine(input: EngineInput): EngineOutput {
  const settings = input.settings ?? DEFAULT_SETTINGS;
  const rules = input.rules ?? DEFAULT_RULES;
  const ranking = (input.ranking ?? DEFAULT_RANKING).filter((c, i, all) => all.indexOf(c) === i);

  const found = selectCandidates(input.catalog, input.sales, input.answers, settings, rules);
  // Before near-duplicates are removed: a kit outside the list must not push out one that is in it.
  const only = input.onlyKits;
  const selected = only ? { ...found, eligible: found.eligible.filter((c) => only.has(c.sku)) } : found;
  const assembledAllowed =
    settings.assembledKits === "live" || (settings.assembledKits === "tester_only" && input.audience === "tester");
  // Staff hides apply before deciding whether fewer than three RAM kits remain.
  const pins = input.pins ?? [];
  const first = applyPinsHides(selected.eligible, pins, input.answers);
  const afterHides: SelectResult = { ...selected, eligible: first.kept };
  const assembledTried = assembledAllowed && first.kept.length < 3 && !!(input.answers.device || input.answers.deviceType);
  const withAssembled = withAssembledKits(afterHides, input.catalog, input.sales, input.answers, settings, rules, input.audience);

  // Again, so assembled kits can be hidden too; this pass also gives the pin positions.
  const second = applyPinsHides(withAssembled.eligible, pins, input.answers);
  const { kept, pinPosition } = second;
  const hidden = [...first.hidden, ...second.hidden];
  const ranked = rankCandidates(kept, ranking, pinPosition);
  const { kept: distinct, duplicates } = removeNearDuplicates(ranked, settings.nearDuplicateByArm);

  const options: RankedOption[] = distinct.slice(0, 3).map((c, i) => ({ ...c, label: LABELS[i], rank: i + 1 }));
  const rejected = [...withAssembled.rejected, ...hidden];

  return {
    options,
    ranked: distinct,
    duplicates,
    rejected,
    stages: { ...withAssembled.stages, eligible: distinct.length },
    notes: withAssembled.notes,
    noMatch: options.length ? null : noMatchText(input.answers, rejected, assembledTried),
    rankingUsed: ranking,
  };
}
