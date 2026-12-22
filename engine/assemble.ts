// Rules engine (R3), Part C step 2(c) and 4: kits WE assemble from loose parts,
// only when RAM's own kits (a) + (b) give fewer than three options.
//
// Shape: holder → (its own ball, or a plate, or an arm by hole pattern) → arm →
// base. Every join must be proven by an enabled connection rule (rules.ts); a
// missing value rejects the combination. Every part must be sold by GPS City
// and pass the same sale checks as RAM's kits. Pole parts are never used.
//
// Settings.assembledKits: "off" | "tester_only" (default until GPS City signs
// off the rules) | "live". With "tester_only", only the Kit tester sees them.

import type { Catalog } from "./catalog";
import { isPolePart } from "./catalog";
import { ballJoin, holeJoin, holderPartsJoin, type ConnectionRules, type Join } from "./rules";
import { drillingCheck, isSold, saleChecks, same, type SelectResult } from "./select";
import type { Answers, Candidate, EnginePart, EngineSettings, Reason, SaleInfo } from "./types";

export type Audience = "shopper" | "tester";

/** Stop searching after this many assembled kits (they're a fallback, and must stay fast). */
const MAX_ASSEMBLED = 20;
/** Stop trying arms/bases for one holder after this many combinations. */
const MAX_TRIES_PER_HOLDER = 400;

const bySku = (a: EnginePart, b: EnginePart) => (a.sku < b.sku ? -1 : a.sku > b.sku ? 1 : 0);

export function holderFits(h: EnginePart, a: Answers): Reason | null {
  if (a.device) {
    const hit = h.devices.value.find((d) => same(d.make, a.device!.make) && same(d.model, a.device!.model));
    return hit ? { rule: "device", text: `Holder ${h.sku} lists the ${a.device.make} ${a.device.model}${hit.best ? ", marked best fit by RAM" : ""}.` } : null;
  }
  if (a.deviceType) {
    return h.deviceTypes.some((t) => same(t, a.deviceType)) ? { rule: "device", text: `Holder ${h.sku} is made for a ${a.deviceType}.` } : null;
  }
  return null;
}

export function baseLocation(b: EnginePart, a: Answers): Reason | null | "fail" {
  if (!a.location) return null;
  const want = a.location;
  const hit = b.locations.value.find((l) => same(l.area, want.area) && (want.spot === null || same(l.spot, want.spot)));
  return hit ? { rule: "location", text: `Base ${b.sku} mounts on ${want.spot ? `${want.area} › ${want.spot}` : want.area}.` } : "fail";
}

interface Route {
  /** Parts from the holder up to (not including) the arm */
  parts: EnginePart[];
  joins: Join[];
  /** The part the arm must join (by ball, or the arm itself when joined by holes) */
  carrier: EnginePart | null;
  /** Set when the arm joins the holder directly by hole pattern */
  arm?: EnginePart;
}

export interface AssembleResult {
  candidates: Candidate[];
  notes: string[];
}

