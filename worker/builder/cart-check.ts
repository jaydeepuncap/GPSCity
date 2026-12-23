// P11: check before add to cart. Everything is worked out again on the server
// from the shopper's answers (never from the browser's list of parts), then
// checked LIVE with Shopify. Any problem → no lines at all (never a partial
// kit), each problem named. Approved: plain cart lines, each with a hidden
// "_kit" property (Shopify hides properties starting with "_" at checkout).

import type { FactsList } from "../../engine/questions/facts";
import { nextStep, type ChosenAnswer } from "../../engine/questions/next-step";
import type { CartLine, Market } from "../../engine/types";
import type { AdminGql } from "../matching/bulk";
import { searchPartForCart } from "./part-search-data";
import { getFactsData } from "./question-facts-data";
import { getPublishedFlow } from "./question-flow-store";
import { otherOptionsFor, SHOPPER_MAX_KITS, stepResults } from "./shopper-view";

export const MAX_QUANTITY = 10;
const MARKETS: Market[] = ["US", "CA"];
const SHOPPER_PATHS = new Set<string>(["device", "vehicle"]);

export type CartRequest =
  | { kind: "kit"; path: string; market: Market; chosen: ChosenAnswer[]; kit: string; quantity: number }
  | { kind: "swap"; path: string; market: Market; chosen: ChosenAnswer[]; kit: string; part: string; replacement: string; quantity: number }
  | { kind: "part"; sku: string; quantity: number };

const KEYS: Record<CartRequest["kind"], string[]> = {
  kit: ["kind", "path", "market", "chosen", "kit", "quantity"],
  swap: ["kind", "path", "market", "chosen", "kit", "part", "replacement", "quantity"],
  part: ["kind", "sku", "quantity"],
};
const text = (v: unknown, max: number): string | null => (typeof v === "string" && v.trim() && v.trim().length <= max ? v.trim() : null);

export function parseCartRequest(body: unknown): CartRequest | { error: string } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return { error: "Send the request as JSON." };
  const b = body as Record<string, unknown>;
  const kind = b.kind as CartRequest["kind"];
  if (typeof kind !== "string" || !Object.hasOwn(KEYS, kind)) return { error: 'kind must be "kit", "swap" or "part".' };
  const extra = Object.keys(b).find((k) => !KEYS[kind].includes(k));
  if (extra) return { error: `Unknown field: ${extra.slice(0, 40)}.` };
  const quantity = b.quantity ?? 1;
  if (typeof quantity !== "number" || !Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QUANTITY) return { error: `quantity must be a whole number from 1 to ${MAX_QUANTITY}.` };
  if (kind === "part") {
    const sku = text(b.sku, 100);
    return sku ? { kind, sku, quantity } : { error: "Say which part (sku)." };
  }
  const path = text(b.path, 40);
  if (!path) return { error: "path must be a path name, e.g. device." };
  if (!MARKETS.includes(b.market as Market)) return { error: "market must be US or CA." };
  if (!Array.isArray(b.chosen) || b.chosen.length > 30) return { error: "chosen must be a list of answers." };
  const chosen: ChosenAnswer[] = [];
  for (const x of b.chosen) {
    const question = text((x as Record<string, unknown>)?.question, 100);
    const option = text((x as Record<string, unknown>)?.option, 200);
    if (!question || !option) return { error: "Each answer needs a question id and an answer id." };
    chosen.push({ question, option });
  }
  const kit = text(b.kit, 200);
  if (!kit) return { error: "Say which kit (kit)." };
  if (kind === "kit") return { kind, path, market: b.market as Market, chosen, kit, quantity };
  const part = text(b.part, 100);
  const replacement = text(b.replacement, 100);
  if (!part || !replacement) return { error: "Say which part is swapped (part) and for what (replacement)." };
  return { kind, path, market: b.market as Market, chosen, kit, part, replacement, quantity };
}

/** What Shopify says about each variant right now. */
export interface LiveVariant {
  exists: boolean;
  active: boolean;
  availableForSale: boolean;
}
export type LiveVariants = (variantIds: string[]) => Promise<Map<string, LiveVariant>>;

