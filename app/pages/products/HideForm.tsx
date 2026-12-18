import { useCallback, useState } from "react";
import { ErrorState, Loading } from "../../components/states";
import { TextField } from "../../components/TextField";
import { apiSend } from "../../lib/api";
import { num } from "../../lib/format";
import { useApi } from "../../lib/useApi";
import type { HideImpact } from "./types";

/** How many kits to list by name in the warning (the rest are counted). */
const LIST_KITS = 10;

/**
 * Hide a RAM product from the Builder, everywhere or for one device, with a
 * reason. Approved by Nil (P.5, option A): hiding a PART also hides every kit
 * that uses it, so the warning says how many before staff confirm. The list
 * comes from the Builder's own rule (GET /api/products/ram/:sku/hide-impact).
 */
export function HideForm({ sku, onDone, onCancel }: { sku: string; onDone: (message: string) => void; onCancel: () => void }) {
  const impact = useApi<HideImpact>(`/products/ram/${encodeURIComponent(sku)}/hide-impact`);
  const [where, setWhere] = useState<"everywhere" | "device">("everywhere");
  const [make, setMake] = useState("");
  const [model, setModel] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const onMake = useCallback((v: string) => setMake(v), []);
  const onModel = useCallback((v: string) => setModel(v), []);
  const onReason = useCallback((v: string) => setReason(v), []);

  if (impact.status === "loading") return <Loading what="Checking what else this would hide…" />;
  if (impact.status === "error") return <ErrorState message={impact.message} onRetry={impact.reload} />;
  if (impact.status !== "ready") return null;
  const { isKit, kits, partOf } = impact.data;
  const device = where === "device" ? { make: make.trim(), model: model.trim() } : null;
  const forDevice = device ? ` for the ${device.make} ${device.model}` : "";

  const save = () => {
    if (device && (!device.make || !device.model)) return setError("Type the device's brand and model, e.g. Apple and iPhone 15.");
    if (!reason.trim()) return setError("Please give a short reason, so others know why.");
    setBusy(true);
    setError(null);
    apiSend("POST", "/rules/pins", { kitSku: sku, action: "hide", device, reason: reason.trim() })
      .then(() =>
        onDone(
          isKit
            ? `${sku} is now hidden from the Builder${forDevice || " everywhere"}.`
            : `${sku} is now hidden from the Builder${forDevice || " everywhere"}, with ${num(kits.length)} kit${kits.length === 1 ? "" : "s"} that use it.`,
        ),
      )
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(false));
  };

  return (
    <s-box padding="base" background="subdued" borderRadius="base">
      <s-stack gap="base">
        <s-heading>Hide {sku} from the Builder</s-heading>
        <s-paragraph>Shoppers and the Kit tester won't see it. RAM's nightly update won't bring it back. You can unhide it at any time.</s-paragraph>
        {!isKit && (
          <s-banner tone="warning" heading={`This will also hide ${num(kits.length)} kit${kits.length === 1 ? "" : "s"}`}>
            <s-paragraph>
              {kits.length
                ? `Every RAM kit that contains ${sku} (directly, or inside a smaller kit) will be hidden${forDevice}, and so will any combination the Builder would put together with it.`
                : `No RAM kit uses ${sku}. Any combination the Builder would put together with it will be hidden${forDevice}.`}
            </s-paragraph>
            {kits.length > 0 && (
              <s-unordered-list>
                {kits.slice(0, LIST_KITS).map((k) => (
                  <s-list-item key={k.sku}>
                    {k.sku}
                    {k.title ? `, ${k.title}` : ""}
                  </s-list-item>
                ))}
                {kits.length > LIST_KITS && <s-list-item>…and {num(kits.length - LIST_KITS)} more</s-list-item>}
              </s-unordered-list>
            )}
            {partOf.length > 0 && (
              <s-paragraph>
                Not hidden: {num(partOf.length)} other RAM part{partOf.length === 1 ? " is" : "s are"} built with {sku} ({partOf.slice(0, 5).map((x) => x.sku).join(", ")}
                {partOf.length > 5 ? ", …" : ""}). The Builder treats {partOf.length === 1 ? "it" : "them"} as single parts. Hide {partOf.length === 1 ? "it" : "them"} separately if needed.
              </s-paragraph>
            )}
          </s-banner>
        )}
        <s-stack direction="inline" gap="small">
          <s-button variant={where === "everywhere" ? "primary" : "secondary"} onClick={() => setWhere("everywhere")}>
            Hide everywhere
          </s-button>
          <s-button variant={where === "device" ? "primary" : "secondary"} onClick={() => setWhere("device")}>
            Only for one device
          </s-button>
        </s-stack>
        {where === "device" && (
          <s-grid gridTemplateColumns="1fr 1fr" gap="base">
            <TextField label="Device brand" value={make} onChange={onMake} placeholder="e.g. Apple" />
            <TextField label="Model" value={model} onChange={onModel} placeholder="e.g. iPhone 15" />
          </s-grid>
        )}
        <TextField label="Reason" value={reason} onChange={onReason} placeholder="e.g. Recalled by RAM" />
        {error && (
          <s-banner tone="critical">
            <s-paragraph>{error}</s-paragraph>
          </s-banner>
        )}
        <s-stack direction="inline" gap="base">
          <s-button variant="primary" tone="critical" onClick={save} loading={busy || undefined}>
            {isKit ? `Hide ${sku}` : `Hide ${sku} and ${num(kits.length)} kit${kits.length === 1 ? "" : "s"}`}
          </s-button>
          <s-button variant="tertiary" onClick={onCancel} disabled={busy || undefined}>
            Cancel
          </s-button>
        </s-stack>
      </s-stack>
    </s-box>
  );
}
