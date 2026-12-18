import { useCallback, useState } from "react";
import { Select } from "../../components/Select";
import { TextField } from "../../components/TextField";
import { FIELD_LABEL, type Device, type FieldName, type Location } from "./types";

const splitList = (s: string) => [...new Set(s.split(",").map((x) => x.trim()).filter(Boolean))];

/** Edit one value of a part. Always asks for a reason. The back end checks the value too. */
export function FieldEditor({
  field,
  current,
  onSave,
  onCancel,
}: {
  field: FieldName;
  current: unknown;
  onSave: (value: unknown, reason: string) => Promise<void>;
  onCancel: () => void;
}) {
  const [text, setText] = useState(Array.isArray(current) && (field === "partTypes" || field === "holePatterns") ? (current as string[]).join(", ") : "");
  const [choice, setChoice] = useState(field === "ballSize" ? String(current ?? "") : field === "drilling" ? String(current ?? "unknown") : "");
  const [locations, setLocations] = useState<Location[]>(field === "locations" && Array.isArray(current) ? (current as Location[]) : []);
  const [devices, setDevices] = useState<Device[]>(field === "devices" && Array.isArray(current) ? (current as Device[]) : []);
  const [a, setA] = useState("");
  const [b, setB] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const onText = useCallback((v: string) => setText(v), []);
  const onA = useCallback((v: string) => setA(v), []);
  const onB = useCallback((v: string) => setB(v), []);
  const onReason = useCallback((v: string) => setReason(v), []);

  const value = (): unknown => {
    switch (field) {
      case "partTypes":
      case "holePatterns":
        return splitList(text);
      case "ballSize":
        return choice === "" ? null : choice;
      case "drilling":
        return choice;
      case "locations":
        return locations;
      case "devices":
        return devices;
    }
  };

  const add = () => {
    if (!a.trim()) return setError(field === "devices" ? "Type the device's brand." : "Type the area, e.g. Car & Truck.");
    if (field === "devices") {
      if (!b.trim()) return setError("Type the device's model.");
      setDevices((d) => [...d, { make: a.trim(), model: b.trim(), types: [] }]);
    } else {
      setLocations((l) => [...l, { area: a.trim(), spot: b.trim() || null }]);
    }
    setA("");
    setB("");
    setError(null);
  };

  const save = () => {
    if (!reason.trim()) return setError("Please give a short reason, so others know why.");
    setBusy(true);
    setError(null);
    onSave(value(), reason.trim())
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(false));
  };

  return (
    <s-box padding="base" background="subdued" borderRadius="base">
      <s-stack gap="base">
        <s-text>Correct “{FIELD_LABEL[field]}”</s-text>

        {(field === "partTypes" || field === "holePatterns") && (
          <TextField
            label={field === "partTypes" ? "Part types, separated by commas" : "Screw-hole patterns, separated by commas"}
            value={text}
            onChange={onText}
            placeholder={field === "partTypes" ? "e.g. Ball, Adapter Plate, Base" : "e.g. AMPS 4-Hole, 75 x 75 VESA"}
            details={field === "partTypes" ? "Roles come from these: Base, Socket Arm, Adapter Plate, Ball Adapter, Holder, Case, Lower Pole, Upper Pole." : undefined}
          />
        )}
        {field === "ballSize" && (
          <Select
            label="Ball size"
            value={choice}
            onChange={setChoice}
            options={[
              { value: "", label: "None" },
              ...["A", "B", "C", "D", "E"].map((x) => ({ value: x, label: `${x} ball` })),
              { value: "SNAP-LINK", label: "Snap-Link" },
            ]}
          />
        )}
        {field === "drilling" && (
          <Select
            label="Drilling"
            value={choice}
            onChange={setChoice}
            options={[
              { value: "required", label: "Needs drilling" },
              { value: "not_needed", label: "No drilling needed" },
              { value: "unknown", label: "Unknown (counts as drilling)" },
            ]}
          />
        )}
        {(field === "locations" || field === "devices") && (
          <>
            {field === "devices" && (
              <s-banner tone="warning">
                <s-paragraph>This replaces RAM's device list for this product. RAM's future changes to it won't show until you undo this correction.</s-paragraph>
              </s-banner>
            )}
            <s-unordered-list>
              {(field === "devices" ? devices : locations).length === 0 && <s-list-item>None</s-list-item>}
              {field === "devices"
                ? devices.map((d, i) => (
                    <s-list-item key={`${d.make}|${d.model}|${i}`}>
                      {d.make} {d.model}{" "}
                      <s-button variant="tertiary" onClick={() => setDevices((x) => x.filter((_, j) => j !== i))}>
                        Remove {d.make} {d.model}
                      </s-button>
                    </s-list-item>
                  ))
                : locations.map((l, i) => (
                    <s-list-item key={`${l.area}|${l.spot}|${i}`}>
                      {l.spot ? `${l.area} › ${l.spot}` : l.area}{" "}
                      <s-button variant="tertiary" onClick={() => setLocations((x) => x.filter((_, j) => j !== i))}>
                        Remove {l.spot ? `${l.area} › ${l.spot}` : l.area}
                      </s-button>
                    </s-list-item>
                  ))}
            </s-unordered-list>
            <s-grid gridTemplateColumns="1fr 1fr auto" gap="base" alignItems="end">
              <TextField label={field === "devices" ? "Brand" : "Area"} value={a} onChange={onA} placeholder={field === "devices" ? "e.g. Apple" : "e.g. Car & Truck"} />
              <TextField label={field === "devices" ? "Model" : "Spot (optional)"} value={b} onChange={onB} placeholder={field === "devices" ? "e.g. iPhone 16" : "e.g. Dashboard"} />
              <s-button onClick={add}>Add</s-button>
            </s-grid>
          </>
        )}

        <TextField label="Reason" value={reason} onChange={onReason} placeholder="e.g. Checked the box: it's a C ball" />
        {error && (
          <s-banner tone="critical">
            <s-paragraph>{error}</s-paragraph>
          </s-banner>
        )}
        <s-stack direction="inline" gap="base">
          <s-button variant="primary" onClick={save} disabled={busy || undefined}>
            Save correction
          </s-button>
          <s-button variant="tertiary" onClick={onCancel} disabled={busy || undefined}>
            Cancel
          </s-button>
        </s-stack>
      </s-stack>
    </s-box>
  );
}
