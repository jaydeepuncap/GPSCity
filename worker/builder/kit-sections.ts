// Which section of the results screen a kit's part goes in. The names and
// descriptions of the sections are the storefront's; here only the choice.
//
// Decided from the part's roles (engine/catalog.ts). RAM's own product name is
// used only for what a role can't say: a pole kit's vehicle base (some have no
// role, and a round plate at the top of a pole also has the role "base"), a
// laptop tray, and swing arms. Anything unclear is "other": never a guess.

import type { Role } from "../../engine/types";

/** In the order the sections are shown. */
export const SECTIONS = ["vehicle_base", "lower_pole", "upper_pole_swing", "upper_pole", "laptop_tray", "holder", "base", "arm", "other"] as const;
export type Section = (typeof SECTIONS)[number];

export interface SectionPart {
  title: string | null;
  roles: Role[];
  /** For a small kit bought as one part: what it is made of */
  madeOf?: SectionPart[];
}

const VEHICLE_BASE = /\b(vehicle|laptop)\b.*\bbase\b/i;

function sectionOf({ title, roles, madeOf }: SectionPart, poleKit: boolean, swingArms: boolean): Section {
  // Several parts in one, such as a base with its arm: the first section one of them belongs to.
  if (madeOf?.length) {
    const own = madeOf.map((one) => sectionOf(one, poleKit, swingArms));
    return SECTIONS.find((section) => own.includes(section))!;
  }
  const is = (role: Role) => roles.includes(role);
  if (poleKit) {
    // RAM doesn't say "upper" or "lower" for every pole; its name then does.
    const named = (which: RegExp) => is("pole") && which.test(title ?? "");
    if (named(/\bupper pole\b/i)) return swingArms ? "upper_pole_swing" : "upper_pole";
    if (named(/\blower pole\b/i)) return "lower_pole";
    if (is("upper_pole")) return swingArms ? "upper_pole_swing" : "upper_pole";
    if (is("lower_pole")) return "lower_pole";
    if (is("holder")) return /\blaptop\b/i.test(title ?? "") ? "laptop_tray" : "holder";
    if (is("arm")) return "arm";
    // Plates in a pole kit sit at the top, so they are never its base.
    if (!is("plate") && (is("base") || !roles.length) && VEHICLE_BASE.test(title ?? "")) return "vehicle_base";
    return "other";
  }
  if (is("holder") || is("case")) return "holder";
  if (is("arm")) return "arm";
  if (is("base") || is("plate")) return "base"; // Plates: Nil's decision, 29 Dec 2026.
  return "other";
}

/** The parts with their section, in the order they are shown. */
export function withSections<T extends SectionPart>(parts: T[], poleKit: boolean): Array<T & { section: Section }> {
  const swingArms = parts.flatMap((p) => p.madeOf ?? [p]).some((p) => p.roles.includes("upper_pole") && /\bswing arms?\b/i.test(p.title ?? ""));
  return parts
    .map((p) => ({ ...p, section: sectionOf(p, poleKit, swingArms) }))
    .sort((a, b) => SECTIONS.indexOf(a.section) - SECTIONS.indexOf(b.section));
}
