import { useState } from "react";
import { apiGet } from "../../lib/api";
import { when, who } from "../../lib/format";
import type { HistoryPage } from "./types";

/**
 * A product's history, newest first, 50 lines at a time. "Show more" asks for
 * the next (older) 50 with the cursor the server gave.
 */
export function HistoryList({ initial, query }: { initial: HistoryPage; query: { ramSku: string } | { variantId: string } }) {
  const [lines, setLines] = useState(initial.lines);
  const [next, setNext] = useState(initial.next);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const more = () => {
    if (!next) return;
    setBusy(true);
    setError(null);
    const key = "ramSku" in query ? `ramSku=${encodeURIComponent(query.ramSku)}` : `variantId=${encodeURIComponent(query.variantId)}`;
    apiGet<HistoryPage>(`/products/history?${key}&before=${encodeURIComponent(next)}`)
      .then((page) => {
        setLines((l) => [...l, ...page.lines]);
        setNext(page.next);
      })
      .catch((e: Error) => setError(e.message || "Couldn't load more history."))
      .finally(() => setBusy(false));
  };

  if (lines.length === 0) return <s-paragraph color="subdued">No history yet.</s-paragraph>;
  return (
    <s-stack gap="small">
      <s-unordered-list>
        {lines.map((h) => (
          <s-list-item key={h.id}>
            <s-text type="strong">{when(h.at)}</s-text> · {who(h.actor)}: {h.summary}
          </s-list-item>
        ))}
      </s-unordered-list>
      {error && (
        <s-banner tone="critical">
          <s-paragraph>{error}</s-paragraph>
        </s-banner>
      )}
      {next && (
        <s-button onClick={more} loading={busy || undefined}>
          Show more history
        </s-button>
      )}
    </s-stack>
  );
}
