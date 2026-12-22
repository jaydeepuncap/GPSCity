import { useState } from "react";
import { ApiError, apiSend } from "../../lib/api";
import { when } from "../../lib/format";
import { useApi } from "../../lib/useApi";
import { person } from "./people";

// Admin screen 9, step 5c: every published version, newest first, with
// Restore as draft (decision Q3: a restore never goes live at once).

const PAGE = 20;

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
        setConfirm(null);
        onRestored(`Version ${version} was copied into the draft. Shoppers see no change until it's published.`);
      })
      .catch((e: Error) => setState({ kind: "error", message: e.message, conflict: e instanceof ApiError && e.status === 409 }));
  };
  const ask = (version: number) => (hasDraft ? setConfirm(version) : restore(version));

  return (
    <s-section heading="History" data-history>
      <s-stack gap="base">
        <s-paragraph>Every published version of the questions. Restoring copies a version into the draft; shoppers only see it after it's published.</s-paragraph>
        {dirty && <s-text color="subdued">You have unsaved changes: save or discard them before restoring a version.</s-text>}
        {confirm !== null && (
          <s-banner tone="warning" heading={`Replace the draft with version ${confirm}?`} data-confirm-restore>
            <s-stack gap="small">
              <s-paragraph>The current draft's changes will be lost. Shoppers see no change until it's published.</s-paragraph>
              <s-stack direction="inline" gap="small">
                <s-button variant="primary" onClick={() => restore(confirm)} loading={state.kind === "restoring" || undefined} data-action="confirm-restore">
                  Replace the draft
                </s-button>
                <s-button onClick={() => setConfirm(null)} data-action="cancel">
                  Cancel
                </s-button>
              </s-stack>
            </s-stack>
          </s-banner>
        )}
        {state.kind === "error" && (
          <s-banner tone={state.conflict ? "warning" : "critical"} heading={state.conflict ? "Someone else made a change" : "That didn't work"} data-history-error>
            <s-paragraph>{state.message}</s-paragraph>
          </s-banner>
        )}
        {data.status === "loading" && <s-text>Loading…</s-text>}
        {data.status === "error" && (
          <s-banner tone="critical" heading="The history couldn't be loaded">
            <s-stack gap="small">
              <s-paragraph>{data.message}</s-paragraph>
              <s-button onClick={data.reload}>Try again</s-button>
            </s-stack>
          </s-banner>
        )}
        {data.status === "ready" && (
          <>
            <s-table>
              <s-table-header-row>
                <s-table-header listSlot="kicker">Version</s-table-header>
                <s-table-header>Published by</s-table-header>
                <s-table-header>When</s-table-header>
                <s-table-header listSlot="primary">What changed</s-table-header>
                <s-table-header>Actions</s-table-header>
              </s-table-header-row>
              <s-table-body>
                {data.data.versions.map((v) => (
                  <s-table-row key={v.version} data-version={v.version}>
                    <s-table-cell>
                      <s-stack gap="small-300">
                        <s-text>{v.version}</s-text>
                        {v.version === data.data.liveVersion && <s-badge tone="success">Live</s-badge>}
                      </s-stack>
                    </s-table-cell>
                    <s-table-cell>{person(v.publishedBy, data.data.you)}</s-table-cell>
                    <s-table-cell>{when(v.publishedAt)}</s-table-cell>
                    <s-table-cell>
                      <s-stack gap="small-300">
                        {v.restoredFrom && <s-text color="subdued">Restored from version {v.restoredFrom}</s-text>}
                        {v.summary.filter((l) => !/^Restored version \d+$/.test(l)).map((l, i) => (
                          <s-text key={i}>{l}</s-text>
                        ))}
                      </s-stack>
                    </s-table-cell>
                    <s-table-cell>
                      <s-button
                        onClick={() => ask(v.version)}
                        disabled={dirty || state.kind === "restoring" || undefined}
                        title={dirty ? "Save or discard your changes first." : undefined}
                        data-action="restore"
                        accessibilityLabel={`Restore version ${v.version} as draft`}
                      >
                        Restore as draft
                      </s-button>
                    </s-table-cell>
                  </s-table-row>
                ))}
              </s-table-body>
            </s-table>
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
    </s-section>
  );
}
