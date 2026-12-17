// Rules engine (R3): connection rules. RAM's data never says which parts
// connect, so these are OUR rules (Uncap + GPS City), stored as data so staff
// can switch them on or off in the Rules screen. Every join must be proven by
// an enabled rule; a missing value means "not proven", never guessed.
//
// Assumption (needs checking with RAM): a socket arm takes the SAME ball size
// at both ends. RAM describes arm ends separately for only 10 products, in free
// text. This is one reason assembled kits are Kit-tester-only by default.

import type { Catalog } from "./catalog";
import type { EngineKit, EnginePart, Reason, Source } from "./types";

export type RuleId = "ball_size" | "hole_pattern" | "holder_parts";

export interface ConnectionRules {
  /** Arm ↔ base / plate / holder: the same ball size, both known */
  ball_size: boolean;
  /** Holder ↔ plate or arm: at least one shared screw-hole pattern (AMPS, VESA…) */
  hole_pattern: boolean;
  /** A holder that lists its own ball plate joins through it */
  holder_parts: boolean;
}

export const DEFAULT_RULES: ConnectionRules = { ball_size: true, hole_pattern: true, holder_parts: true };

export const RULE_LABELS: Record<RuleId, string> = {
  ball_size: "Same ball size",
  hole_pattern: "Shared screw-hole pattern",
  holder_parts: "Holder's own parts list",
};

export interface Join {
  a: string;
  b: string;
  rule: RuleId;
  text: string;
  data: NonNullable<Reason["data"]>;
}

const roleName = (p: EnginePart): string => {
  const r = p.roles;
  if (r.includes("holder")) return "Holder";
  if (r.includes("arm")) return "Arm";
  if (r.includes("plate")) return "Plate";
  if (r.includes("base")) return "Base";
  return "Part";
};

const datum = (sku: string, field: string, value: unknown, source: Source) => ({ sku, field, value, source });

/** Same ball size, both known. */
export function ballJoin(a: EnginePart, b: EnginePart, rules: ConnectionRules): Join | null {
  if (!rules.ball_size) return null;
  const x = a.ballSize.value;
  const y = b.ballSize.value;
  if (!x || !y || x !== y) return null;
  const size = x === "SNAP-LINK" ? "Snap-Link" : `${x} ball`;
  return {
    a: a.sku,
    b: b.sku,
    rule: "ball_size",
    text: `${roleName(a)} ${a.sku} and ${roleName(b).toLowerCase()} ${b.sku} are both ${size} size.`,
    data: [datum(a.sku, "ballSize", x, a.ballSize.source), datum(b.sku, "ballSize", y, b.ballSize.source)],
  };
}

/** At least one shared screw-hole pattern. */
export function holeJoin(a: EnginePart, b: EnginePart, rules: ConnectionRules): Join | null {
  if (!rules.hole_pattern) return null;
  const shared = a.holePatterns.value.filter((h) => b.holePatterns.value.includes(h));
  if (!shared.length) return null;
  return {
    a: a.sku,
    b: b.sku,
    rule: "hole_pattern",
    text: `${roleName(a)} ${a.sku} joins ${roleName(b).toLowerCase()} ${b.sku} by the shared ${shared[0]} pattern.`,
    data: [datum(a.sku, "holePatterns", shared[0], a.holePatterns.source), datum(b.sku, "holePatterns", shared[0], b.holePatterns.source)],
  };
}

/** The holder lists this part among its own parts. */
export function holderPartsJoin(holder: EnginePart, part: EnginePart, rules: ConnectionRules): Join | null {
  if (!rules.holder_parts || !holder.components.includes(part.sku)) return null;
  return {
    a: holder.sku,
    b: part.sku,
    rule: "holder_parts",
    text: `Holder ${holder.sku} lists ${part.sku} as one of its own parts.`,
    data: [datum(holder.sku, "components", part.sku, "ram")],
  };
}

type R = "holder" | "plate" | "arm" | "base";
/** Which roles sit next to each other in a mount, and which rules can join them. */
const ADJACENT: Array<[R, R, Array<"ball" | "hole" | "holder_parts">]> = [
  ["holder", "plate", ["hole", "holder_parts"]],
  ["holder", "arm", ["ball", "hole"]],
  ["plate", "arm", ["ball"]],
  ["arm", "base", ["ball"]],
];

/** The proven join between two parts that sit next to each other, or null. */
export function joinBetween(a: EnginePart, b: EnginePart, rules: ConnectionRules): Join | null {
  for (const [r1, r2, how] of ADJACENT) {
    for (const [x, y] of [
      [a, b],
      [b, a],
    ] as const) {
      if (!x.roles.includes(r1) || !y.roles.includes(r2)) continue;
      for (const h of how) {
        const j = h === "ball" ? ballJoin(x, y, rules) : h === "hole" ? holeJoin(x, y, rules) : holderPartsJoin(x, y, rules);
        if (j) return j;
      }
    }
  }
  return null;
}

/**
 * Explain how the parts of a RAM kit join, using only proven joins between
 * parts that sit next to each other (holder–plate, holder–arm, plate–arm,
 * arm–base). RAM's own kits are never rejected for this; parts whose join
 * can't be proven are named.
 */
export function explainKitJoins(kit: EngineKit, catalog: Catalog, rules: ConnectionRules): Reason[] {
  if (kit.isPoleKit) {
    return [{ rule: "pole_kit", text: "Pole kit: RAM's data doesn't describe how the poles join, so it's shown only as RAM's own complete kit." }];
  }
  const parts = kit.leaves.map((s) => catalog.parts.get(s)).filter((p): p is EnginePart => !!p && p.roles.some((r) => r !== "case"));
  const reasons: Reason[] = [];
  const joined = new Set<string>();
  for (let i = 0; i < parts.length; i++) {
    for (let j = i + 1; j < parts.length; j++) {
      const join = joinBetween(parts[i], parts[j], rules);
      if (!join) continue;
      reasons.push({ rule: `join:${join.rule}`, text: join.text, data: join.data });
      joined.add(parts[i].sku).add(parts[j].sku);
    }
  }
  for (const p of parts) {
    if (parts.length > 1 && !joined.has(p.sku)) {
      reasons.push({ rule: "join:not_described", text: `How ${p.sku} joins the other parts isn't described by RAM's data (it's RAM's own kit, so it's still shown).` });
    }
  }
  return reasons;
}
