import { useCallback, useState } from "react";
import Modal from "../../components/ui/modal";
import { ApiError, apiSend } from "../../lib/api";
import { when } from "../../lib/format";
import { hideModal, showModal } from "../../lib/modal";
import { useApi } from "../../lib/useApi";
import { person } from "./people";

// Admin screen 9, step 5c: every published version, newest first, with
// Restore as draft (decision Q3: a restore never goes live at once). Shown as
// a timeline, with the restore confirmed in a pop-up (approved redesign, step 5).

const PAGE = 20;
const RESTORE_ID = "restore-version";

interface HistoryResponse {
  versions: Array<{ version: number; summary: string[]; publishedBy: string; publishedAt: number; restoredFrom: number | null }>;
  total: number;
  liveVersion: number | null;
  offset: number;
  you: string;
}

export function History({ revision, hasDraft, dirty, onRestored }: { revision: number; hasDraft: boolean; dirty: boolean; onRestored: (message: string) => void }) {
  const [offset, setOffset] = useState(0);
  const data = useApi<HistoryResponse>(`/question-flow/history?offset=${offset}&limit=${PAGE}&r=${revision}`);
  const [confirm, setConfirm] = useState<number | null>(null);
  const [state, setState] = useState<{ kind: "idle" } | { kind: "restoring" } | { kind: "error"; message: string; conflict: boolean }>({ kind: "idle" });

  const restore = (version: number) => {
    setState({ kind: "restoring" });
    apiSend("POST", "/question-flow/restore", { version, expectedRevision: revision })
      .then(() => {
        setState({ kind: "idle" });
        hideModal(RESTORE_ID);
        setConfirm(null);
        onRestored(`Version ${version} was copied into the draft. Shoppers see no change until it's published.`);
      })
      .catch((e: Error) => setState({ kind: "error", message: e.message, conflict: e instanceof ApiError && e.status === 409 }));
  };
  // With a draft, a restore replaces it, so it's confirmed in a pop-up first (approved, step 5); without one it runs straight away, as before.
  const ask = (version: number) => {
    if (!hasDraft) return restore(version);
    setConfirm(version);
    setState({ kind: "idle" });
    showModal(RESTORE_ID);
  };
  const onConfirmHide = useCallback(() => setConfirm(null), []);
  const errorBox = state.kind === "error" && (
    <s-banner tone={state.conflict ? "warning" : "critical"} heading={state.conflict ? "Someone else made a change" : "That didn't work"} data-history-error>
      <s-paragraph>{state.message}</s-paragraph>
    </s-banner>
  );

  return (
    <s-section heading="History" data-history>
      <s-stack gap="base">
        <s-text color="subdued">Every published version of the questions. Restoring copies a version into the draft; shoppers only see it after it's published.</s-text>
        {dirty && <s-text color="subdued">You have unsaved changes: save or discard them before restoring a version.</s-text>}
        {confirm === null && errorBox}
        {data.status === "loading" && <s-text>Loading…</s-text>}
        {data.status === "error" && (
          <s-banner tone="critical" heading="The history couldn't be loaded">
            <s-stack gap="small">
              <s-paragraph>{data.message}</s-paragraph>
              <s-button onClick={data.reload}>Try again</s-button>
            </s-stack>
          </s-banner>
        )}
        {data.status === "ready" && data.data.versions.length === 0 && <s-paragraph color="subdued">No published versions yet.</s-paragraph>}
        {data.status === "ready" && data.data.versions.length > 0 && (
          <>
            {/* A timeline like the product page's History (approved, step 5): a dot and a connecting line per
                version (green for the live one), what changed, then "Published … by …" in grey, and Restore as draft. */}
            <div data-timeline>
              {data.data.versions.map((v, i, all) => {
                const last = i === all.length - 1;
                const live = v.version === data.data.liveVersion;
                return (
                  <div key={v.version} style={{ display: "grid", gridTemplateColumns: "16px 1fr", gap: 10 }} data-version={v.version}>
                    <div style={{ display: "flex", flexDirection: "column", alignItems: "center" }}>
                      <span style={{ width: 10, height: 10, borderRadius: "50%", background: live ? "#29845A" : "#8A8A8A", marginTop: 4, flexShrink: 0 }} />
                      {!last && <span style={{ width: 2, flex: 1, background: "#E3E3E3", marginTop: 2 }} />}
                    </div>
                    <div style={{ paddingBottom: last ? 0 : 20, minWidth: 0, overflowWrap: "anywhere" }}>
                      <s-grid gridTemplateColumns="1fr auto" gap="base" alignItems="start">
                        <s-stack gap="small-300">
                          <s-stack direction="inline" gap="small-200" alignItems="center">
                            <s-text type="strong">Version {v.version}</s-text>
                            {live && <s-badge tone="success">Live</s-badge>}
                          </s-stack>
                          {v.restoredFrom && <s-text color="subdued">Restored from version {v.restoredFrom}</s-text>}
                          {v.summary
                            .filter((l) => !/^Restored version \d+$/.test(l))
                            .map((l, j) => (
                              <s-text key={j}>{l}</s-text>
                            ))}
                          <s-text color="subdued">
                            Published {when(v.publishedAt)} by {person(v.publishedBy, data.data.you)}
                          </s-text>
                        </s-stack>
                        <s-button
                          onClick={() => ask(v.version)}
                          disabled={dirty || state.kind === "restoring" || undefined}
                          title={dirty ? "Save or discard your changes first." : undefined}
                          data-action="restore"
                          accessibilityLabel={`Restore version ${v.version} as draft`}
                        >
                          Restore as draft
                        </s-button>
                      </s-grid>
                    </div>
                  </div>
                );
              })}
            </div>
            {data.data.total > PAGE && (
              <s-stack direction="inline" gap="small" alignItems="center">
                <s-button onClick={() => setOffset(Math.max(0, offset - PAGE))} disabled={offset === 0 || undefined}>
                  Newer
                </s-button>
                <s-text>
                  {offset + 1}–{Math.min(offset + PAGE, data.data.total)} of {data.data.total}
                </s-text>
                <s-button onClick={() => setOffset(offset + PAGE)} disabled={offset + PAGE >= data.data.total || undefined}>
                  Older
                </s-button>
              </s-stack>
            )}
          </>
        )}
      </s-stack>

      <Modal id={RESTORE_ID} heading={confirm !== null ? `Replace the draft with version ${confirm}?` : "Replace the draft?"} onHide={onConfirmHide} data-dialog="Restore version">
        <s-stack gap="base" data-confirm-restore>
          <s-paragraph>The current draft's changes will be lost. Shoppers see no change until it's published.</s-paragraph>
          {confirm !== null && errorBox}
        </s-stack>
        <s-button slot="primary-action" variant="primary" onClick={() => confirm !== null && restore(confirm)} loading={state.kind === "restoring" || undefined} data-action="confirm-restore">
          Replace the draft
        </s-button>
        <s-button slot="secondary-actions" onClick={() => hideModal(RESTORE_ID)} data-action="cancel">
          Cancel
        </s-button>
      </Modal>
    </s-section>
  );
}
