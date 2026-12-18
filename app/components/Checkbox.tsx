import { useEffect, useRef } from "react";

/**
 * Polaris s-checkbox with React: listens to the element's native "change"
 * event (https://shopify.dev/docs/api/app-home/latest/web-components/forms/checkbox).
 */
export function Checkbox({
  label,
  details,
  checked,
  onChange,
  disabled,
}: {
  label: string;
  details?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
}) {
  const ref = useRef<HTMLElement & { checked?: boolean }>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const handler = () => onChange(!!el.checked);
    el.addEventListener("change", handler);
    return () => el.removeEventListener("change", handler);
  }, [onChange]);
  useEffect(() => {
    if (ref.current && ref.current.checked !== checked) ref.current.checked = checked;
  }, [checked]);
  return <s-checkbox ref={ref} label={label} details={details} checked={checked || undefined} disabled={disabled || undefined} />;
}
