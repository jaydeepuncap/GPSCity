import { useState } from "react";
import { apiGet } from "../../lib/api";
import { when, who } from "../../lib/format";
import type { HistoryPage } from "./types";

/** Lines shown per "View 5 more" (approved, like the Uncap Quote app's Activity). */
const STEP = 5;

/** Dot colour by who or what made the change, so the timeline reads at a glance. */
function dotColor(kind: string): string {
  if (kind === "ram_removed" || kind === "shopify_deleted") return "#D72C0D"; // removed / deleted
  if (kind.startsWith("ram_")) return "#2C6ECB"; // RAM update
  if (kind.startsWith("shopify_")) return "#00A19F"; // Shopify
  if (["manual_link", "manual_link_removed", "correction_added", "correction_undone", "hidden", "unhidden", "pinned", "unpinned"].includes(kind)) return "#8B5CF6"; // staff
  return "#6D7175"; // anything else (e.g. links recalculated)
}

/**
 * A product's history as a timeline (approved: like the Uncap Quote app's
 * Activity): a coloured dot and a connecting line per change, the change, then
 * "date · who" in grey. Newest first; 5 at a time ("View 5 more"), asking the
 * server for the next (older) 50 with its cursor when the loaded ones run out.
 * The dots and line are app-owned elements styled inline (Polaris components
 * can't be styled inside).
 */
export function HistoryList({ initial, query }: { initial: HistoryPage; query: { ramSku: string } | { variantId: string } }) {
  const [lines, setLines] = useState(initial.lines);
  const [next, setNext] = useState(initial.next);
  const [visible, setVisible] = useState(STEP);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const more = () => {
    if (visible < lines.length) return setVisible((v) => v + STEP);
    if (!next) return;
    setBusy(true);
    setError(null);
    const key = "ramSku" in query ? `ramSku=${encodeURIComponent(query.ramSku)}` : `variantId=${encodeURIComponent(query.variantId)}`;
    apiGet<HistoryPage>(`/products/history?${key}&before=${encodeURIComponent(next)}`)
      .then((page) => {
        setLines((l) => [...l, ...page.lines]);
        setNext(page.next);
        setVisible((v) => v + STEP);
      })
      .catch((e: Error) => setError(e.message || "Couldn't load more history."))
      .finally(() => setBusy(false));
  };

  if (lines.length === 0) return <s-paragraph color="subdued">No history yet.</s-paragraph>;
  const shown = lines.slice(0, visible);
  const left = lines.length - shown.length;
  return (
    <s-stack gap="base">
      <div data-history>
        {shown.map((h, i) => {
          const last = i === shown.length - 1;
          return (
            <div key={h.id} style={{ display: "grid", gridTemplateColumns: "16px 1fr", gap: 10 }} data-history-line data-kind={h.kind}>
              <div style={{ display: "flex", flexDirection: "column", alignItems: "center" }}>
                <span style={{ width: 10, height: 10, borderRadius: "50%", background: dotColor(h.kind), marginTop: 4, flexShrink: 0 }} />
                {!last && <span style={{ width: 2, flex: 1, background: "#E3E3E3", marginTop: 2 }} />}
              </div>
              <div style={{ paddingBottom: last ? 0 : 16, minWidth: 0, overflowWrap: "anywhere" }}>
                <s-stack gap="small-300">
                  <s-text>{h.summary}</s-text>
                  <s-text color="subdued">
                    {when(h.at)} · {who(h.actor)}
                  </s-text>
                </s-stack>
              </div>
            </div>
          );
        })}
      </div>
      {error && (
        <s-banner tone="critical">
          <s-paragraph>{error}</s-paragraph>
        </s-banner>
      )}
      {(left > 0 || next) && (
        <s-stack direction="inline">
          <s-button variant="tertiary" onClick={more} loading={busy || undefined} data-action="history-more">
            {left > 0 ? `View ${Math.min(STEP, left)} more` : `View ${STEP} more`}
          </s-button>
        </s-stack>
      )}
    </s-stack>
  );
}
