// The list's footer (R.2, approved design): "N items · Page X of Y", Previous /
// Next, and "Go to page". Shopify's table only has Previous / Next, so this is
// built from Polaris buttons and a number field.

import { useEffect, useRef, useState } from "react";
import { num } from "../../lib/format";

export function PageFooter({ total, page, pages, onPage, loading }: { total: number; page: number; pages: number; onPage: (page: number) => void; loading: boolean }) {
  const [typed, setTyped] = useState(String(page));
  useEffect(() => setTyped(String(page)), [page]);
  const ref = useRef<HTMLElement & { value?: string }>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const handler = () => setTyped(String(el.value ?? ""));
    el.addEventListener("input", handler);
    el.addEventListener("change", handler);
    return () => {
      el.removeEventListener("input", handler);
      el.removeEventListener("change", handler);
    };
  }, []);
  useEffect(() => {
    if (ref.current && ref.current.value !== typed) ref.current.value = typed;
  }, [typed]);

  const go = () => {
    const n = Number.parseInt(typed, 10);
    const target = Number.isFinite(n) ? Math.min(Math.max(1, n), pages) : page;
    setTyped(String(target));
    if (target !== page) onPage(target);
  };

  return (
    <s-box padding="small-200 base" borderStyle="solid none none none" borderWidth="base" borderColor="base">
      <s-stack direction="inline" gap="base" alignItems="center" justifyContent="space-between">
        <s-text color="subdued" data-footer="summary">
          {num(total)} item{total === 1 ? "" : "s"} · Page {num(page)} of {num(pages)}
          {loading ? " · Loading…" : ""}
        </s-text>
        <s-stack direction="inline" gap="small-200" alignItems="center">
          <s-button icon="chevron-left" accessibilityLabel="Previous page" disabled={page <= 1 || undefined} onClick={() => onPage(page - 1)} data-footer="prev" />
          <s-button icon="chevron-right" accessibilityLabel="Next page" disabled={page >= pages || undefined} onClick={() => onPage(page + 1)} data-footer="next" />
          <s-box inlineSize="96px">
            <s-number-field ref={ref} label="Go to page" labelAccessibilityVisibility="exclusive" placeholder="Page" min={1} max={pages} value={typed} data-footer="page" />
          </s-box>
          <s-button onClick={go} data-footer="go">
            Go to page
          </s-button>
        </s-stack>
      </s-stack>
    </s-box>
  );
}
