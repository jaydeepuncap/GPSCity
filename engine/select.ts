// Rules engine (R3), Part C steps 1–3: find candidate kits and filter them.
//
// Candidates:
//  (a) RAM kits GPS City sells as a kit;
//  (b) RAM kits where GPS City sells every part. A kit inside a kit counts if it
//      is sold as a kit OR all its own parts are sold (decision 9).
//  (c) assembled kits come in change 4.3.
//
// Every kit is either eligible (with "why it fits") or rejected (with every
// reason it failed). Nothing is guessed: unknown drilling counts as drilling,
// an unknown market is NOT hidden but noted as "market not checked".

import type { Catalog } from "./catalog";
import { DEFAULT_RULES, explainKitJoins, type ConnectionRules } from "./rules";
import type { Answers, Candidate, CandidateSource, CartLine, EngineKit, EnginePart, EngineSettings, Reason, Rejection, SaleInfo } from "./types";

export interface SelectResult {
  eligible: Candidate[];
  rejected: Rejection[];
  /** Counts for the Kit tester */
  stages: {
    ramKits: number;
    /** pass device/vehicle, location and drilling (before sale filters) */
    fitting: number;
    fittingSoldAsKit: number;
    fittingSoldAsKitOrParts: number;
    eligible: number;
  };
  notes: string[];
}

export const same = (a: string | null | undefined, b: string | null | undefined) => (a ?? "").trim().toLowerCase() === (b ?? "").trim().toLowerCase();

/* ---------- fit checks ---------- */

function deviceCheck(kit: EngineKit, a: Answers, catalog: Catalog): { ok: boolean; reason: Reason; bestFit: boolean } {
  if (a.device) {
    const hit = kit.devices.value.find((d) => same(d.make, a.device!.make) && same(d.model, a.device!.model));
    const name = `${a.device.make} ${a.device.model}`;
    if (!hit) {
      return {
        ok: false,
        bestFit: false,
        reason: { rule: "device", text: kit.hasDeviceList ? `Doesn't list the ${name}.` : `Has no device list, so it can't be shown for the ${name}.` },
      };
    }
    const inherited = kit.devices.source === "inherited" ? " (taken from its holder)" : kit.devices.source === "correction" ? " (staff correction)" : "";
    return {
      ok: true,
      bestFit: hit.best,
      reason: {
        rule: "device",
        text: `Lists the ${name}${inherited}${hit.best ? ", marked best fit by RAM" : ""}.`,
        data: [{ sku: kit.sku, field: "devices", value: name, source: kit.devices.source }],
      },
    };
  }
  if (a.deviceType) {
    let types = kit.deviceTypes;
    let source: "ram" | "inherited" = "ram";
    if (!types.length) {
      types = kit.leaves.flatMap((s) => (catalog.parts.get(s)?.roles.includes("holder") ? catalog.parts.get(s)!.deviceTypes : []));
      source = "inherited";
    }
    if (!types.some((t) => same(t, a.deviceType))) {
      return { ok: false, bestFit: false, reason: { rule: "device", text: `Isn't for a ${a.deviceType}.` } };
    }
    return {
      ok: true,
      bestFit: false,
      reason: { rule: "device", text: `Made for a ${a.deviceType}${source === "inherited" ? " (taken from its holder)" : ""}.`, data: [{ sku: kit.sku, field: "deviceTypes", value: a.deviceType, source }] },
    };
  }
  // The questions have already checked it: these kits all list the same models of this type. Not
  // "every model": RAM can list more on products that aren't on offer.
  if (a.anyModelOf) return { ok: true, bestFit: false, reason: { rule: "device", text: `RAM lists it for ${a.anyModelOf} models.` } };
  return { ok: true, bestFit: false, reason: { rule: "device", text: "No device chosen." } };
}

