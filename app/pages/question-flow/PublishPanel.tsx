import { useEffect, useMemo, useState } from "react";
import type { DeadEndReport } from "../../../engine/questions/dead-ends";
import type { QuestionFlow } from "../../../engine/questions/flow";
import { flowChanges } from "../../../engine/questions/flow-diff";
import { ApiError, apiGet, apiSend } from "../../lib/api";
import { when } from "../../lib/format";
import { CheckResults } from "./CheckResults";
import { person } from "./people";

// Admin screen 9, step 5c: check, publish and discard the saved draft. The
// check walks every answer (about 20 seconds); the page waits for it
// (decision 5b). Publishing right after a passing check reuses it.

/** The check and Publish can take well over the app's usual 20-second wait. */
const LONG_WAIT_MS = 180_000;

type CheckResponse = DeadEndReport & { reused: boolean; checkedBy: string; checkedAt: number; from: "draft" | "live" };
type State =
  | { kind: "idle" }
  | { kind: "confirm-publish" }
  | { kind: "confirm-discard" }
  | { kind: "checking"; then: "publish" | null }
  | { kind: "publishing" }
  | { kind: "discarding" }
  | { kind: "error"; message: string; conflict: boolean };

export function PublishPanel({
  live,
  draft,
  revision,
  dirty,
  you,
  onDone,
  onGoTo,
}: {
  live: { version: number; flow: QuestionFlow };
  draft: { flow: QuestionFlow; restoredFrom?: number | null } | null;
  revision: number;
  dirty: boolean;
  you: string;
  /** After a publish or discard: a message for the page, and reload */
  onDone: (message: string) => void;
  onGoTo: (path: string, question: string) => void;
}) {
  const [state, setState] = useState<State>({ kind: "idle" });
  const [check, setCheck] = useState<{ report: DeadEndReport; checkedBy: string; checkedAt: number } | null>(null);

  // The last check, if it was run on exactly this list and data.
  useEffect(() => {
    let gone = false;
    setCheck(null);
    apiGet<{ check: (DeadEndReport & { checkedBy: string; checkedAt: number }) | null }>("/question-flow/check")
      .then((r) => !gone && r.check && setCheck({ report: r.check, checkedBy: r.check.checkedBy, checkedAt: r.check.checkedAt }))
      .catch(() => {});
    return () => {
      gone = true;
    };
  }, [revision, live.version]);

  const changes = useMemo(() => (draft ? flowChanges(live.flow, draft.flow) : []), [draft, live.flow]);
  const busy = state.kind === "checking" || state.kind === "publishing" || state.kind === "discarding";
  const fail = (e: Error) => setState({ kind: "error", message: e.message, conflict: e instanceof ApiError && e.status === 409 });

  const runCheck = (then: "publish" | null) => {
    setState({ kind: "checking", then });
    apiSend<CheckResponse>("POST", "/question-flow/check", undefined, LONG_WAIT_MS)
      .then((r) => {
        setCheck({ report: r, checkedBy: r.checkedBy, checkedAt: r.checkedAt });
        if (then === "publish" && r.ok) publish();
        else setState({ kind: "idle" });
      })
      .catch(fail);
  };
  const publish = () => {
    setState({ kind: "publishing" });
    apiSend<{ version: number }>("POST", "/question-flow/publish", { expectedRevision: revision }, LONG_WAIT_MS)
      .then((r) => {
        setState({ kind: "idle" });
        onDone(`Version ${r.version} is live. Shoppers see it within a minute.`);
      })
      .catch(fail);
  };
  const discard = () => {
    setState({ kind: "discarding" });
    apiSend("POST", "/question-flow/discard", { expectedRevision: revision })
      .then(() => {
        setState({ kind: "idle" });
        onDone(`The draft was deleted. Shoppers keep seeing version ${live.version}.`);
      })
      .catch(fail);
  };

  const why = dirty ? "Save or discard your changes first." : !draft ? "There's no saved draft." : undefined;
  return (
    <s-section heading="Check and publish" data-publish-panel>
      <s-stack gap="base">
        <s-stack direction="inline" gap="small">
          <s-button onClick={() => runCheck(null)} disabled={dirty || busy || undefined} title={dirty ? "Save or discard your changes first." : undefined} data-action="check">
            Check for dead ends
          </s-button>
          <s-button variant="primary" onClick={() => setState({ kind: "confirm-publish" })} disabled={!!why || busy || undefined} title={why} data-action="publish">
            Publish…
          </s-button>
          <s-button tone="critical" onClick={() => setState({ kind: "confirm-discard" })} disabled={!!why || busy || undefined} title={why} data-action="discard-draft">
            Discard draft
          </s-button>
        </s-stack>
        {dirty && <s-text color="subdued">You have unsaved changes: save them as a draft before checking or publishing.</s-text>}

        {state.kind === "confirm-publish" && draft && (
          <s-banner tone="info" heading={`Publish this draft as version ${live.version + 1}?`} data-confirm-publish>
            <s-stack gap="small">
              <s-paragraph>What changes for shoppers:</s-paragraph>
              <s-unordered-list>
                {draft.restoredFrom ? <s-list-item>Restored version {draft.restoredFrom}</s-list-item> : null}
                {changes.slice(0, 30).map((c, i) => (
                  <s-list-item key={i}>{c}</s-list-item>
                ))}
              </s-unordered-list>
              {changes.length > 30 && <s-paragraph>…and {changes.length - 30} more changes.</s-paragraph>}
              {changes.length === 0 && !draft.restoredFrom && <s-paragraph>Nothing: the draft is the same as the published list.</s-paragraph>}
              <s-paragraph>Every answer is checked for dead ends first. If a check already passed for this draft, it isn't run again.</s-paragraph>
              <s-stack direction="inline" gap="small">
                <s-button variant="primary" onClick={() => runCheck("publish")} data-action="confirm-publish">
                  Publish
                </s-button>
                <s-button onClick={() => setState({ kind: "idle" })} data-action="cancel">
                  Cancel
                </s-button>
              </s-stack>
            </s-stack>
          </s-banner>
        )}

        {state.kind === "confirm-discard" && (
          <s-banner tone="warning" heading="Delete the draft?" data-confirm-discard>
            <s-stack gap="small">
              <s-paragraph>Shoppers keep seeing version {live.version}. This can't be undone, but any published version can be restored from History.</s-paragraph>
              <s-stack direction="inline" gap="small">
                <s-button tone="critical" variant="primary" onClick={discard} data-action="confirm-discard">
                  Delete the draft
                </s-button>
                <s-button onClick={() => setState({ kind: "idle" })} data-action="cancel">
                  Cancel
                </s-button>
              </s-stack>
            </s-stack>
          </s-banner>
        )}

        {state.kind === "checking" && (
          <s-banner tone="info" heading="Checking every answer…" data-checking>
            <s-stack direction="inline" gap="small" alignItems="center">
              <s-spinner accessibilityLabel="Checking" size="base" />
              <s-paragraph>This takes about 20 seconds. Please keep this page open.</s-paragraph>
            </s-stack>
          </s-banner>
        )}
        {state.kind === "publishing" && <s-text data-publishing>Publishing…</s-text>}
        {state.kind === "discarding" && <s-text>Deleting the draft…</s-text>}
        {state.kind === "error" && (
          <s-banner tone={state.conflict ? "warning" : "critical"} heading={state.conflict ? "Someone else made a change" : "That didn't work"} data-panel-error>
            <s-paragraph>{state.message}</s-paragraph>
          </s-banner>
        )}

        {check && (
          <s-stack gap="small">
            <s-text color="subdued" data-last-check>
              Last checked {when(check.checkedAt)} by {person(check.checkedBy, you)}, on the {draft ? "saved draft" : "published list"}.
            </s-text>
            <CheckResults report={check.report} onGoTo={onGoTo} />
          </s-stack>
        )}
      </s-stack>
    </s-section>
  );
}
