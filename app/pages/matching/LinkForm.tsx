import { useCallback, useState } from "react";
import { TextField } from "../../components/TextField";
import { apiSend } from "../../lib/api";
import type { MatchRow } from "./types";

/** The parts of a GPS City product the form needs (used by the Products details panel). */
export type LinkTarget = Pick<MatchRow, "variantId" | "title" | "handle" | "manual"> & { ramSku: string | null };

/** Link a GPS City product to a RAM SKU, mark it "no RAM match", or undo a manual link. */
export function LinkForm({ row, onDone, onCancel }: { row: LinkTarget; onDone: (message: string, linkedTo?: string | null) => void; onCancel: () => void }) {
  const [sku, setSku] = useState(row.ramSku ?? "");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const onSku = useCallback((v: string) => setSku(v.trim()), []);
  const onReason = useCallback((v: string) => setReason(v), []);

  const save = (ramSku: string | null) => {
    if (!reason.trim()) return setError("Please give a short reason, so others know why.");
    if (ramSku !== null && !ramSku) return setError("Type the RAM SKU, e.g. RAM-B-166-UN10U.");
    setBusy(true);
    setError(null);
    apiSend("POST", "/matching/manual-link", { variantId: row.variantId, ramSku, reason: reason.trim() })
      .then(() => onDone(ramSku ? `${row.title ?? row.handle} is now linked to ${ramSku}.` : `${row.title ?? row.handle} is marked "no RAM match".`, ramSku))
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(false));
  };
  const undo = () => {
    setBusy(true);
    apiSend("DELETE", `/matching/manual-link/${encodeURIComponent(row.variantId)}`)
      .then(() => onDone(`The manual link on ${row.title ?? row.handle} was removed; the automatic match applies again.`))
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(false));
  };

  return (
    <s-box padding="base" background="subdued" borderRadius="base">
      <s-stack gap="base">
        <s-text>Fix the link for {row.title ?? row.handle}</s-text>
        <s-grid gridTemplateColumns="1fr 2fr" gap="base">
          <TextField label="RAM SKU" value={sku} onChange={onSku} placeholder="e.g. RAM-B-166-UN10U" />
          <TextField label="Reason" value={reason} onChange={onReason} placeholder="e.g. Old part number, same product" />
        </s-grid>
        {error && (
          <s-banner tone="critical">
            <s-paragraph>{error}</s-paragraph>
          </s-banner>
        )}
        <s-stack direction="inline" gap="base">
          <s-button variant="primary" onClick={() => save(sku)} disabled={busy || undefined}>
            Link to this RAM SKU
          </s-button>
          <s-button onClick={() => save(null)} disabled={busy || undefined}>
            Mark "no RAM match"
          </s-button>
          {row.manual && (
            <s-button tone="critical" onClick={undo} disabled={busy || undefined}>
              Undo manual link
            </s-button>
          )}
          <s-button variant="tertiary" onClick={onCancel} disabled={busy || undefined}>
            Cancel
          </s-button>
        </s-stack>
      </s-stack>
    </s-box>
  );
}
