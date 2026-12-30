// Can a kit that GPS City sells as ONE product also be sold as its separate parts?
// Shoppers may then leave a part out ("Remove from kit?" on the results screen).
//
// Selling the parts must give the whole kit. RAM's parts lists have no quantities
// ("Double Ball Mount with Two Round Plates" lists one plate) and sometimes miss a
// part, such as the holder. So this says no whenever the list may be incomplete:
// the kit is then only sold whole.

import type { Role } from "../../engine/types";

export interface KitToSeparate {
  /** RAM's own name */
  title: string;
  poleKit: boolean;
  /** RAM says which devices it is for */
  forDevice: boolean;
  parts: Array<{ title: string | null; roles: Role[]; /** GPS City sells it on its own */ sold: boolean }>;
}

/** The kit's name says something comes twice. "Double Ball Mount" is only the kind of mount. */
const TWICE = /\b(two|dual|pair|set of)\b|\(\d+\)|\bdouble\b(?! (ball|socket|u-bolt|swing|stud|snap-link)\b)/i;
/** Joins two other parts, whatever its role. */
const JOINS_TWO = /\bdouble (ball|socket)\b/i;
const BALL = /\bball\b/i;
const SOCKET = /\b(socket|arm)\b/i;

export function canSeparate({ title, poleKit, forDevice, parts }: KitToSeparate): boolean {
  if (parts.length < 2 || !parts.every((p) => p.sold)) return false;
  const has = (...roles: Role[]) => parts.some((p) => roles.some((role) => p.roles.includes(role)));
  if (TWICE.test(title) && !parts.some((p) => TWICE.test(p.title ?? ""))) return false;

  if (poleKit) return has("lower_pole") && has("upper_pole") && (!forDevice || has("holder"));

  // Two balls can't hold each other: the arm between them is missing.
  const named = (which: RegExp) => parts.filter((p) => which.test(p.title ?? ""));
  if (named(BALL).length > 1 && !has("arm") && !named(SOCKET).length) return false;

  // An arm holds a ball at each end; only the plate may be fixed to the arm itself.
  // A holder without a ball, or a knob, is not an end.
  const joins = parts.filter((p) => p.roles.includes("arm") || JOINS_TWO.test(p.title ?? ""));
  if (joins.length) {
    const balls = parts.filter((p) => !joins.includes(p) && (BALL.test(p.title ?? "") || (p.roles.includes("base") && !p.roles.includes("holder")))).length;
    const fixed = joins.filter((p) => /\bplate\b/i.test(p.title ?? "")).length;
    const needed = joins.some((p) => JOINS_TWO.test(p.title ?? "")) ? 2 : 1;
    if (parts.length - joins.length < 2 || balls + fixed < needed) return false;
  }
  // Without a holder in the list, only an arm with both its ends shows that nothing is missing.
  return !forDevice || has("holder", "case") || joins.length > 0;
}
