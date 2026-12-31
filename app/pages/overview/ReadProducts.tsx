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

type ReadState = { kind: "idle" } | { kind: "running"; syncId: string } | { kind: "done"; result: SyncStatus } | { kind: "error"; message: string };

/** "Read products from Shopify": start the bulk export, then check progress every few seconds. */
export function useReadProducts(onDone: () => void): { state: ReadState; start: () => void } {
  const [state, setState] = useState<ReadState>({ kind: "idle" });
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

  return { state, start };
}

/** The button alone (Overview puts it in its card header). */
export function ReadProductsButton({ rp, slot }: { rp: ReturnType<typeof useReadProducts>; slot?: string }) {
  return (
    <s-button slot={slot} inlineSize={slot ? "auto" : undefined} onClick={rp.start} loading={rp.state.kind === "running" || undefined} disabled={rp.state.kind === "running" || undefined}>
      Read products from Shopify
    </s-button>
  );
}

/** Progress and result messages, shown under the button or inside the card. */
export function ReadProductsMessages({ rp }: { rp: ReturnType<typeof useReadProducts> }) {
  const state = rp.state;
  return (
    <>
      {state.kind === "running" && <s-paragraph>Shopify is preparing the product list… this usually takes a minute or two.</s-paragraph>}
      {state.kind === "error" && <s-banner tone="critical" heading="Products couldn't be read"><s-paragraph>{state.message}</s-paragraph></s-banner>}
      {state.kind === "done" && state.result.status === "completed" && !state.result.variantsSaved && (
        <s-banner tone="warning" heading="Shopify found no RAM products">
          <s-paragraph>Nothing was changed. Check “RAM vendor name(s) in Shopify” in Settings: it must be the vendor your RAM products have in Shopify. Then read the products again.</s-paragraph>
        </s-banner>
      )}
      {state.kind === "done" && state.result.status === "completed" && !!state.result.variantsSaved && (
        <s-banner tone="success" heading="Products read from Shopify">
          <s-paragraph>
            {num(state.result.variantsSaved)} products saved{state.result.markedDeleted ? `, ${num(state.result.markedDeleted)} no longer in Shopify` : ""}. Links were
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
    </>
  );
}

/** Button and messages together (as the Products page uses it). */
export function ReadProducts({ onDone }: { onDone: () => void }) {
  const rp = useReadProducts(onDone);
  return (
    <s-stack gap="base">
      <s-stack direction="inline" gap="base">
        <ReadProductsButton rp={rp} />
      </s-stack>
      <ReadProductsMessages rp={rp} />
    </s-stack>
  );
}
