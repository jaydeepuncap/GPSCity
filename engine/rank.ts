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

function appliesTo(p: PinHide, a: Answers): boolean {
  if (!p.device) return true;
  return !!a.device && same(p.device.make, a.device.make) && same(p.device.model, a.device.model);
}

/** Apply staff pins and hides. Hidden kits become rejections with a reason. */
export function applyPinsHides(
  eligible: Candidate[],
  pins: PinHide[],
  answers: Answers,
): { kept: Candidate[]; hidden: Rejection[]; pinPosition: Map<string, number> } {
  const relevant = pins.filter((p) => appliesTo(p, answers));
  const hiddenSkus = new Set(relevant.filter((p) => p.action === "hide").map((p) => p.kitSku));
  const pinPosition = new Map<string, number>();
  for (const p of relevant.filter((x) => x.action === "pin")) {
    const pos = p.position ?? 1;
    // A device-specific pin beats a pin everywhere for the same kit.
    if (!pinPosition.has(p.kitSku) || p.device) pinPosition.set(p.kitSku, pos);
  }
  const kept: Candidate[] = [];
  const hidden: Rejection[] = [];
  for (const c of eligible) {
    if (hiddenSkus.has(c.sku)) {
      const p = relevant.find((x) => x.action === "hide" && x.kitSku === c.sku)!;
      hidden.push({
        sku: c.sku,
        title: c.title,
        source: c.source,
        reasons: [{ rule: "hidden_by_staff", text: p.device ? `Hidden by staff for the ${p.device.make} ${p.device.model}.` : "Hidden by staff." }],
      });
    } else kept.push(c);
  }
  return { kept, hidden, pinPosition };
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

/**
 * Remove near-duplicates from a ranked list: the same parts, or (setting) the
 * same parts except the arm. The higher-ranked one is kept and its reasons
 * mention the alternative.
 */
export function removeNearDuplicates(ranked: Candidate[], byArm: boolean): { kept: Candidate[]; duplicates: NearDuplicate[] } {
  const kept: Candidate[] = [];
  const duplicates: NearDuplicate[] = [];
  const bySignature = new Map<string, Candidate>();

  const sig = (c: Candidate, withoutArm: boolean) =>
    c.parts
      .filter((p) => !withoutArm || !p.roles.includes("arm"))
      .map((p) => p.sku)
      .sort()
      .join("+");

  for (const c of ranked) {
    const full = `all:${sig(c, false)}`;
    const hasArm = c.parts.some((p) => p.roles.includes("arm"));
    const armless = byArm && hasArm ? `noarm:${sig(c, true)}` : null;
    const keeper = bySignature.get(full) ?? (armless ? bySignature.get(armless) : undefined);
    if (keeper) {
      const sameParts = bySignature.get(full) === keeper;
      const why = sameParts ? `Same parts as ${keeper.sku}.` : `Same parts as ${keeper.sku} except the arm.`;
      duplicates.push({ sku: c.sku, title: c.title, duplicateOf: keeper.sku, why });
      if (!sameParts) {
        const otherArm = c.parts.find((p) => p.roles.includes("arm"));
        keeper.reasons = [
          ...keeper.reasons,
          { rule: "alternative", text: `Also available with a different arm: ${c.sku}${otherArm ? ` (arm ${otherArm.sku})` : ""}.` },
        ];
      }
      continue;
    }
    bySignature.set(full, c);
    if (armless) bySignature.set(armless, c);
    kept.push(c);
  }
  return { kept, duplicates };
}
