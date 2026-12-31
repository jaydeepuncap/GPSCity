// Two small parts of the Products list, in the Uncap Quote app's list style
// (approved): underline tabs with counts at the top of the card, and the bar
// under the table ("1–10 of N" with ‹ Previous / Next ›).
//
// Shopify's App Home web components v2.0 have no tabs component, so the tabs
// are the app's own buttons (light DOM, styled here, as the Quote app does).
// Each one sets the same filters as "Filter" does, so the address, the chips
// under the search and the export all follow it.

import { TAB_BAR, tabStyle } from "../../components/UnderlineTabs";
import { num } from "../../lib/format";
import { GROUP_ORDER, NO_GROUPS } from "./labels";
import type { Filter, GroupChoices } from "./types";

type View = { filter: Filter; label: string; groups: GroupChoices };

/** The quick views. The counts are the server's per-filter counts, which follow the search (worker/products/list.ts). */
export const QUICK_VIEWS: View[] = [
  { filter: "all", label: "All", groups: NO_GROUPS },
  { filter: "kits", label: "Kits", groups: { ...NO_GROUPS, type: ["kits"] } },
  { filter: "parts", label: "Parts", groups: { ...NO_GROUPS, type: ["parts"] } },
  { filter: "gps_only", label: "Your store only", groups: { ...NO_GROUPS, type: ["gps_only"] } },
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
    <div style={TAB_BAR} data-quick-views>
      {QUICK_VIEWS.map((v) => {
        const on = isView(groups, v);
        const count = counts ? num(counts[v.filter]) : null;
        return (
          <button
            key={v.filter}
            type="button"
            style={tabStyle(on)}
            aria-pressed={on}
            aria-label={`${v.label}${count !== null ? `, ${count} products` : ""}`}
            onClick={() => !on && onChange(v.groups)}
            data-view={v.filter}
            data-selected={on ? "true" : undefined}
          >
            <span>{v.label}</span>
            {count !== null && <span style={{ color: "#8A8A8A", fontWeight: 500 }}>{count}</span>}
          </button>
        );
      })}
    </div>
  );
}

/** A thin line, then "1–10 of 4,423" in grey with ‹ Previous / Next › (Shopify's buttons), under the table. */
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
    <>
      <s-divider />
      <s-box padding="base" data-page-bar>
        <s-grid gridTemplateColumns="1fr auto" gap="base" alignItems="center">
          <s-text color="subdued">{`${num(from)}–${num(to)} of ${num(total)}`}</s-text>
          <s-stack direction="inline" gap="small-300">
            <s-button icon="chevron-left" accessibilityLabel="Previous page" disabled={disabled || !hasPrevious || undefined} onClick={onPrevious} data-action="previous">
              Previous
            </s-button>
            <s-button accessibilityLabel="Next page" disabled={disabled || !hasNext || undefined} onClick={onNext} data-action="next">
              <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                Next
                <s-icon type="chevron-right" />
              </span>
            </s-button>
          </s-stack>
        </s-grid>
      </s-box>
    </>
  );
}
