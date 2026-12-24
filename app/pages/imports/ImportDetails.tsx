import { useCallback, useState } from "react";
import { useParams } from "react-router";
import Modal from "../../components/ui/modal";
import { ErrorState, Loading, OutsideAdmin } from "../../components/states";
import { UnderlineTabs } from "../../components/UnderlineTabs";
import { apiSend } from "../../lib/api";
import { IMPORT_STATUS, num, when, who } from "../../lib/format";
import { hideModal, showModal } from "../../lib/modal";
import { useApi } from "../../lib/useApi";
import { FactTile } from "../product/cards";
import { COUNT_LABELS, type ImportChanges, type ImportDetail } from "./types";

// One import on its own page (approved redesign, RAM updates step 2), like a
// product page: "‹ RAM updates" back link, the status badge next to the title
// (App Home v2.0 s-page slots breadcrumb-actions, accessory, primary-action),
// Roll back at the top right with a confirm pop-up, the counts as tiles, and
// "What changed" as underline tabs Added / Changed / Removed.

const ROLLBACK_ID = "roll-back-import";
type Tab = "added" | "changed" | "removed";

function SkuList({ items, total }: { items: Array<{ sku: string; title: string }>; total: number }) {
  if (!total) return <s-paragraph color="subdued">None.</s-paragraph>;
  return (
    <s-stack gap="small">
      <s-unordered-list>
        {items.map((x) => (
          <s-list-item key={x.sku}>
            {x.sku}
            {x.title && x.title !== x.sku ? `: ${x.title}` : ""}
          </s-list-item>
        ))}
      </s-unordered-list>
      {total > items.length && <s-paragraph>…and {num(total - items.length)} more.</s-paragraph>}
    </s-stack>
  );
}

function Frame({ heading, children }: { heading: string; children: React.ReactNode }) {
  return (
    <s-page inlineSize="large" heading={heading}>
      <s-link slot="breadcrumb-actions" href="/imports" data-back>
        RAM updates
      </s-link>
      {children}
    </s-page>
  );
}

