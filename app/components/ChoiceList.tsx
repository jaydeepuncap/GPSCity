import { useEffect, useRef } from "react";

/**
 * Polaris s-choice-list with React (radio buttons, or boxes with `multiple`):
 * listens to the element's native "change" event and reads its values
 * (https://shopify.dev/docs/api/app-home/latest/web-components/forms/choice-list).
 */
export function ChoiceList({
  label,
  name,
  choices,
  values,
  onChange,
  multiple,
  hideLabel,
}: {
  label: string;
  name: string;
  choices: Array<{ value: string; label: string; details?: string; disabled?: boolean }>;
  values: string[];
  onChange: (values: string[]) => void;
  multiple?: boolean;
  hideLabel?: boolean;
}) {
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
  // After a click the element keeps its own ticks, so they are set again when the page's values differ.
  useEffect(() => {
    ref.current?.querySelectorAll<HTMLElement & { selected?: boolean; value?: string }>("s-choice").forEach((el) => {
      const on = values.includes(el.getAttribute("value") ?? "");
      if (!!el.selected !== on) el.selected = on;
    });
  });
  return (
    <s-choice-list ref={ref} label={label} name={name} multiple={multiple || undefined} labelAccessibilityVisibility={hideLabel ? "exclusive" : undefined} data-choices={name}>
      {choices.map((c) => (
        <s-choice key={c.value} value={c.value} selected={values.includes(c.value) || undefined} disabled={c.disabled || undefined}>
          {c.label}
          {c.details && <s-text slot="details">{c.details}</s-text>}
        </s-choice>
      ))}
    </s-choice-list>
  );
}
