import { useEffect, useRef } from "react";

/**
 * Polaris s-select with React: the element fires a native "change" event
 * (https://shopify.dev/docs/api/app-home/latest/web-components/forms/select),
 * which React 18 doesn't wire up for custom elements, so we listen directly.
 */
export function Select({
  label,
  value,
  options,
  onChange,
  disabled,
  hideLabel,
}: {
  label: string;
  value: string;
  options: Array<{ value: string; label: string }>;
  onChange: (value: string) => void;
  disabled?: boolean;
  /** Hide the label on screen; screen readers still read it (labelAccessibilityVisibility, Polaris web components). */
  hideLabel?: boolean;
}) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const handler = (e: Event) => onChange(String((e.currentTarget as HTMLElement & { value?: string }).value ?? ""));
    el.addEventListener("change", handler);
    return () => el.removeEventListener("change", handler);
  }, [onChange]);
  return (
    <s-select ref={ref} label={label} value={value} disabled={disabled || undefined} labelAccessibilityVisibility={hideLabel ? "exclusive" : undefined}>
      {options.map((o) => (
        <s-option key={o.value} value={o.value} selected={o.value === value || undefined}>
          {o.label}
        </s-option>
      ))}
    </s-select>
  );
}
