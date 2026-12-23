// "Filter" (R.2, approved design; called "Filter", with the number chosen, in the
// Uncap Quote app's list style): a pop-over with three groups of
// choices, each with its count, and removable chips for what is chosen.
// Same group = any of the choices; different groups = all of them.
//
// Polaris web components (App Home v2.0): s-button commandFor → s-popover,
// s-choice-list multiple + s-choice, s-clickable-chip removable ("remove" event).
// React 18 doesn't wire custom-element events, so they are listened to directly.

import { useEffect, useRef } from "react";
import { num } from "../../lib/format";
import { FILTER_GROUP_LABELS, GROUP_ORDER } from "./labels";
import type { FilterGroup, GroupChoices, ProductList } from "./types";

const POPOVER_ID = "product-filters";

export function FilterButton({ groups, counts, onChange }: { groups: GroupChoices; counts: ProductList["choiceCounts"] | null; onChange: (next: GroupChoices) => void }) {
  const chosen = GROUP_ORDER.reduce((n, g) => n + groups[g].length, 0);
  return (
    <>
      <s-button icon="filter" commandFor={POPOVER_ID} data-action="filter">
        {chosen ? `Filter (${chosen})` : "Filter"}
      </s-button>
      <s-popover id={POPOVER_ID}>
        <s-box padding="base">
          <s-stack gap="base">
            {GROUP_ORDER.map((g) => (
              <ChoiceGroup key={g} group={g} values={groups[g] as string[]} counts={counts?.[g] as Record<string, number> | undefined} onChange={(v) => onChange({ ...groups, [g]: v })} />
            ))}
            <s-text color="subdued">Choices in one group: any of them. Different groups: all of them.</s-text>
          </s-stack>
        </s-box>
      </s-popover>
    </>
  );
}

function ChoiceGroup({ group, values, counts, onChange }: { group: FilterGroup; values: string[]; counts: Record<string, number> | undefined; onChange: (values: string[]) => void }) {
  const ref = useRef<HTMLElement & { values?: string[] }>(null);
  const latest = useRef(onChange);
  latest.current = onChange;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const handler = () => latest.current(Array.isArray(el.values) ? [...el.values] : []);
    el.addEventListener("change", handler);
    return () => el.removeEventListener("change", handler);
  }, []);
  const labels = FILTER_GROUP_LABELS[group];
  return (
    <s-choice-list ref={ref} label={labels.label} multiple name={`filter-${group}`}>
      {Object.entries(labels.choices as Record<string, string>).map(([value, label]) => (
        <s-choice key={value} value={value} selected={values.includes(value) || undefined}>
          {label}
          {counts ? ` (${num(counts[value] ?? 0)})` : ""}
        </s-choice>
      ))}
    </s-choice-list>
  );
}

/** The chosen filters as removable chips, plus "Clear all". Nothing when no filter is chosen. */
export function FilterChips({ groups, onChange, onClearAll }: { groups: GroupChoices; onChange: (next: GroupChoices) => void; onClearAll: () => void }) {
  const chips = GROUP_ORDER.flatMap((g) =>
    (groups[g] as string[]).map((value) => ({
      key: `${g}:${value}`,
      label: `${FILTER_GROUP_LABELS[g].label}: ${(FILTER_GROUP_LABELS[g].choices as Record<string, string>)[value]}`,
      remove: () => onChange({ ...groups, [g]: (groups[g] as string[]).filter((v) => v !== value) }),
    })),
  );
  if (!chips.length) return null;
  return (
    <s-stack direction="inline" gap="small-200" alignItems="center">
      {chips.map((c) => (
        <Chip key={c.key} label={c.label} onRemove={c.remove} />
      ))}
      <s-button variant="tertiary" onClick={onClearAll}>
        Clear all
      </s-button>
    </s-stack>
  );
}

function Chip({ label, onRemove }: { label: string; onRemove: () => void }) {
  const ref = useRef<HTMLElement>(null);
  const latest = useRef(onRemove);
  latest.current = onRemove;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const handler = () => latest.current();
    el.addEventListener("remove", handler);
    return () => el.removeEventListener("remove", handler);
  }, []);
  return (
    <s-clickable-chip ref={ref} removable accessibilityLabel={`Remove filter ${label}`} data-chip={label}>
      {label}
    </s-clickable-chip>
  );
}
