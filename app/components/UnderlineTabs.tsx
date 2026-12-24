// Underline tabs in the Uncap Quote app's list style (approved for Products,
// then Question flow). Shopify's App Home web components v2.0 have no tabs
// component, so these are the app's own buttons (light DOM, styled here).

import type { CSSProperties, ReactNode } from "react";

export const TAB_BAR: CSSProperties = { display: "flex", gap: 24, padding: "0 16px", borderBottom: "1px solid #E3E3E3", overflowX: "auto", scrollbarWidth: "none" };

export const tabStyle = (on: boolean): CSSProperties => ({
  appearance: "none",
  background: "none",
  border: "none",
  cursor: "pointer",
  padding: "12px 2px",
  marginBottom: -1,
  borderBottom: `2px solid ${on ? "#1A1A1A" : "transparent"}`,
  display: "inline-flex",
  alignItems: "center",
  flexShrink: 0,
  whiteSpace: "nowrap",
  gap: 6,
  fontFamily: "inherit",
  fontSize: 13,
  fontWeight: on ? 600 : 500,
  color: on ? "#1A1A1A" : "#616161",
});

/** A row of underline tabs; `extra` shows in grey after a tab's label (e.g. a count). */
export function UnderlineTabs<T extends string>({ tabs, selected, onSelect }: { tabs: Array<{ id: T; label: string; extra?: ReactNode }>; selected: T; onSelect: (id: T) => void }) {
  return (
    <div style={TAB_BAR} role="tablist" data-tabs>
      {tabs.map((t) => {
        const on = t.id === selected;
        return (
          <button key={t.id} type="button" role="tab" aria-selected={on} style={tabStyle(on)} onClick={() => !on && onSelect(t.id)} data-tab={t.id} data-selected={on ? "true" : undefined}>
            <span>{t.label}</span>
            {t.extra !== undefined && <span style={{ color: "#8A8A8A", fontWeight: 500 }}>{t.extra}</span>}
          </button>
        );
      })}
    </div>
  );
}
