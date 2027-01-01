import { useMemo, useRef, useState } from "react";
import type { DeadEndFinding, DeadEndReport } from "../../../engine/questions/dead-ends";
import type { QuestionFlow } from "../../../engine/questions/flow";
import { flowChanges } from "../../../engine/questions/flow-diff";
import Modal from "../../components/ui/modal";
import { ApiError, apiSend } from "../../lib/api";
import { hideModal, showModal } from "../../lib/modal";

// Admin screen 9, step 5c, redesigned (approved): Publish… and Discard draft
// are the page's title-bar buttons (App Home v2.0 s-page slots primary-action
// and secondary-actions), each confirmed in a pop-up. There is no separate
// "Check for dead ends" button (removed, approved): Publish runs the check in
// its pop-up, and the server runs it again before publishing anyway.
//   - problems (red): nothing is published; each has Go to it.
//   - only things to look at (yellow): the pop-up waits for Publish anyway.
//   - nothing found: it publishes straight away, as before.
// Closing the pop-up while it checks cancels the publish (the check is saved
// on the server, so the next Publish reuses it).

/** The check and Publish can take well over the app's usual 20-second wait. */
const LONG_WAIT_MS = 180_000;
export const PUBLISH_ID = "publish-draft";
export const DISCARD_ID = "discard-draft";

type Step =
  | { kind: "confirm" }
  | { kind: "checking" }
  | { kind: "blocked"; report: DeadEndReport }
  | { kind: "warnings"; report: DeadEndReport }
  | { kind: "publishing" }
  | { kind: "error"; message: string; conflict: boolean };

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function Findings({ findings, onGoTo }: { findings: DeadEndFinding[]; onGoTo: (f: DeadEndFinding) => void }) {
  return (
    <>
      <s-unordered-list>
        {findings.slice(0, 20).map((f, i) => (
          <s-list-item key={i}>
            <s-stack gap="small-300">
              <s-text>{f.text}</s-text>
              {f.path && f.question && (
                <s-button variant="tertiary" onClick={() => onGoTo(f)} data-action="go-to" accessibilityLabel={`Go to it: ${f.text}`}>
                  Go to it
                </s-button>
              )}
            </s-stack>
          </s-list-item>
        ))}
      </s-unordered-list>
      {findings.length > 20 && <s-paragraph>…and {findings.length - 20} more.</s-paragraph>}
    </>
  );
}