export function vehicleCheck(kit: Pick<EngineKit, "sku" | "vehicles" | "hasVehicleList">, a: Answers): { ok: boolean; reason: Reason; bestFit: boolean } | null {
  if (!a.vehicle) return null;
  const v = a.vehicle;
  const name = `${v.year} ${v.make} ${v.model}`;
  const hits = kit.vehicles.filter((x) => {
    if (!same(x.make, v.make)) return false;
    const wholeBrand = /^all\b/i.test(x.model.trim()); // e.g. "All Kenworth Trucks"
    if (!wholeBrand && !same(x.model, v.model)) return false;
    return x.yearFrom !== null && x.yearTo !== null && v.year >= x.yearFrom && v.year <= x.yearTo;
  });
  if (!hits.length) {
    return { ok: false, bestFit: false, reason: { rule: "vehicle", text: kit.hasVehicleList ? `Doesn't list the ${name}.` : `Has no vehicle list, so it can't be shown for the ${name}.` } };
  }
  const h = hits[0];
  return {
    ok: true,
    bestFit: hits.some((x) => x.best),
    reason: {
      rule: "vehicle",
      text: `Fits the ${name} (RAM lists ${h.make} ${h.model} ${h.yearFrom}–${h.yearTo}).`,
      data: [{ sku: kit.sku, field: "vehicles", value: `${h.make} ${h.model} ${h.yearFrom}-${h.yearTo}`, source: "ram" }],
    },
  };
}

function locationCheck(kit: EngineKit, a: Answers): { ok: boolean; reason: Reason } | null {
  if (!a.location) return null;
  const want = a.location;
  const name = want.spot ? `${want.area} › ${want.spot}` : want.area;
  const hit = kit.locations.value.find((l) => same(l.area, want.area) && (want.spot === null || same(l.spot, want.spot)));
  if (!hit) {
    return { ok: false, reason: { rule: "location", text: kit.locations.value.length ? `Isn't for ${name}.` : `Has no location, so it can't be shown for ${name}.` } };
  }
  const how = kit.locations.source === "inherited" ? " (taken from its parts)" : kit.locations.source === "correction" ? " (staff correction)" : "";
  return { ok: true, reason: { rule: "location", text: `Mounts on ${name}${how}.`, data: [{ sku: kit.sku, field: "locations", value: name, source: kit.locations.source }] } };
}

export function drillingCheck(kit: EnginePart, a: Answers, s: EngineSettings): { ok: boolean; reason: Reason } | null {
  if (a.drillingOk === null || a.drillingOk === undefined) return null;
  // A staff correction of "drilling" wins over RAM's mount methods.
  const drills =
    kit.drilling.source === "correction"
      ? kit.drilling.value !== "not_needed"
      : kit.drilling.value === "unknown" || kit.mountMethods.some((m) => s.drillMethods.some((d) => same(d, m)));
  const methods = kit.mountMethods.join(", ") || "not given by RAM";
  if (a.drillingOk) return { ok: true, reason: { rule: "drilling", text: `Drilling is OK (mounting: ${methods}).` } };
  if (kit.drilling.value === "unknown" && kit.drilling.source === "ram") {
    return { ok: false, reason: { rule: "drilling", text: "RAM doesn't say how it mounts, so it may need drilling." } };
  }
  if (drills) return { ok: false, reason: { rule: "drilling", text: `Needs drilling (mounting: ${methods}).` } };
  return {
    ok: true,
    reason: { rule: "drilling", text: `No drilling needed (mounting: ${methods}).`, data: [{ sku: kit.sku, field: "drilling", value: kit.drilling.value, source: kit.drilling.source }] },
  };
}

/* ---------- what GPS City sells ---------- */

/** Sold = linked to at least one ACTIVE Shopify product (P1: draft, archived and unlisted products are never offered). */
export const isSold = (sales: Map<string, SaleInfo>, sku: string) => (sales.get(sku)?.variantIds.length ?? 0) > 0;

const NOT_ACTIVE_TEXT: Record<NonNullable<SaleInfo["notActive"]>[number], string> = {
  draft: "a draft",
  archived: "archived",
  unlisted: "unlisted",
  unknown: "not Active (no status recorded)",
};

