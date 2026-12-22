// Admin screen 9 (R14), Component types: which of RAM's part types each group
// shoppers see holds, how many parts GPS City sells with each, and the part
// types in no group ("unmapped"): shoppers can't find those parts by type on
// the Component path. Labels are matched exactly, as the shopper questions do.

import type { FactsList } from "./facts";
import type { QuestionFlow } from "./flow";

export interface LabelCount {
  label: string;
  /** Loose parts GPS City sells with this RAM part type */
  parts: number;
}

export interface ComponentMap {
  groups: Array<{ id: string; name: string; labels: LabelCount[]; /** Parts in the group (a part counts once) */ parts: number }>;
  /** RAM part types in no group, most parts first */
  unmapped: LabelCount[];
  /** Parts with at least one part type in no group (a part counts once) */
  unmappedParts: number;
  /** Loose parts on the Component path */
  parts: number;
  /** Parts RAM gives no part type for */
  noType: number;
}

const byText = (a: string, b: string) => a.localeCompare(b, "en", { sensitivity: "base", numeric: true });

export function componentMap(flow: QuestionFlow, facts: FactsList): ComponentMap {
  const count = new Map<string, number>();
  let noType = 0;
  for (const c of facts.components) {
    const types = [...new Set(c.partTypes)];
    if (!types.length) noType++;
    for (const t of types) count.set(t, (count.get(t) ?? 0) + 1);
  }
  const inGroup = new Set<string>();
  const groups = flow.componentGroups.map((g) => {
    const labels = new Set(g.ramLabels);
    for (const l of labels) inGroup.add(l);
    const parts = facts.components.filter((c) => c.partTypes.some((t) => labels.has(t))).length;
    return { id: g.id, name: g.name.en, labels: g.ramLabels.map((label) => ({ label, parts: count.get(label) ?? 0 })), parts };
  });
  const unmapped = [...count]
    .filter(([label]) => !inGroup.has(label))
    .map(([label, parts]) => ({ label, parts }))
    .sort((a, b) => b.parts - a.parts || byText(a.label, b.label));
  const unmappedParts = facts.components.filter((c) => c.partTypes.some((t) => !inGroup.has(t))).length;
  return { groups, unmapped, unmappedParts, parts: facts.components.length, noType };
}

/** The Overview's "needs attention" line, or null when every part type is in a group. */
export function unmappedMessage(map: ComponentMap): string | null {
  const n = map.unmapped.length;
  if (!n) return null;
  const parts = map.unmappedParts;
  const names = map.unmapped.slice(0, 3).map((u) => `"${u.label}"`).join(", ") + (n > 3 ? ` and ${n - 3} more` : "");
  return `${n} RAM part type${n === 1 ? " isn't" : "s aren't"} in a component group (${names}), so shoppers can't find ${parts === 1 ? "that part" : `those ${parts.toLocaleString("en-US")} parts`} by type.`;
}
