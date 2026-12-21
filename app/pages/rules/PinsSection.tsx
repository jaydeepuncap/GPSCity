import { useCallback, useState } from "react";
import { Select } from "../../components/Select";
import { TextField } from "../../components/TextField";
import { apiSend } from "../../lib/api";
import { when, who } from "../../lib/format";
import type { RulesResponse } from "./types";

/** Pins and hides: list, remove, add (everywhere or one device, always with a reason). */
export function PinsSection({ pins, onChanged }: { pins: RulesResponse["pins"]; onChanged: (message: string) => void }) {
  const [kit, setKit] = useState("");
  const [action, setAction] = useState<"pin" | "hide">("pin");
  const [position, setPosition] = useState("1");
  const [make, setMake] = useState("");
  const [model, setModel] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const onKit = useCallback((v: string) => setKit(v.trim()), []);
  const onMake = useCallback((v: string) => setMake(v), []);
  const onModel = useCallback((v: string) => setModel(v), []);
  const onReason = useCallback((v: string) => setReason(v), []);

  const add = () => {
    if (!kit) return setError("Type the RAM kit SKU, e.g. RAM-B-166-UN10U.");
    if ((make.trim() && !model.trim()) || (!make.trim() && model.trim())) return setError("For one device, give both the brand and the model. Leave both empty for everywhere.");
    if (!reason.trim()) return setError("Please give a short reason, so others know why.");
    setBusy(true);
    setError(null);
    const body = {
      kitSku: kit,
      action,
      position: action === "pin" ? Number(position) : undefined,
      device: make.trim() ? { make: make.trim(), model: model.trim() } : null,
      reason: reason.trim(),
    };
    apiSend("POST", "/rules/pins", body)
      .then(() => {
        onChanged(`${kit} is now ${action === "pin" ? `pinned to position ${position}` : "hidden"} ${body.device ? `for the ${body.device.make} ${body.device.model}` : "everywhere"}.`);
        setKit("");
        setMake("");
        setModel("");
        setReason("");
      })
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(false));
  };
  const remove = (id: string, sku: string) => {
    apiSend("DELETE", `/rules/pins/${id}`)
      .then(() => onChanged(`The pin or hide on ${sku} was removed.`))
      .catch((e: Error) => setError(e.message));
  };

  return (
    <s-section heading="Pin or hide a kit">
      <s-stack gap="base">
        {pins.length === 0 ? (
          <s-paragraph>No kits or parts are pinned or hidden.</s-paragraph>
        ) : (
          <s-table>
            <s-table-header-row>
              <s-table-header listSlot="primary">Kit or part</s-table-header>
              <s-table-header listSlot="secondary">What</s-table-header>
              <s-table-header listSlot="labeled">Where</s-table-header>
              <s-table-header listSlot="labeled">Why</s-table-header>
              <s-table-header listSlot="labeled">By</s-table-header>
              <s-table-header listSlot="inline" />
            </s-table-header-row>
            <s-table-body>
              {pins.map((p) => (
                <s-table-row key={p.id}>
                  <s-table-cell>
                    {p.kitSku}
                    {p.kitTitle ? `, ${p.kitTitle}` : " (no longer in RAM's data)"}
                    {p.isPart ? " (part)" : ""}
                  </s-table-cell>
                  <s-table-cell>{p.action === "pin" ? `Pinned to position ${p.position ?? 1}` : p.isPart ? "Hidden, with every kit that uses it" : "Hidden"}</s-table-cell>
                  <s-table-cell>{p.device ? `${p.device.make} ${p.device.model}` : "Everywhere"}</s-table-cell>
                  <s-table-cell>{p.reason ?? "—"}</s-table-cell>
                  <s-table-cell>
                    {who(p.by)}, {when(p.at)}
                  </s-table-cell>
                  <s-table-cell>
                    <s-button variant="tertiary" tone="critical" onClick={() => remove(p.id, p.kitSku)}>
                      Remove {p.action === "pin" ? "pin" : "hide"} on {p.kitSku}
                    </s-button>
                  </s-table-cell>
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
        )}
        <s-box padding="base" background="subdued" borderRadius="base">
          <s-stack gap="base">
            <s-text color="subdued">To hide a part (which also hides every kit that uses it), open the part on the Products screen: it shows what else will be hidden before you confirm.</s-text>
            <s-grid gridTemplateColumns="2fr 1fr 1fr" gap="base">
              <TextField label="RAM kit SKU" value={kit} onChange={onKit} placeholder="e.g. RAM-B-166-UN10U" />
              <Select
                label="Pin or hide"
                value={action}
                onChange={(v) => setAction(v === "hide" ? "hide" : "pin")}
                options={[
                  { value: "pin", label: "Pin (show first)" },
                  { value: "hide", label: "Hide" },
                ]}
              />
              <Select
                label="Position"
                value={position}
                disabled={action === "hide"}
                onChange={setPosition}
                options={[
                  { value: "1", label: "1 (Best Option)" },
                  { value: "2", label: "2" },
                  { value: "3", label: "3" },
                ]}
              />
            </s-grid>
            <s-grid gridTemplateColumns="1fr 1fr" gap="base">
              <TextField label="Only for this device brand (optional)" value={make} onChange={onMake} placeholder="Leave empty for everywhere" />
              <TextField label="…and model" value={model} onChange={onModel} placeholder="e.g. iPhone 11" />
            </s-grid>
            <TextField label="Reason" value={reason} onChange={onReason} placeholder="e.g. Best seller for this phone" />
            {error && (
              <s-banner tone="critical">
                <s-paragraph>{error}</s-paragraph>
              </s-banner>
            )}
            <s-stack direction="inline" gap="base">
              <s-button onClick={add} disabled={busy || undefined}>
                Add {action === "pin" ? "pin" : "hide"}
              </s-button>
            </s-stack>
          </s-stack>
        </s-box>
      </s-stack>
    </s-section>
  );
}