/** "RAM-X is a draft in Shopify." for a SKU linked only to products that aren't Active; null otherwise. */
export function notActiveReason(sales: Map<string, SaleInfo>, sku: string): string | null {
  const s = sales.get(sku);
  if (!s?.notActive?.length || s.variantIds.length) return null;
  return `${sku} is ${s.notActive.map((x) => NOT_ACTIVE_TEXT[x]).join(" / ")} in Shopify.`;
}

/** Lines to buy a kit as parts: each part sold, or a kit-inside-a-kit sold as a kit or as its parts. */
function partLines(kitSku: string, catalog: Catalog, sales: Map<string, SaleInfo>, path: string[] = []): { skus: string[] | null; missing: string[] } {
  const kit = catalog.kits.get(kitSku);
  if (!kit) return { skus: null, missing: [kitSku] };
  const skus: string[] = [];
  const missing: string[] = [];
  for (const c of kit.components) {
    if (isSold(sales, c)) {
      skus.push(c);
      continue;
    }
    const sub = catalog.kits.get(c);
    if (sub && sub.components.length && !path.includes(c)) {
      const r = partLines(c, catalog, sales, [...path, kitSku]);
      if (r.skus) skus.push(...r.skus);
      else missing.push(...r.missing);
    } else {
      missing.push(c);
    }
  }
  return missing.length ? { skus: null, missing: [...new Set(missing)] } : { skus, missing: [] };
}

export function saleChecks(skus: string[], sales: Map<string, SaleInfo>, a: Answers, s: EngineSettings, notes: Set<string>): { reasons: Reason[]; labels: string[] } {
  const reasons: Reason[] = [];
  const labels = new Set<string>();
  for (const sku of skus) {
    const info = sales.get(sku)!;
    if (info.variantIds.length > 1) reasons.push({ rule: "duplicate_link", text: `${sku} is linked to ${info.variantIds.length} store products; staff must choose one.` });
    if (info.availability === "discontinued") reasons.push({ rule: "discontinued", text: `${sku} is discontinued in your store.` });
    if (info.availability === "special_order") {
      if (s.specialOrder === "hide") reasons.push({ rule: "special_order", text: `${sku} is special order, and special-order products are hidden.` });
      else labels.add("Special order");
    }
    const market = info.soldIn?.[a.market];
    if (market === false) reasons.push({ rule: "market", text: `${sku} isn't sold in ${a.market === "CA" ? "Canada" : "the US"}.` });
    if (market === null || market === undefined) notes.add(`Market not checked: whether products are sold in ${a.market === "CA" ? "Canada" : "the US"} isn't known yet.`);
  }
  return { reasons, labels: [...labels] };
}

/* ---------- main ---------- */

