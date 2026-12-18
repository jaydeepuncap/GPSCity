import { useEffect, useRef } from "react";

/**
 * Polaris s-text-field with React: listens to the element's native "input"
 * event (https://shopify.dev/docs/api/app-home/latest/web-components/forms/text-field),
 * which React 18 doesn't wire up for custom elements.
 */
export function TextField({
  label,
  value,
  onChange,
  placeholder,
  error,
  details,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  error?: string;
  details?: string;
}) {
  const ref = useRef<HTMLElement & { value?: string }>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const handler = () => onChange(String(el.value ?? ""));
    el.addEventListener("input", handler);
    return () => el.removeEventListener("input", handler);
  }, [onChange]);
  // Keep the element's value in step when the parent changes it (e.g. cleared after saving).
  useEffect(() => {
    if (ref.current && ref.current.value !== value) ref.current.value = value;
  }, [value]);
  return <s-text-field ref={ref} label={label} value={value} placeholder={placeholder} error={error || undefined} details={details} />;
}
