// Rules engine (R3), P9: "See other options" — swap one part of a result kit
// for another part GPS City sells that still connects.
//
// Approved rules (Nil, P9):
//  - Every replacement must CONNECT, by an enabled connection rule, to every
//    part the original connected to (rules.ts joinBetween). If RAM's data
//    doesn't prove how the original connects, no swap is offered for it.
//  - A swap means buying the kit as separate parts, so every other part of the
//    kit must be sold on its own and pass the sale checks.
//  - The replacement passes the same checks as an assembled kit's parts: sold
//    (Active), not Legacy when Legacy is hidden, not a pole part, not
//    discontinued / hidden special order / linked twice / not sold in the
//    market, not hidden by staff. A holder must fit the shopper's device; a base
//    must suit their location, drilling answer and (Vehicle path) vehicle.
//  - Pole kits can't be changed in v1. Cases aren't swapped.
// Who sees swaps follows Settings → Assembled kits (decided by the caller).
// Pure: no Shopify, no database.

import type { Catalog } from "./catalog";
import { isPolePart } from "./catalog";
import { baseLocation, holderFits } from "./assemble";
import { appliesTo } from "./rank";
import { joinBetween, type ConnectionRules } from "./rules";
import { drillingCheck, isSold, saleChecks, vehicleCheck } from "./select";
import type { Answers, Candidate, CartLine, EnginePart, EngineSettings, PinHide, Reason, Role, SaleInfo } from "./types";

export const MAX_SWAPS = 10;
const SWAP_ROLES: Role[] = ["holder", "plate", "arm", "base"];
const ROLE_NAME: Record<string, string> = { holder: "holder", plate: "plate", arm: "arm", base: "base" };

export interface SwapInput {
  /** The result kit, as the Builder offered it */
  kit: Candidate;
  /** The part to replace (one of kit.parts) */
  partSku: string;
  catalog: Catalog;
  sales: Map<string, SaleInfo>;
  /** The answers the kit was found with */
  answers: Answers;
  settings: EngineSettings;
  rules: ConnectionRules;
  pins: PinHide[];
}

export interface SwapOption {
  sku: string;
  title: string;
  roles: Role[];
  /** The whole kit's cart lines after the swap, one per part */
  lines: CartLine[];
  /** e.g. "Special order" (for any line) */
  labels: string[];
  /** Why it fits: its own fit, then every proven join */
  reasons: Reason[];
  facts: { inStock: boolean | null; armLength: string | null };
}

export type SwapRefusal = "pole_kit" | "part_not_in_kit" | "not_swappable" | "join_not_proven" | "not_sold_as_parts";

export interface SwapResult {
  replaces: string;
  role: Role | null;
  options: SwapOption[];
  /** Why no swap can be offered at all; null when the search ran (it may still find none) */
  refused: { code: SwapRefusal; text: string } | null;
  /** How many parts of that role passed every check, before the limit of 10 */
  found: number;
}

const stockOrder = (v: boolean | null) => (v === true ? 0 : v === null ? 1 : 2);