export function selectCandidates(
  catalog: Catalog,
  sales: Map<string, SaleInfo>,
  answers: Answers,
  settings: EngineSettings,
  rules: ConnectionRules = DEFAULT_RULES,
): SelectResult {
  const eligible: Candidate[] = [];
  const rejected: Rejection[] = [];
  const notes = new Set<string>();
  const stages = { ramKits: 0, fitting: 0, fittingSoldAsKit: 0, fittingSoldAsKitOrParts: 0, eligible: 0 };

  if (!settings.enabledPaths.includes(answers.path)) {
    return { eligible, rejected, stages, notes: [`The "${answers.path}" path is switched off in Settings.`] };
  }

  const kits = [...catalog.kits.values()].sort((x, y) => (x.sku < y.sku ? -1 : x.sku > y.sku ? 1 : 0));
  for (const kit of kits) {
    stages.ramKits++;
    const fails: Reason[] = [];
    const fits: Reason[] = [];
    let bestFit = false;

    const dev = deviceCheck(kit, answers, catalog);
    (dev.ok ? fits : fails).push(dev.reason);
    bestFit ||= dev.ok && dev.bestFit;
    const veh = vehicleCheck(kit, answers);
    if (veh) {
      (veh.ok ? fits : fails).push(veh.reason);
      bestFit ||= veh.ok && veh.bestFit;
    }
    const loc = locationCheck(kit, answers);
    if (loc) (loc.ok ? fits : fails).push(loc.reason);
    const drill = drillingCheck(kit, answers, settings);
    if (drill) (drill.ok ? fits : fails).push(drill.reason);

    // Quietly skip kits that don't fit the device/vehicle at all: listing
    // 1,800+ "doesn't list your phone" rejections helps nobody.
    if (fails.some((r) => r.rule === "device" || r.rule === "vehicle")) continue;

    // What GPS City sells.
    let source: CandidateSource | null = null;
    let lineSkus: string[] = [];
    if (isSold(sales, kit.sku)) {
      source = "sold_as_kit";
      lineSkus = [kit.sku];
    } else {
      const pl = kit.components.length ? partLines(kit.sku, catalog, sales) : { skus: null, missing: [] as string[] };
      if (pl.skus) {
        source = "sold_as_parts";
        lineSkus = pl.skus;
      } else {
        // P1: name products that are linked but not Active in Shopify.
        const inactive = [kit.sku, ...pl.missing].map((s) => notActiveReason(sales, s)).filter((x): x is string => !!x);
        fails.push({
          rule: "not_sold",
          text:
            (kit.components.length
              ? `Your store doesn't sell this kit, nor these parts: ${pl.missing.join(", ")}.`
              : "Your store doesn't sell this kit, and RAM lists no parts for it.") + (inactive.length ? ` ${inactive.join(" ")}` : ""),
        });
      }
    }

    const fitOk = !fails.some((r) => r.rule === "location" || r.rule === "drilling");
    if (fitOk) {
      stages.fitting++;
      if (source === "sold_as_kit") stages.fittingSoldAsKit++;
      if (source) stages.fittingSoldAsKitOrParts++;
    }

    if (kit.isLegacy && settings.hideLegacy) fails.push({ rule: "legacy", text: '"(Legacy)" products are hidden.' });
    for (const p of kit.expansionProblems) if (source !== "sold_as_kit") fails.push({ rule: "kit_data", text: p });

    let labels: string[] = [];
    if (source) {
      const sc = saleChecks(lineSkus, sales, answers, settings, notes);
      fails.push(...sc.reasons);
      labels = sc.labels;
    }

    if (fails.length || !source) {
      rejected.push({ sku: kit.sku, title: kit.title, source, reasons: fails });
      continue;
    }

    const loose = (s: string) => ({ sku: s, title: catalog.parts.get(s)?.title ?? null, roles: catalog.parts.get(s)?.roles ?? [] });
    const inner = source === "sold_as_parts" ? lineSkus.filter((s) => !kit.leaves.includes(s)) : [];
    const lines: CartLine[] = lineSkus.map((sku) => ({ sku, variantId: sales.get(sku)!.variantIds[0] }));
    const stock = lineSkus.map((sku) => sales.get(sku)!.availableForSale);
    const prices = lineSkus.map((sku) => sales.get(sku)!.price?.[answers.market] ?? null);
    fits.push(...explainKitJoins(kit, catalog, rules));
    fits.push({
      rule: source,
      text: source === "sold_as_kit" ? "Your store sells this RAM kit as one product." : `Your store sells every part of this RAM kit (${lineSkus.length} cart lines).`,
    });
    eligible.push({
      sku: kit.sku,
      title: kit.title,
      source,
      parts: kit.leaves.map(loose),
      lines,
      ...(inner.length && { assemblies: inner.map((s) => ({ sku: s, title: catalog.kits.get(s)?.title ?? null, parts: (catalog.kits.get(s)?.leaves ?? []).map(loose) })) }),
      labels,
      reasons: fits,
      facts: {
        inStock: stock.includes(false) ? false : stock.includes(null) ? null : true,
        ramBestFit: bestFit,
        price: prices.includes(null) ? null : prices.reduce<number>((t, p) => t + (p ?? 0), 0),
        isPoleKit: kit.isPoleKit,
        armLength: kit.armLength ?? kit.leaves.map((s) => catalog.parts.get(s)).find((p) => p?.roles.includes("arm"))?.armLength ?? null,
      },
    });
  }
  stages.eligible = eligible.length;
  return { eligible, rejected, stages, notes: [...notes] };
}
