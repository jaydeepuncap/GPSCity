// A field shown as chips that can be removed (×), with the controls to add one
// underneath (R.3, approved design). Polaris s-clickable-chip "remove" event is
// listened to directly (React 18 doesn't wire custom-element events).

import { useEffect, useRef, type ReactNode } from "react";

export function ChipField({
  label,
  chips,
  onRemove,
  empty = "None",
  children,
  name,
}: {
  label: string;
  chips: string[];
  onRemove: (index: number) => void;
  empty?: string;
  children?: ReactNode;
  /** For checks: data-field on the chip list */
  name: string;
}) {
  return (
    <s-stack gap="small-200">
      {/* The field's name as a small heading, above its chips and Add box. */}
      <s-heading>{label}</s-heading>
      <s-stack direction="inline" gap="small-200" data-field={name}>
        {chips.length === 0 && <s-text color="subdued">{empty}</s-text>}
        {chips.map((c, i) => (
          <RemovableChip key={`${c}|${i}`} label={c} onRemove={() => onRemove(i)} />
        ))}
      </s-stack>
      {children}
    </s-stack>
  );
}

export function RemovableChip({ label, onRemove }: { label: string; onRemove: () => void }) {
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
    <s-clickable-chip ref={ref} removable accessibilityLabel={`Remove ${label}`} data-chip={label}>
      {label}
    </s-clickable-chip>
  );
}