export function PublishPanel({
  live,
  draft,
  revision,
  dirty,
  onDone,
  onGoTo,
}: {
  live: { version: number; flow: QuestionFlow };
  draft: { flow: QuestionFlow; restoredFrom?: number | null } | null;
  revision: number;
  dirty: boolean;
  /** After a publish or discard: a message for the page, and reload */
  onDone: (message: string) => void;
  /** condition: open When to ask instead of Edit */
  onGoTo: (path: string, question: string, condition: boolean) => void;
}) {
  const [step, setStep] = useState<Step>({ kind: "confirm" });
  const [discard, setDiscard] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
  // True while the Publish pop-up is open: closing it during the check cancels the publish.
  const open = useRef(false);

  const changes = useMemo(() => (draft ? flowChanges(live.flow, draft.flow) : []), [draft, live.flow]);
  const why = dirty ? "Save or discard your changes first." : !draft ? "There's no saved draft." : undefined;
  const fail = (e: Error) => setStep({ kind: "error", message: e.message, conflict: e instanceof ApiError && e.status === 409 });
  const busy = step.kind === "checking" || step.kind === "publishing";

  const openPublish = () => {
    setStep({ kind: "confirm" });
    open.current = true;
    showModal(PUBLISH_ID);
  };
  const publish = () => {
    setStep({ kind: "publishing" });
    apiSend<{ version: number }>("POST", "/question-flow/publish", { expectedRevision: revision }, LONG_WAIT_MS)
      .then((r) => {
        hideModal(PUBLISH_ID);
        onDone(`Version ${r.version} is live. Shoppers see it within a minute.`);
      })
      .catch(fail);
  };
  const checkThenPublish = () => {
    if (busy) return;
    setStep({ kind: "checking" });
    apiSend<DeadEndReport>("POST", "/question-flow/check", undefined, LONG_WAIT_MS)
      .then((r) => {
        if (!open.current) return;
        if (!r.ok) setStep({ kind: "blocked", report: r });
        else if (r.findings.length > 0) setStep({ kind: "warnings", report: r });
        else publish();
      })
      .catch(fail);
  };
  const goTo = (f: DeadEndFinding) => {
    hideModal(PUBLISH_ID);
    onGoTo(f.path!, f.question!, !!f.condition);
  };
  const onPublishHide = () => {
    open.current = false;
  };

  const openDiscard = () => {
    setDiscard({ busy: false, error: null });
    showModal(DISCARD_ID);
  };
  const doDiscard = () => {
    if (discard.busy) return;
    setDiscard({ busy: true, error: null });
    apiSend("POST", "/question-flow/discard", { expectedRevision: revision })
      .then(() => {
        setDiscard({ busy: false, error: null });
        hideModal(DISCARD_ID);
        onDone(`The draft was deleted. Shoppers keep seeing version ${live.version}.`);
      })
      .catch((e: Error) => setDiscard({ busy: false, error: e.message }));
  };

  const blockers = step.kind === "blocked" ? step.report.findings.filter((f) => f.level === "blocker") : [];
  const warnings = step.kind === "blocked" || step.kind === "warnings" ? step.report.findings.filter((f) => f.level === "warning") : [];

  return (
    <>
      <s-button slot="primary-action" variant="primary" onClick={openPublish} disabled={!!why || undefined} title={why} data-action="publish">
        Publish…
      </s-button>
      <s-button slot="secondary-actions" tone="critical" onClick={openDiscard} disabled={!!why || undefined} title={why} data-action="discard-draft">
        Discard draft
      </s-button>
      {dirty && <s-text color="subdued">You have unsaved changes: save them as a draft before publishing.</s-text>}

      <Modal id={PUBLISH_ID} heading={`Publish this draft as version ${live.version + 1}?`} onHide={onPublishHide} data-dialog="Publish">
        <s-stack gap="base" data-confirm-publish>
          {(step.kind === "confirm" || step.kind === "error") && draft && (
            <>
              <s-paragraph>What changes for shoppers:</s-paragraph>
              <s-unordered-list>
                {draft.restoredFrom ? <s-list-item>Restored version {draft.restoredFrom}</s-list-item> : null}
                {changes.slice(0, 30).map((c, i) => (
                  <s-list-item key={i}>{c}</s-list-item>
                ))}
              </s-unordered-list>
              {changes.length > 30 && <s-paragraph>…and {changes.length - 30} more changes.</s-paragraph>}
              {changes.length === 0 && !draft.restoredFrom && <s-paragraph>Nothing: the draft is the same as the published list.</s-paragraph>}
              <s-text color="subdued">Every answer is checked for dead ends first. If a check already passed for this draft, it isn't run again.</s-text>
            </>
          )}
          {step.kind === "checking" && (
            <s-stack direction="inline" gap="small" alignItems="center" data-checking>
              <s-spinner accessibilityLabel="Checking" size="base" />
              <s-paragraph>Checking every answer… This can take a minute or two. Please keep this page open.</s-paragraph>
            </s-stack>
          )}
          {step.kind === "publishing" && (
            <s-stack direction="inline" gap="small" alignItems="center" data-publishing>
              <s-spinner accessibilityLabel="Publishing" size="base" />
              <s-paragraph>Publishing…</s-paragraph>
            </s-stack>
          )}
          {blockers.length > 0 && (
            <s-banner tone="critical" heading={`${plural(blockers.length, "problem", "problems")} must be fixed before publishing`} data-blockers>
              <s-paragraph>Nothing was published.</s-paragraph>
              <Findings findings={blockers} onGoTo={goTo} />
            </s-banner>
          )}
          {warnings.length > 0 && (
            <s-banner tone="warning" heading={`${plural(warnings.length, "thing", "things")} to look at (publishing isn't blocked)`} data-warnings>
              <Findings findings={warnings} onGoTo={goTo} />
            </s-banner>
          )}
          {step.kind === "error" && (
            <s-banner tone={step.conflict ? "warning" : "critical"} heading={step.conflict ? "Someone else made a change" : "That didn't work"} data-panel-error>
              <s-paragraph>{step.message}</s-paragraph>
            </s-banner>
          )}
        </s-stack>
        {step.kind === "warnings" ? (
          <s-button slot="primary-action" variant="primary" onClick={publish} data-action="publish-anyway">
            Publish anyway
          </s-button>
        ) : step.kind !== "blocked" ? (
          <s-button slot="primary-action" variant="primary" onClick={checkThenPublish} loading={busy || undefined} data-action="confirm-publish">
            Publish
          </s-button>
        ) : null}
        <s-button slot="secondary-actions" onClick={() => hideModal(PUBLISH_ID)} data-action="cancel">
          {step.kind === "blocked" ? "Close" : "Cancel"}
        </s-button>
      </Modal>

      <Modal id={DISCARD_ID} heading="Delete the draft?" data-dialog="Delete the draft">
        <s-stack gap="base" data-confirm-discard>
          <s-paragraph>Shoppers keep seeing version {live.version}. This can't be undone, but any published version can be restored from History.</s-paragraph>
          {discard.error && (
            <s-banner tone="critical" heading="That didn't work" data-panel-error>
              <s-paragraph>{discard.error}</s-paragraph>
            </s-banner>
          )}
        </s-stack>
        <s-button slot="primary-action" variant="primary" tone="critical" onClick={doDiscard} loading={discard.busy || undefined} data-action="confirm-discard">
          Delete the draft
        </s-button>
        <s-button slot="secondary-actions" onClick={() => hideModal(DISCARD_ID)} data-action="cancel">
          Cancel
        </s-button>
      </Modal>
    </>
  );
}