export function assembleKits(
  catalog: Catalog,
  sales: Map<string, SaleInfo>,
  answers: Answers,
  settings: EngineSettings,
  rules: ConnectionRules,
): AssembleResult {
  const notes = new Set<string>();
  if (!answers.device && !answers.deviceType) return { candidates: [], notes: [] };

  const usable = (p: EnginePart) =>
    !p.isKit && isSold(sales, p.sku) && !(p.isLegacy && settings.hideLegacy) && !isPolePart(p.sku, p.partTypes.value) && saleChecks([p.sku], sales, answers, settings, notes).reasons.length === 0;

  const all = [...catalog.parts.values()].sort(bySku);
  const holders = all.filter((p) => p.roles.includes("holder") && usable(p) && holderFits(p, answers));
  const plates = all.filter((p) => p.roles.includes("plate") && usable(p));
  const arms = all.filter((p) => p.roles.includes("arm") && usable(p) && p.ballSize.value);
  const bases = all.filter((p) => p.roles.includes("base") && usable(p) && p.ballSize.value);

  const candidates: Candidate[] = [];
  const seen = new Set<string>();

  for (const holder of holders) {
    // Ways from the holder to an arm.
    const routes: Route[] = [];
    if (holder.ballSize.value) routes.push({ parts: [holder], joins: [], carrier: holder });
    for (const plate of plates) {
      if (plate.sku === holder.sku) continue;
      const j = holeJoin(holder, plate, rules) ?? holderPartsJoin(holder, plate, rules);
      if (j && plate.ballSize.value) routes.push({ parts: [holder, plate], joins: [j], carrier: plate });
    }
    for (const arm of arms) {
      const j = holeJoin(holder, arm, rules);
      if (j) routes.push({ parts: [holder], joins: [j], carrier: null, arm });
    }

    let tries = 0;
    for (const route of routes) {
      const armChoices = route.arm ? [route.arm] : arms;
      for (const arm of armChoices) {
        let armJoins = route.joins;
        if (!route.arm) {
          const j = ballJoin(route.carrier!, arm, rules);
          if (!j) continue;
          armJoins = [...route.joins, j];
        }
        for (const base of bases) {
          if (++tries > MAX_TRIES_PER_HOLDER || candidates.length >= MAX_ASSEMBLED) break;
          if (route.parts.some((p) => p.sku === base.sku) || base.sku === arm.sku) continue;
          const bj = ballJoin(arm, base, rules);
          if (!bj) continue;
          const loc = baseLocation(base, answers);
          if (loc === "fail") continue;
          const drill = drillingCheck(base, answers, settings);
          if (drill && !drill.ok) continue;

          const parts = [...route.parts, arm, base];
          const key = parts.map((p) => p.sku).sort().join("+");
          if (seen.has(key)) continue;
          seen.add(key);

          const joins = [...armJoins, bj];
          const lineSkus = parts.map((p) => p.sku);
          const labels = saleChecks(lineSkus, sales, answers, settings, notes).labels;
          const stock = lineSkus.map((s) => sales.get(s)!.availableForSale);
          const prices = lineSkus.map((s) => sales.get(s)!.price?.[answers.market] ?? null);
          const reasons: Reason[] = [
            holderFits(holder, answers)!,
            ...joins.map((j) => ({ rule: `join:${j.rule}`, text: j.text, data: j.data })),
            ...(loc ? [loc] : []),
            ...(drill ? [{ ...drill.reason, text: `Base ${base.sku}: ${drill.reason.text.charAt(0).toLowerCase()}${drill.reason.text.slice(1)}` }] : []),
            { rule: "assembled", text: `Assembled by the Builder from ${parts.length} parts GPS City sells; every join above is proven by a connection rule.` },
          ];
          candidates.push({
            sku: key,
            title: `Assembled: ${parts.map((p) => p.sku).join(" + ")}`,
            source: "assembled",
            parts: parts.map((p) => ({ sku: p.sku, title: p.title, roles: p.roles })),
            lines: lineSkus.map((sku) => ({ sku, variantId: sales.get(sku)!.variantIds[0] })),
            labels: [...labels, "Assembled"],
            reasons,
            facts: {
              inStock: stock.includes(false) ? false : stock.includes(null) ? null : true,
              ramBestFit: !!holder.devices.value.find((d) => answers.device && same(d.make, answers.device.make) && same(d.model, answers.device.model))?.best,
              price: prices.includes(null) ? null : prices.reduce<number>((t, p) => t + (p ?? 0), 0),
              isPoleKit: false,
              armLength: arm.armLength,
            },
          });
        }
      }
    }
  }
  if (candidates.length >= MAX_ASSEMBLED) notes.add(`Only the first ${MAX_ASSEMBLED} assembled kits were built.`);
  return { candidates, notes: [...notes] };
}

/**
 * Add assembled kits to a selection when RAM's kits give fewer than three.
 * Shoppers see them only when assembledKits is "live"; the Kit tester also
 * sees them when it's "tester_only".
 */
export function withAssembledKits(
  result: SelectResult,
  catalog: Catalog,
  sales: Map<string, SaleInfo>,
  answers: Answers,
  settings: EngineSettings,
  rules: ConnectionRules,
  audience: Audience,
): SelectResult {
  if (settings.assembledKits === "off" || result.eligible.length >= 3) return result;
  if (settings.assembledKits === "tester_only" && audience === "shopper") return result;
  const a = assembleKits(catalog, sales, answers, settings, rules);
  const notes = [...result.notes, ...a.notes.filter((n) => !result.notes.includes(n))];
  if (a.candidates.length && settings.assembledKits === "tester_only") notes.push("Assembled kits are shown in the Kit tester only, until GPS City approves the connection rules.");
  return { ...result, eligible: [...result.eligible, ...a.candidates], stages: { ...result.stages, eligible: result.eligible.length + a.candidates.length }, notes };
}
