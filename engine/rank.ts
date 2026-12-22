// Rules engine (R3), Part C steps 5–6: pins/hides, ranking and near-duplicates.
//
// Ranking is an ordered list of steps staff can change (DEFAULT_RANKING is the
// PROPOSED default). SKU is always the last tie-break, so the same answers
// always give the same order. RAM's "best" tag, three_month and three_year are
// NOT used until RAM explains them.

import { same } from "./select";
import type { Answers, Candidate, CandidateSource, NearDuplicate, PinHide, RankCriterion, Rejection } from "./types";

const SOURCE_ORDER: Record<CandidateSource, number> = { sold_as_kit: 0, sold_as_parts: 1, assembled: 2 };
const stockOrder = (v: boolean | null) => (v === true ? 0 : v === null ? 1 : 2);

export function appliesTo(p: PinHide, a: Answers): boolean {
  if (!p.device) return true;
  return !!a.device && same(p.device.make, a.device.make) && same(p.device.model, a.device.model);
}

/**
 * Apply staff pins and hides. Hidden options become rejections with a reason.
 *
 * Hiding (approved by Nil, P.5, option A): an option is hidden when it IS a
 * hidden kit, or when it USES a hidden part. "Uses" means the option's loose
 * parts: for a RAM kit, every part at every level of the kit (catalog
 * "leaves"); for a kit the Builder puts together, the parts it is built from.
 * A hidden complete kit hides only itself, as before.
 */
export function applyPinsHides(
  eligible: Candidate[],
  pins: PinHide[],
  answers: Answers,
): { kept: Candidate[]; hidden: Rejection[]; pinPosition: Map<string, number> } {
  const relevant = pins.filter((p) => appliesTo(p, answers));
  const hides = new Map<string, PinHide>();
  for (const p of relevant) if (p.action === "hide" && !hides.has(p.kitSku)) hides.set(p.kitSku, p);
  const pinPosition = new Map<string, number>();
  for (const p of relevant.filter((x) => x.action === "pin")) {
    const pos = p.position ?? 1;
    // A device-specific pin beats a pin everywhere for the same kit.
    if (!pinPosition.has(p.kitSku) || p.device) pinPosition.set(p.kitSku, pos);
  }
  const forDevice = (p: PinHide) => (p.device ? ` for the ${p.device.make} ${p.device.model}` : "");
  const kept: Candidate[] = [];
  const hidden: Rejection[] = [];
  for (const c of eligible) {
    const own = hides.get(c.sku);
    const usedHidden = own ? [] : [...new Set(c.parts.map((x) => x.sku))].filter((sku) => hides.has(sku));
    if (!own && !usedHidden.length) {
      kept.push(c);
      continue;
    }
    hidden.push({
      sku: c.sku,
      title: c.title,
      source: c.source,
      reasons: own
        ? [{ rule: "hidden_by_staff", text: own.device ? `Hidden by staff for the ${own.device.make} ${own.device.model}.` : "Hidden by staff." }]
        : usedHidden.map((sku) => ({ rule: "hidden_by_staff", text: `Hidden by staff: uses ${sku}, which is hidden${forDevice(hides.get(sku)!)}.` })),
    });
  }
  return { kept, hidden, pinPosition };
}

/** The RAM kits a hidden part would also hide: kits that use it at any level (same rule as applyPinsHides). */
export function kitsUsingPart(kits: Iterable<{ sku: string; leaves: string[] }>, partSku: string): string[] {
  const out: string[] = [];
  for (const k of kits) if (k.sku !== partSku && k.leaves.includes(partSku)) out.push(k.sku);
  return out.sort();
}

export function rankCandidates(candidates: Candidate[], criteria: RankCriterion[], pinPosition: Map<string, number>): Candidate[] {
  const cmp = (a: Candidate, b: Candidate): number => {
    for (const c of criteria) {
      let d = 0;
      switch (c) {
        case "pinned":
          d = (pinPosition.get(a.sku) ?? Infinity) - (pinPosition.get(b.sku) ?? Infinity);
          if (Number.isNaN(d)) d = 0; // both unpinned
          break;
        case "source":
          d = SOURCE_ORDER[a.source] - SOURCE_ORDER[b.source];
          break;
        case "in_stock":
          d = stockOrder(a.facts.inStock) - stockOrder(b.facts.inStock);
          break;
        case "ram_best_fit":
          d = Number(b.facts.ramBestFit) - Number(a.facts.ramBestFit);
          break;
        case "lower_price": {
          const pa = a.facts.price;
          const pb = b.facts.price;
          d = pa === null && pb === null ? 0 : pa === null ? 1 : pb === null ? -1 : pa - pb;
          break;
        }
      }
      if (d !== 0) return d;
    }
    return a.sku < b.sku ? -1 : a.sku > b.sku ? 1 : 0; // always last: never shuffles
  };
  return [...candidates].sort(cmp);
}

