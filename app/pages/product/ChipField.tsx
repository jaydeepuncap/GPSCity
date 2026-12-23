// A field shown as chips that can be removed (×), with "+ Add" on its heading
// line opening a pop-up to add one (R.3; Add pop-ups approved). Polaris s-clickable-chip "remove" event is
// listened to directly (React 18 doesn't wire custom-element events).

import { useEffect, useRef, type ReactNode } from "react";

export function ChipField({
  label,
  chips,
  onRemove,
  empty = "None",
  children,
  name,
  add,
}: {
  label: string;
  chips: string[];
  onRemove: (index: number) => void;
  empty?: string;
  children?: ReactNode;
  /** For checks: data-field on the chip list */
  name: string;
  /** "+ Add" at the end of the heading line, opening this pop-up (AddModal.tsx). */
  add?: ReactNode;
}) {
  return (
    <FieldBox name={name}>
      {/* The field's name as a small heading, with "+ Add" at the end of the line. */}
      <s-grid gridTemplateColumns="1fr auto" gap="small" alignItems="center">
        <s-heading>{label}</s-heading>
        {add}
      </s-grid>
      <s-stack direction="inline" gap="small-200" data-field={name}>
        {chips.length === 0 && <s-text color="subdued">{empty}</s-text>}
        {chips.map((c, i) => (
          <RemovableChip key={`${c}|${i}`} label={c} onRemove={() => onRemove(i)} />
        ))}
      </s-stack>
      {children}
    </FieldBox>
  );
}

/**
 * One field of an editing card in its own bordered box (approved: "one box per
 * field"), so it's clear where each field starts and ends.
 */
export function FieldBox({ name, children }: { name: string; children: ReactNode }) {
  return (
    <s-box padding="base" border="base" borderRadius="large" data-field-box={name}>
      <s-stack gap="small-200">{children}</s-stack>
    </s-box>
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
