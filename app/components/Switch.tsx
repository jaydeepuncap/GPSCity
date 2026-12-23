import { useEffect, useRef } from "react";

// Shared by the product page (Show in the Builder) and Rules and ranking (each connection rule).
/** Polaris s-switch; its native "change" event is listened to directly. */
export function Switch({ label, checked, onChange }: { label: string; checked: boolean; onChange: (checked: boolean) => void }) {
  const ref = useRef<HTMLElement & { checked?: boolean }>(null);
  const latest = useRef(onChange);
  latest.current = onChange;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const handler = () => latest.current(!!el.checked);
    el.addEventListener("change", handler);
    return () => el.removeEventListener("change", handler);
  }, []);
  useEffect(() => {
    if (ref.current && ref.current.checked !== checked) ref.current.checked = checked;
  }, [checked]);
  return <s-switch ref={ref} label={label} checked={checked || undefined} data-switch={label} />;
}
