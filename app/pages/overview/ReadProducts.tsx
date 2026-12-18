import { useEffect, useRef, useState } from "react";
import { apiGet, apiSend } from "../../lib/api";
import { num } from "../../lib/format";

interface SyncStatus {
  status: "running" | "completed" | "failed";
  variantsSaved?: number;
  markedDeleted?: number;
  message?: string;
}

const POLL_MS = 5000;

/** "Read products from Shopify": start the bulk export, then check progress every few seconds. */
export function ReadProducts({ onDone }: { onDone: () => void }) {
  const [state, setState] = useState<{ kind: "idle" } | { kind: "running"; syncId: string } | { kind: "done"; result: SyncStatus } | { kind: "error"; message: string }>({
    kind: "idle",
  });
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  const poll = (syncId: string) => {
    timer.current = setTimeout(() => {
      apiGet<SyncStatus>(`/matching/sync/${syncId}`)
        .then((s) => {
          if (s.status === "running") return poll(syncId);
          setState({ kind: "done", result: s });
          onDone();
        })
        .catch((e: Error) => setState({ kind: "error", message: e.message }));
    }, POLL_MS);
  };

  const start = () => {
    apiSend<{ syncId: string }>("POST", "/matching/sync")
      .then((r) => {
        setState({ kind: "running", syncId: r.syncId });
        poll(r.syncId);
      })
      .catch((e: Error) => setState({ kind: "error", message: e.message }));
  };

  return (
    <s-stack gap="base">
      <s-stack direction="inline" gap="base">
        <s-button onClick={start} loading={state.kind === "running" || undefined} disabled={state.kind === "running" || undefined}>
          Read products from Shopify
        </s-button>
      </s-stack>
      {state.kind === "running" && <s-paragraph>Shopify is preparing the product list… this usually takes a minute or two.</s-paragraph>}
      {state.kind === "error" && <s-banner tone="critical" heading="Products couldn't be read"><s-paragraph>{state.message}</s-paragraph></s-banner>}
      {state.kind === "done" && state.result.status === "completed" && (
        <s-banner tone="success" heading="Products read from Shopify">
          <s-paragraph>
            {num(state.result.variantsSaved ?? 0)} products saved{state.result.markedDeleted ? `, ${num(state.result.markedDeleted)} no longer in Shopify` : ""}. Links were
            recalculated.
          </s-paragraph>
          {state.result.message && <s-paragraph>{state.result.message}</s-paragraph>}
        </s-banner>
      )}
      {state.kind === "done" && state.result.status === "failed" && (
        <s-banner tone="critical" heading="Reading products failed. Nothing was changed.">
          <s-paragraph>{state.result.message}</s-paragraph>
        </s-banner>
      )}
    </s-stack>
  );
}