export function otherOptions(input: SwapInput): SwapResult {
  const { kit, partSku, catalog, sales, answers, settings, rules } = input;
  const refuse = (code: SwapRefusal, text: string, role: Role | null = null): SwapResult => ({ replaces: partSku, role, options: [], refused: { code, text }, found: 0 });

  if (kit.facts.isPoleKit) return refuse("pole_kit", "This kit can't be changed: RAM's data doesn't describe how its poles join.");
  const inKit = kit.parts.find((p) => p.sku === partSku);
  if (!inKit) return refuse("part_not_in_kit", `${partSku} isn't part of this kit.`);
  const role = SWAP_ROLES.find((r) => inKit.roles.includes(r)) ?? null;
  const original = catalog.parts.get(partSku);
  if (!role || !original) return refuse("not_swappable", `${partSku} can't be swapped.`, role);

  // The parts the original is proven to connect to: a replacement must connect to all of them.
  const others = kit.parts.filter((p) => p.sku !== partSku).map((p) => catalog.parts.get(p.sku));
  if (others.some((p) => !p)) return refuse("not_swappable", "RAM's data is missing a part of this kit.", role);
  const neighbours = (others as EnginePart[]).filter((n) => joinBetween(original, n, rules));
  if (!neighbours.length) return refuse("join_not_proven", `RAM's data doesn't prove how ${partSku} connects, so other options can't be offered.`, role);

  // Every other part must be sold on its own (a swap buys the kit as parts).
  const hides = new Set(input.pins.filter((p) => p.action === "hide" && appliesTo(p, answers)).map((p) => p.kitSku));
  const ignored = new Set<string>();
  for (const p of others as EnginePart[]) {
    if (!isSold(sales, p.sku) || hides.has(p.sku) || saleChecks([p.sku], sales, answers, settings, ignored).reasons.length) {
      return refuse("not_sold_as_parts", "This kit can only be bought as one product, so its parts can't be swapped.", role);
    }
  }

  const inKitSkus = new Set(kit.parts.map((p) => p.sku));
  const found: SwapOption[] = [];
  for (const c of catalog.parts.values()) {
    if (!c.roles.includes(role) || inKitSkus.has(c.sku) || c.isKit) continue;
    if (!isSold(sales, c.sku) || hides.has(c.sku) || (c.isLegacy && settings.hideLegacy) || isPolePart(c.sku, c.partTypes.value)) continue;
    if (saleChecks([c.sku], sales, answers, settings, ignored).reasons.length) continue;

    const fit: Reason[] = [];
    if (role === "holder") {
      const h = holderFits(c, answers);
      if (!h) continue;
      fit.push(h);
    }
    if (role === "base") {
      const loc = baseLocation(c, answers);
      if (loc === "fail") continue;
      if (loc) fit.push(loc);
      const drill = drillingCheck(c, answers, settings);
      if (drill && !drill.ok) continue;
      if (drill) fit.push({ ...drill.reason, text: `Base ${c.sku}: ${drill.reason.text.charAt(0).toLowerCase()}${drill.reason.text.slice(1)}` });
      const veh = vehicleCheck(c, answers);
      if (veh && !veh.ok) continue;
      if (veh) fit.push({ ...veh.reason, text: `Base ${c.sku}: ${veh.reason.text.charAt(0).toLowerCase()}${veh.reason.text.slice(1)}` });
    }
    const joins = neighbours.map((n) => joinBetween(c, n, rules));
    if (joins.some((j) => !j)) continue;

    const lineSkus = [...kit.parts.map((p) => (p.sku === partSku ? c.sku : p.sku))];
    const stock = lineSkus.map((s) => sales.get(s)!.availableForSale);
    found.push({
      sku: c.sku,
      title: c.title,
      roles: [...c.roles],
      lines: lineSkus.map((sku) => ({ sku, variantId: sales.get(sku)!.variantIds[0] })),
      labels: saleChecks(lineSkus, sales, answers, settings, ignored).labels,
      reasons: [
        ...fit,
        ...joins.map((j) => ({ rule: `join:${j!.rule}`, text: j!.text, data: j!.data })),
        { rule: "swap", text: `Replaces ${ROLE_NAME[role]} ${partSku}; every join above is proven by a connection rule.` },
      ],
      facts: { inStock: stock.includes(false) ? false : stock.includes(null) ? null : true, armLength: c.armLength },
    });
  }

  // In stock first; for arms the standard (medium) length next; then part number, so the order never changes.
  const medium = (o: SwapOption) => ((o.facts.armLength ?? "").trim().toLowerCase() === "medium" ? 0 : 1);
  found.sort((a, b) => stockOrder(a.facts.inStock) - stockOrder(b.facts.inStock) || (role === "arm" ? medium(a) - medium(b) : 0) || (a.sku < b.sku ? -1 : a.sku > b.sku ? 1 : 0));
  return { replaces: partSku, role, options: found.slice(0, MAX_SWAPS), refused: null, found: found.length };
}
