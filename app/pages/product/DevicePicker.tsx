// "Add a device" pop-up on the product page (opened by "+ Add" in the Devices
// it fits header, AddModal.tsx): Brand and Model drop-downs filled from
// RAM's device list (the same list the Kit tester offers: GET /api/tester/choices),
// so staff can only add devices shoppers can pick, spelled the way RAM spells them.
// Shopify App Home v2.0: s-select (through components/Select).

import { useMemo, useState } from "react";
import { Select } from "../../components/Select";
import { useApi } from "../../lib/useApi";
import type { Choices } from "../tester/types";

const NONE = "";
const key = (make: string, model: string) => `${make}|${model}`.toLowerCase();

export interface PickedDevice {
  make: string;
  model: string;
  types: string[];
}

export function DevicePicker({ onList, onAdd, close }: { onList: Array<{ make: string; model: string }>; onAdd: (d: PickedDevice) => void; close: () => void }) {
  const choices = useApi<Choices>("/tester/choices");
  const [make, setMake] = useState(NONE);
  const [model, setModel] = useState(NONE);

  const all = choices.status === "ready" ? choices.data.devices : [];
  const taken = useMemo(() => new Set(onList.map((d) => key(d.make, d.model))), [onList]);
  const brands = useMemo(() => [...new Set(all.map((d) => d.make))].sort((a, b) => a.localeCompare(b)), [all]);
  const models = useMemo(() => all.filter((d) => d.make === make && !taken.has(key(d.make, d.model))), [all, make, taken]);

  const cancel = (
    <s-button slot="secondary-actions" onClick={close}>
      Cancel
    </s-button>
  );
  if (choices.status === "loading")
    return (
      <>
        <s-text color="subdued">Loading RAM's device list…</s-text>
        {cancel}
      </>
    );
  if (choices.status === "error")
    return (
      <>
        <s-stack direction="inline" gap="small-200" alignItems="center">
          <s-text tone="critical">Couldn't load RAM's device list. {choices.message}</s-text>
          <s-button variant="tertiary" onClick={choices.reload}>
            Try again
          </s-button>
        </s-stack>
        {cancel}
      </>
    );
  if (choices.status !== "ready") return cancel;
  if (all.length === 0)
    return (
      <>
        <s-text color="subdued">Run a RAM update first to choose devices.</s-text>
        {cancel}
      </>
    );

  const chosen = models.find((d) => d.model === model);
  const add = () => {
    if (!chosen) return;
    onAdd({ make: chosen.make, model: chosen.model, types: chosen.types ?? [] });
    close();
  };

  return (
    <>
      <s-stack gap="base" data-add="devices">
        <Select
          label="Brand"
          value={make}
          onChange={(v) => {
            setMake(v);
            setModel(NONE);
          }}
          options={[{ value: NONE, label: "Choose a brand…" }, ...brands.map((b) => ({ value: b, label: b }))]}
        />
        <Select
          label="Model"
          value={model}
          disabled={!make || models.length === 0}
          onChange={setModel}
          options={[
            { value: NONE, label: !make ? "Choose a brand first" : models.length === 0 ? "All this brand's models are on the list" : "Choose a model…" },
            // The device's own type from RAM, so an iPad can't be mistaken for an iPhone.
            ...models.map((d) => ({ value: d.model, label: d.types?.length ? `${d.model} — ${d.types.join(", ")}` : d.model })),
          ]}
        />
        <s-text color="subdued">Only devices from RAM's data are listed, so shoppers can pick them.</s-text>
      </s-stack>
      <s-button slot="primary-action" variant="primary" onClick={add} disabled={!chosen || undefined} data-action="add-device">
        Add
      </s-button>
      {cancel}
    </>
  );
}
