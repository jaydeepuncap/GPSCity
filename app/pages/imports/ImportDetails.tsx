import { useState } from "react";
import { ErrorState, Loading } from "../../components/states";
import { apiSend } from "../../lib/api";
import { IMPORT_STATUS, num, when, who } from "../../lib/format";
import { useApi } from "../../lib/useApi";
import { COUNT_LABELS, type ImportChanges, type ImportDetail } from "./types";

function SkuList({ heading, items, total }: { heading: string; items: Array<{ sku: string; title: string }>; total: number }) {
  if (!total) return null;
  return (
    <s-box paddingBlockStart="base">
      <s-text>
        {heading} ({num(total)})
      </s-text>
      <s-unordered-list>
        {items.map((x) => (
          <s-list-item key={x.sku}>
            {x.sku}
            {x.title && x.title !== x.sku ? `: ${x.title}` : ""}
          </s-list-item>
        ))}
      </s-unordered-list>
      {total > items.length && <s-paragraph>…and {num(total - items.length)} more.</s-paragraph>}
    </s-box>
  );
}

/** One import: counts, problems, warnings, what changed, and roll back. */
export function ImportDetails({ id, onChanged }: { id: string; onChanged: () => void }) {
  const detail = useApi<{ import: ImportDetail }>(`/imports/${id}`);
  const changes = useApi<ImportChanges>(`/imports/${id}/changes`);
  const [rb, setRb] = useState<{ kind: "idle" } | { kind: "confirm" } | { kind: "running" } | { kind: "done" } | { kind: "error"; message: string }>({ kind: "idle" });

  if (detail.status === "loading") return <Loading what="Loading this import…" />;
  if (detail.status === "error") return <ErrorState message={detail.message} onRetry={detail.reload} />;
  if (detail.status !== "ready") return null;
  const imp = detail.data.import;
  const status = IMPORT_STATUS[imp.status] ?? { label: imp.status, tone: "neutral" as const };
  const canRollBack = !imp.isLive && (imp.status === "archived" || imp.status === "rolled_back");

  const rollBack = () => {
    setRb({ kind: "running" });
    apiSend("POST", `/imports/${id}/rollback`)
      .then(() => {
        setRb({ kind: "done" });
        detail.reload();
        onChanged();
      })
      .catch((e: Error) => setRb({ kind: "error", message: e.message }));
  };

  return (
    <s-section heading={`Import of ${when(imp.startedAt)}`}>
      <s-stack gap="base">
        <s-stack direction="inline" gap="small" alignItems="center">
          <s-badge tone={status.tone}>{imp.isLive ? "Live" : status.label}</s-badge>
          <s-text>
            {imp.fileName ?? "RAM file"} (RAM's file from {when(imp.fileGeneratedAt)}), started by {who(imp.startedBy)}
            {imp.source === "api" ? " from RAM's API" : " from an uploaded file"}.
          </s-text>
        </s-stack>

        {imp.problems.length > 0 && (
          <s-banner tone={imp.status === "rejected" || imp.status === "failed" ? "critical" : "warning"} heading={imp.status === "rejected" ? "Why this file was rejected" : imp.status === "failed" ? "Why this import failed" : "Problems noted"}>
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
          <s-unordered-list>
            {Object.entries(COUNT_LABELS)
              .filter(([k]) => imp.counts![k] !== undefined)
              .map(([k, label]) => (
                <s-list-item key={k}>
                  {label}: {num(imp.counts![k])}
                </s-list-item>
              ))}
          </s-unordered-list>
        )}

        <s-heading>What changed</s-heading>
        {changes.status === "loading" && <Loading what="Comparing with the previous import…" />}
        {changes.status === "error" && <ErrorState message={changes.message} onRetry={changes.reload} />}
        {changes.status === "ready" && (
          <>
            <s-paragraph>
              {changes.data.note ?? `Compared with the import before it: ${num(changes.data.counts.added)} added, ${num(changes.data.counts.changed)} changed, ${num(changes.data.counts.removed)} removed.`}
            </s-paragraph>
            <SkuList heading="Added" items={changes.data.added} total={changes.data.comparedWith ? changes.data.counts.added : 0} />
            <SkuList heading="Changed" items={changes.data.changed} total={changes.data.counts.changed} />
            <SkuList heading="Removed" items={changes.data.removed} total={changes.data.counts.removed} />
          </>
        )}

        {canRollBack && rb.kind === "idle" && (
          <s-stack direction="inline" gap="base">
            <s-button onClick={() => setRb({ kind: "confirm" })}>Roll back to this import</s-button>
          </s-stack>
        )}
        {rb.kind === "confirm" && (
          <s-banner tone="warning" heading="Roll back to this import?">
            <s-paragraph>Shoppers and the Kit tester will use this import's RAM data from now on. Staff corrections are kept. You can roll forward again later.</s-paragraph>
            <s-button slot="primary-action" variant="primary" onClick={rollBack}>
              Yes, roll back
            </s-button>
            <s-button slot="secondary-actions" onClick={() => setRb({ kind: "idle" })}>
              Cancel
            </s-button>
          </s-banner>
        )}
        {rb.kind === "running" && <Loading what="Rolling back…" />}
        {rb.kind === "done" && (
          <s-banner tone="success">
            <s-paragraph>This import is live again. Product links were recalculated.</s-paragraph>
          </s-banner>
        )}
        {rb.kind === "error" && <ErrorState message={rb.message} />}
      </s-stack>
    </s-section>
  );
}