/** One import: counts, problems, warnings, what changed, and roll back. */
export function ImportPage() {
  const { id = "" } = useParams();
  const detail = useApi<{ import: ImportDetail }>(`/imports/${encodeURIComponent(id)}`);
  const changes = useApi<ImportChanges>(`/imports/${encodeURIComponent(id)}/changes`);
  const [tab, setTab] = useState<Tab>("added");
  const [rb, setRb] = useState<{ kind: "idle" } | { kind: "running" } | { kind: "done" } | { kind: "error"; message: string }>({ kind: "idle" });
  const onRollbackHide = useCallback(() => setRb((s) => (s.kind === "error" ? { kind: "idle" } : s)), []);

  if (detail.status === "outside") return <Frame heading="Import"><OutsideAdmin /></Frame>;
  if (detail.status === "loading") return <Frame heading="Import"><Loading what="Loading this import…" /></Frame>;
  if (detail.status === "error") return <Frame heading="Import"><ErrorState message={detail.message} onRetry={detail.reload} /></Frame>;
  if (detail.status !== "ready") return null;
  const imp = detail.data.import;
  const status = IMPORT_STATUS[imp.status] ?? { label: imp.status, tone: "neutral" as const };
  const canRollBack = !imp.isLive && (imp.status === "archived" || imp.status === "rolled_back");

  const rollBack = () => {
    if (rb.kind === "running") return;
    setRb({ kind: "running" });
    apiSend("POST", `/imports/${encodeURIComponent(id)}/rollback`)
      .then(() => {
        hideModal(ROLLBACK_ID);
        setRb({ kind: "done" });
        detail.reload();
      })
      .catch((e: Error) => setRb({ kind: "error", message: e.message }));
  };

  const c = changes.status === "ready" ? changes.data : null;
  const totals: Record<Tab, number> = c ? { added: c.comparedWith ? c.counts.added : 0, changed: c.counts.changed, removed: c.counts.removed } : { added: 0, changed: 0, removed: 0 };

  return (
    <Frame heading={`Import of ${when(imp.startedAt)}`}>
      <s-badge slot="accessory" tone={imp.isLive ? "success" : status.tone} data-status-badge>
        {imp.isLive ? "Live" : status.label}
      </s-badge>
      {canRollBack && (
        <s-button
          slot="primary-action"
          onClick={() => {
            setRb({ kind: "idle" });
            showModal(ROLLBACK_ID);
          }}
          data-action="roll-back"
        >
          Roll back to this import
        </s-button>
      )}

      <s-stack gap="base">
        {rb.kind === "done" && (
          <s-banner tone="success" data-rolled-back>
            <s-paragraph>This import is live again. Product links were recalculated.</s-paragraph>
          </s-banner>
        )}

        <s-section>
          <s-stack gap="base">
            <s-text>
              {imp.fileName ?? "RAM file"} (RAM's file from {when(imp.fileGeneratedAt)}), started by {who(imp.startedBy)}
              {imp.source === "api" ? " from RAM's API" : " from an uploaded file"}.
            </s-text>
            {imp.problems.length > 0 && (
              <s-banner
                tone={imp.status === "rejected" || imp.status === "failed" ? "critical" : "warning"}
                heading={imp.status === "rejected" ? "Why this file was rejected" : imp.status === "failed" ? "Why this import failed" : "Problems noted"}
              >
                {imp.problems.map((p) => (
                  <s-paragraph key={p}>{p}</s-paragraph>
                ))}
              </s-banner>
            )}
            {imp.warnings.length > 0 && (
              <s-banner tone="info" heading="Warnings (didn't block the import)">
                {imp.warnings.map((w) => (
                  <s-paragraph key={w}>{w}</s-paragraph>
                ))}
              </s-banner>
            )}
            {imp.counts && (
              <s-query-container>
                <s-grid gridTemplateColumns="@container (inline-size > 700px) 1fr 1fr 1fr 1fr, @container (inline-size > 400px) 1fr 1fr, 1fr" gap="small" data-counts>
                  {Object.entries(COUNT_LABELS)
                    .filter(([k]) => imp.counts![k] !== undefined)
                    .map(([k, label]) => (
                      <FactTile key={k} label={label} name={k}>
                        <s-text type="strong">{num(imp.counts![k])}</s-text>
                      </FactTile>
                    ))}
                </s-grid>
              </s-query-container>
            )}
          </s-stack>
        </s-section>

        <s-section padding="none" accessibilityLabel="What changed">
          <s-box padding="base" paddingBlockEnd="none">
            <s-heading>What changed</s-heading>
          </s-box>
          {changes.status === "loading" && (
            <s-box padding="base">
              <Loading what="Comparing with the previous import…" />
            </s-box>
          )}
          {changes.status === "error" && (
            <s-box padding="base">
              <ErrorState message={changes.message} onRetry={changes.reload} />
            </s-box>
          )}
          {c && (
            <>
              <s-box padding="base" paddingBlockEnd="none">
                <s-text color="subdued">{c.note ?? `Compared with the import before it: ${num(c.counts.added)} added, ${num(c.counts.changed)} changed, ${num(c.counts.removed)} removed.`}</s-text>
              </s-box>
              {/* With nothing to compare with (the first import), only the sentence above shows, as before. */}
              {c.comparedWith && (
                <>
              <UnderlineTabs
                tabs={[
                  { id: "added" as Tab, label: "Added", extra: num(totals.added) },
                  { id: "changed" as Tab, label: "Changed", extra: num(totals.changed) },
                  { id: "removed" as Tab, label: "Removed", extra: num(totals.removed) },
                ]}
                selected={tab}
                onSelect={setTab}
              />
              <s-box padding="base" data-change-list={tab}>
                <SkuList items={c[tab]} total={totals[tab]} />
              </s-box>
                </>
              )}
              {!c.comparedWith && <s-box padding="small" />}
            </>
          )}
        </s-section>
      </s-stack>

      <Modal id={ROLLBACK_ID} heading="Roll back to this import?" onHide={onRollbackHide} data-dialog="Roll back">
        <s-stack gap="base">
          <s-paragraph>Shoppers and the Kit tester will use this import's RAM data from now on. Staff corrections are kept. You can roll forward again later.</s-paragraph>
          {rb.kind === "error" && <ErrorState message={rb.message} />}
        </s-stack>
        <s-button slot="primary-action" variant="primary" onClick={rollBack} loading={rb.kind === "running" || undefined} data-action="confirm-roll-back">
          Yes, roll back
        </s-button>
        <s-button slot="secondary-actions" onClick={() => hideModal(ROLLBACK_ID)}>
          Cancel
        </s-button>
      </Modal>
    </Frame>
  );
}