const stockScore = (c: Candidate) => (c.facts.inStock === true ? 0 : c.facts.inStock === null ? 1 : 2);
const isMediumArm = (c: Candidate) => (c.facts.armLength ?? "").trim().toLowerCase() === "medium";

/**
 * Remove near-duplicates from a ranked list: the same parts, or (setting) the
 * same parts except the arm. One option is kept per group, at the place of the
 * group's best-ranked member, and its reasons name the alternatives.
 *
 * Which member is kept (Nil's decision, 18 Dec 2026): for arm-only variants,
 * the STANDARD (medium) arm is preferred, but never if that would swap a
 * better-stocked option for a worse-stocked one. Otherwise the best-ranked
 * member is kept.
 */
export function removeNearDuplicates(ranked: Candidate[], byArm: boolean): { kept: Candidate[]; duplicates: NearDuplicate[] } {
  // A kit with no parts listed by RAM (69 such kits) can't be compared, so it is
  // only ever a duplicate of itself: its signature is its own SKU.
  const sig = (c: Candidate, withoutArm: boolean) =>
    c.parts.length === 0
      ? `kit:${c.sku}`
      : c.parts
          .filter((p) => !withoutArm || !p.roles.includes("arm"))
          .map((p) => p.sku)
          .sort()
          .join("+");

  // 1. Group in rank order. A candidate joins the first group sharing its exact
  //    parts, or (byArm) its parts other than the arm.
  interface Group {
    members: Candidate[];
    keys: Set<string>;
  }
  const groups: Group[] = [];
  const groupByKey = new Map<string, Group>();
  for (const c of ranked) {
    const full = `all:${sig(c, false)}`;
    const hasArm = c.parts.some((p) => p.roles.includes("arm"));
    const armless = byArm && hasArm ? `noarm:${sig(c, true)}` : null;
    const g = groupByKey.get(full) ?? (armless ? groupByKey.get(armless) : undefined);
    if (g) {
      g.members.push(c);
      continue;
    }
    const ng: Group = { members: [c], keys: new Set([full, ...(armless ? [armless] : [])]) };
    groups.push(ng);
    for (const k of ng.keys) groupByKey.set(k, ng);
  }

  // 2. Choose one per group.
  const kept: Candidate[] = [];
  const duplicates: NearDuplicate[] = [];
  for (const g of groups) {
    const top = g.members[0];
    const medium = g.members.find((m) => isMediumArm(m) && stockScore(m) <= stockScore(top));
    const keeper = medium && !isMediumArm(top) ? medium : top;
    const notes: string[] = [];
    for (const m of g.members) {
      if (m === keeper) continue;
      const sameParts = sig(m, false) === sig(keeper, false);
      duplicates.push({
        sku: m.sku,
        title: m.title,
        duplicateOf: keeper.sku,
        why: sameParts ? `Same parts as ${keeper.sku}.` : `Same parts as ${keeper.sku} except the arm.`,
      });
      if (!sameParts) {
        const len = m.facts.armLength ? `a ${m.facts.armLength.toLowerCase()} arm` : "a different arm";
        const otherArm = m.parts.find((p) => p.roles.includes("arm"));
        notes.push(`Also available with ${len}: ${m.sku}${otherArm ? ` (arm ${otherArm.sku})` : ""}.`);
      }
    }
    const reasons = [...keeper.reasons];
    if (keeper !== top) reasons.push({ rule: "standard_arm", text: `Shown with the standard (medium) arm instead of ${top.sku}.` });
    for (const n of notes) reasons.push({ rule: "alternative", text: n });
    kept.push({ ...keeper, reasons });
  }
  return { kept, duplicates };
}
