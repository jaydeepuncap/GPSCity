// Two small parts of the Products list, in the reference style (approved):
// quick views above the search (like tabs, with counts), and the bar under the
// table ("1–10 of N" with Previous / Next).
//
// Shopify's App Home web components v2.0 have no tabs component, so the quick
// views are clickable chips (s-clickable-chip, "Interactive filters"). Each one
// sets the same filters as "Add filter" does, so the address, the chips under
// the search and the export all follow it.

import { num } from "../../lib/format";
import { GROUP_ORDER, NO_GROUPS } from "./labels";
import type { Filter, GroupChoices } from "./types";

type View = { filter: Filter; label: string; groups: GroupChoices };

/** The quick views. The counts are the server's per-filter counts, which follow the search (worker/products/list.ts). */
export const QUICK_VIEWS: View[] = [
  { filter: "all", label: "All", groups: NO_GROUPS },
  { filter: "kits", label: "Kits", groups: { ...NO_GROUPS, type: ["kits"] } },
  { filter: "parts", label: "Parts", groups: { ...NO_GROUPS, type: ["parts"] } },
  { filter: "gps_only", label: "GPS City only", groups: { ...NO_GROUPS, type: ["gps_only"] } },
  { filter: "problems", label: "Link problems", groups: { ...NO_GROUPS, attention: ["problems"] } },
  { filter: "hidden", label: "Hidden", groups: { ...NO_GROUPS, attention: ["hidden"] } },
];

/** True when the chosen filters are exactly this view's (any other mix, from "Add filter", selects no view). */
function isView(groups: GroupChoices, view: View): boolean {
  return GROUP_ORDER.every((g) => {
    const a = [...(groups[g] as string[])].sort();
    const b = [...(view.groups[g] as string[])].sort();
    return a.length === b.length && a.every((v, i) => v === b[i]);
  });
}

export function QuickViews({ groups, counts, onChange }: { groups: GroupChoices; counts: Record<Filter, number> | null; onChange: (g: GroupChoices) => void }) {
  return (
    <s-stack direction="inline" gap="small-200" data-quick-views>
      {QUICK_VIEWS.map((v) => {
        const on = isView(groups, v);
        const count = counts ? num(counts[v.filter]) : null;
        return (
          <s-clickable-chip
            key={v.filter}
            color={on ? "strong" : "base"}
            accessibilityLabel={`${v.label}${count !== null ? `, ${count} products` : ""}${on ? ", selected" : ""}`}
            onClick={() => !on && onChange(v.groups)}
            data-view={v.filter}
            data-selected={on ? "true" : undefined}
          >
            {on && <s-icon slot="graphic" type="check" />}
            {count !== null ? `${v.label} ${count}` : v.label}
          </s-clickable-chip>
        );
      })}
    </s-stack>
  );
}

/** "1–10 of 4,423" with Previous / Next (Shopify's buttons), under the table. */
export function PageBar({
  page,
  pageSize,
  total,
  disabled,
  onPrevious,
  onNext,
}: {
  page: number;
  pageSize: number;
  total: number;
  disabled: boolean;
  onPrevious: () => void;
  onNext: () => void;
}) {
  const from = (page - 1) * pageSize + 1;
  const to = Math.min(page * pageSize, total);
  const hasPrevious = page > 1;
  const hasNext = to < total;
  return (
    <s-box padding="base" data-page-bar>
      <s-grid gridTemplateColumns="1fr auto" gap="base" alignItems="center">
        <s-text>{`${num(from)}–${num(to)} of ${num(total)}`}</s-text>
        <s-stack direction="inline" gap="small-200">
          <s-button icon="chevron-left" accessibilityLabel="Previous page" disabled={disabled || !hasPrevious || undefined} onClick={onPrevious} data-action="previous">
            Previous
          </s-button>
          <s-button accessibilityLabel="Next page" disabled={disabled || !hasNext || undefined} onClick={onNext} data-action="next">
            Next
          </s-button>
        </s-stack>
      </s-grid>
    </s-box>
  );
}