/** The live check with Shopify's Admin API (2026-10, read_products): one request for every line. */
export function shopifyLiveVariants(gql: AdminGql): LiveVariants {
  return async (ids) => {
    const data = await gql<{ nodes: Array<{ id?: string; availableForSale?: boolean; product?: { status?: string } } | null> }>(
      `query CartCheck($ids: [ID!]!) { nodes(ids: $ids) { ... on ProductVariant { id availableForSale product { status } } } }`,
      { ids },
    );
    const out = new Map<string, LiveVariant>();
    ids.forEach((id, i) => {
      const n = data.nodes[i];
      out.set(id, n?.id ? { exists: true, active: n.product?.status === "ACTIVE", availableForSale: n.availableForSale === true } : { exists: false, active: false, availableForSale: false });
    });
    return out;
  };
}

export interface CartLineOut {
  /** For /cart/add.js: the numeric variant ID */
  id: number;
  variantId: string;
  sku: string;
  quantity: number;
  /** Hidden at checkout (starts with "_"); absent for a part, or a kit sold as one product, added from search */
  properties?: { _kit: string };
}
export type CartCheck =
  | { ok: true; lines: CartLineOut[] }
  | { ok: false; problems: Array<{ sku: string | null; reason: string }>; message: string; retry?: boolean };

const NOT_OFFERED = "This is no longer offered for these answers. Please look at your results again.";
const fail = (reason: string, sku: string | null = null): CartCheck => ({ ok: false, problems: [{ sku, reason }], message: reason });

/** Work out the lines again on the server, then check every one live with Shopify. */
export async function checkCart(db: D1Database, req: CartRequest, live: LiveVariants): Promise<CartCheck> {
  let lines: CartLine[];
  let kitLabel: string | null = null;

  if (req.kind === "part") {
    const p = await searchPartForCart(db, req.sku);
    if (!p.ok) return fail(p.reason, req.sku);
    lines = p.lines;
    // A kit sold as its parts: the shared label keeps its lines together.
    if (p.soldAs === "parts") kitLabel = req.sku;
  } else {
    if (!SHOPPER_PATHS.has(req.path)) return fail("That path isn't available.");
    const [published, data] = await Promise.all([getPublishedFlow(db), getFactsData(db)]);
    const facts: FactsList = data.facts[req.market];
    const step = nextStep({ flow: published.flow, path: req.path, facts, chosen: req.chosen, enabledPaths: data.settings.enabledPaths });
    if (req.kind === "kit") {
      const { results } = await stepResults(db, step, req.path, facts);
      const kit = (results?.ranked ?? []).slice(0, SHOPPER_MAX_KITS).find((k) => k.sku === req.kit);
      if (!kit) return fail(NOT_OFFERED, req.kit);
      lines = kit.lines;
      kitLabel = kit.sku;
    } else {
      if (data.settings.assembledKits !== "live") return fail("Other options aren't available yet.");
      const out = await otherOptionsFor(db, step, facts, req.kit, req.part, "shopper");
      const option = out.kind === "ok" ? out.result.options.find((o) => o.sku === req.replacement) : undefined;
      if (!option) return fail(NOT_OFFERED, req.replacement);
      lines = option.lines;
      kitLabel = `${req.kit} with ${req.replacement} instead of ${req.part}`;
    }
  }

  // Live with Shopify: every line must still exist, be Active and be for sale.
  const ids = [...new Set(lines.map((l) => l.variantId))];
  let now: Map<string, LiveVariant>;
  try {
    now = await live(ids);
  } catch (err) {
    console.warn(`[cart-check] Shopify couldn't be asked: ${err instanceof Error ? err.message.slice(0, 200) : "unknown error"}`);
    return { ok: false, problems: [], message: "We couldn't check the stock just now. Please try again.", retry: true };
  }
  const problems: Array<{ sku: string; reason: string }> = [];
  for (const l of lines) {
    const v = now.get(l.variantId);
    if (!v?.exists || !v.active) problems.push({ sku: l.sku, reason: `${l.sku} is no longer sold.` });
    else if (!v.availableForSale) problems.push({ sku: l.sku, reason: `${l.sku} is sold out.` });
  }
  if (problems.length) {
    return { ok: false, problems, message: `${problems.map((p) => p.reason).join(" ")} Nothing was added to your cart.` };
  }
  return {
    ok: true,
    lines: lines.map((l) => ({
      id: Number(l.variantId.split("/").pop()),
      variantId: l.variantId,
      sku: l.sku,
      quantity: req.quantity,
      ...(kitLabel ? { properties: { _kit: kitLabel } } : {}),
    })),
  };
}
