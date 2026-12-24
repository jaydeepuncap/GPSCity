import { useState, type ReactNode } from "react";
import { apiSend } from "../../lib/api";
import { when } from "../../lib/format";

// Settings → "Test key" (P4): asks RAM once whether it accepts the stored key.
// The key is never shown or sent to this screen; only the result comes back.

type Result =
  | { result: "not_set"; message: string }
  | { result: "working"; message: string; latestFile: { name: string; generatedAt: string } }
  | { result: "rejected"; message: string }
  | { result: "unreachable"; message: string }
  | { result: "busy"; message: string; retryInSeconds: number };

const VIEW: Record<Result["result"], { heading: string; tone: "success" | "critical" | "warning" | "info" }> = {
  working: { heading: "Working", tone: "success" },
  rejected: { heading: "Rejected", tone: "critical" },
  unreachable: { heading: "Couldn't reach RAM", tone: "warning" },
  busy: { heading: "Try again shortly", tone: "info" },
  not_set: { heading: "Not set", tone: "warning" },
};

/** `status` (the key line) gets Test key at its right; `note` sits under it; the result shows below (Settings step 2). */
export function RamKeyTest({ status, note }: { status: ReactNode; note: ReactNode }) {
  const [state, setState] = useState<{ kind: "idle" } | { kind: "testing" } | { kind: "done"; r: Result } | { kind: "error"; message: string }>({ kind: "idle" });
  const test = () => {
    setState({ kind: "testing" });
    apiSend<Result>("POST", "/settings/ram-key-test", {}, 30_000)
      .then((r) => setState({ kind: "done", r }))
      .catch((e: Error) => setState({ kind: "error", message: e.message }));
  };
  return (
    <s-stack gap="small">
      <s-grid gridTemplateColumns="1fr auto" gap="base" alignItems="center">
        {status}
        <s-stack direction="inline" gap="small" alignItems="center">
        {state.kind === "testing" && <s-text color="subdued">Asking RAM…</s-text>}
        <s-button onClick={test} disabled={state.kind === "testing" || undefined} loading={state.kind === "testing" || undefined} data-action="ram-key-test">
          Test key
        </s-button>
        </s-stack>
      </s-grid>
      {note}
      {state.kind === "done" && (
        <s-banner tone={VIEW[state.r.result].tone} heading={VIEW[state.r.result].heading} data-ram-key-result={state.r.result}>
          <s-paragraph>
            {state.r.message}
            {state.r.result === "working" ? ` RAM's latest file: ${state.r.latestFile.name}, made ${when(state.r.latestFile.generatedAt)}.` : ""}
          </s-paragraph>
        </s-banner>
      )}
      {state.kind === "error" && (
        <s-banner tone="critical" heading="The test didn't run" data-ram-key-result="error">
          <s-paragraph>{state.message}</s-paragraph>
        </s-banner>
      )}
    </s-stack>
  );
}
