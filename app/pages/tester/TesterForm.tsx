import { useMemo, useState } from "react";
import { Select } from "../../components/Select";
import { num } from "../../lib/format";
import type { Answers, Choices } from "./types";

const ANY = "";

/** "3 complete kits", or "no complete kits, 5 parts" when only loose parts list it. */
export function kitText(kits: number, products: number): string {
  if (kits > 0) return `${num(kits)} complete kit${kits === 1 ? "" : "s"}`;
  const parts = Math.max(0, products - kits);
  return parts > 0 ? `no complete kits, ${num(parts)} part${parts === 1 ? "" : "s"}` : "no complete kits";
}

/**
 * The Kit tester's questions. Only choices that exist in RAM's live data are offered.
 * `inModal` (Rules and ranking): no card around it, and the button goes in the
 * pop-up's footer (s-modal primary-action slot). The Kit tester page is unchanged.
 */
export function TesterForm({
  choices,
  running,
  onRun,
  buttonLabel = "Test",
  heading = "Shopper's answers",
  inModal = false,
}: {
  choices: Choices;
  running: boolean;
  onRun: (a: Answers) => void;
  buttonLabel?: string;
  heading?: string;
  inModal?: boolean;
}) {
  const [path, setPath] = useState<"device" | "vehicle">("device");
  // For "their device": a specific model OR only a device type, never both (the Builder
  // would use the model and ignore the type).
  const [pick, setPick] = useState<"model" | "type">("model");
  const [market, setMarket] = useState<"US" | "CA">("US");
  const [make, setMake] = useState(ANY);
  const [model, setModel] = useState(ANY);
  const [deviceType, setDeviceType] = useState(ANY);
  const [vMake, setVMake] = useState(ANY);
  const [vModel, setVModel] = useState(ANY);
  const [year, setYear] = useState(ANY);
  const [area, setArea] = useState(ANY);
  const [spot, setSpot] = useState(ANY);
  const [drilling, setDrilling] = useState<"" | "yes" | "no">("");
  const [problem, setProblem] = useState<string | null>(null);

  const brands = useMemo(() => [...new Set(choices.devices.map((d) => d.make))].sort((a, b) => a.localeCompare(b)), [choices]);
  const models = useMemo(() => choices.devices.filter((d) => d.make === make), [choices, make]);
  const vBrands = useMemo(() => [...new Set(choices.vehicles.map((v) => v.make))].sort((a, b) => a.localeCompare(b)), [choices]);
  const vModels = useMemo(() => choices.vehicles.filter((v) => v.make === vMake), [choices, vMake]);
  const vehicle = vModels.find((v) => v.model === vModel);
  const years = vehicle ? Array.from({ length: vehicle.yearTo - vehicle.yearFrom + 1 }, (_, i) => String(vehicle.yearTo - i)) : [];
  const areas = useMemo(() => [...new Set(choices.locations.map((l) => l.area))].sort((a, b) => a.localeCompare(b)), [choices]);
  const spots = choices.locations.filter((l) => l.area === area && l.spot);

  const submit = () => {
    const a: Answers = { path, market };
    if (path === "device") {
      if (pick === "model") {
        if (!make || !model) return setProblem("Choose the device's brand and model first.");
        a.device = { make, model };
      } else {
        if (!deviceType) return setProblem("Choose a device type first.");
        a.deviceType = deviceType;
      }
    } else {
      if (!vMake || !vModel || !year) return setProblem("Choose the vehicle's brand, model and year first.");
      a.vehicle = { year: Number(year), make: vMake, model: vModel };
      if (deviceType) a.deviceType = deviceType;
    }
    if (area) a.location = { area, spot: spot || null };
    if (drilling) a.drillingOk = drilling === "yes";
    setProblem(null);
    onRun(a);
  };

  const runButton = (
    <s-button slot={inModal ? "primary-action" : undefined} variant="primary" onClick={submit} loading={running || undefined} disabled={running || undefined} data-action="run-question">
      {buttonLabel}
    </s-button>
  );
  const fields = (
      <s-stack gap="base">
        {/* Three bordered boxes, no headings (approved, Kit tester step 2): how the shopper starts and their
            market; their device or vehicle; where it mounts and drilling. */}
        <s-box padding="base" border="base" borderRadius="large" data-form-box="start">
        <s-grid gridTemplateColumns="1fr 1fr" gap="base">
          <Select
            label="What is the shopper mounting by?"
            value={path}
            onChange={(v) => {
              setPath(v === "vehicle" ? "vehicle" : "device");
              setDeviceType(ANY);
              setProblem(null);
            }}
            options={[
              { value: "device", label: "Their device" },
              { value: "vehicle", label: "Their vehicle" },
            ]}
          />
          <Select label="Shopper's market" value={market} onChange={(v) => setMarket(v === "CA" ? "CA" : "US")} options={[{ value: "US", label: "United States" }, { value: "CA", label: "Canada" }]} />
        </s-grid>
        </s-box>

        <s-box padding="base" border="base" borderRadius="large" data-form-box="what">
        <s-stack gap="base">

        {path === "device" ? (
          <s-stack gap="base" data-device-pick={pick}>
            <Select
              label="How does the shopper choose their device?"
              value={pick}
              onChange={(v) => {
                setPick(v === "type" ? "type" : "model");
                setMake(ANY);
                setModel(ANY);
                setDeviceType(ANY);
                setProblem(null);
              }}
              options={[
                { value: "model", label: "A specific device (brand and model)" },
                { value: "type", label: "Only a device type, no model (e.g. any laptop)" },
              ]}
            />
            {pick === "model" ? (
              <s-grid gridTemplateColumns="1fr 1fr" gap="base">
                <Select
                  label="Device brand"
                  value={make}
                  onChange={(v) => {
                    setMake(v);
                    setModel(ANY);
                  }}
                  options={[{ value: ANY, label: "Choose a brand…" }, ...brands.map((b) => ({ value: b, label: b }))]}
                />
                <Select
                  label="Device model"
                  value={model}
                  disabled={!make}
                  onChange={setModel}
                  options={[
                    { value: ANY, label: make ? "Choose a model…" : "Choose a brand first" },
                    ...models.map((m) => ({ value: m.model, label: `${m.model} — ${kitText(m.kits, m.products)}` })),
                  ]}
                />
              </s-grid>
            ) : (
              <Select
                label="Device type"
                value={deviceType}
                onChange={setDeviceType}
                options={[{ value: ANY, label: "Choose a type…" }, ...choices.deviceTypes.map((t) => ({ value: t.type, label: `${t.type} — ${kitText(t.kits, t.products)}` }))]}
              />
            )}
          </s-stack>
        ) : (
          <s-grid gridTemplateColumns="1fr 1fr 1fr" gap="base">
            <Select
              label="Vehicle brand"
              value={vMake}
              onChange={(v) => {
                setVMake(v);
                setVModel(ANY);
                setYear(ANY);
              }}
              options={[{ value: ANY, label: "Choose a brand…" }, ...vBrands.map((b) => ({ value: b, label: b }))]}
            />
            <Select
              label="Vehicle model"
              value={vModel}
              disabled={!vMake}
              onChange={(v) => {
                setVModel(v);
                setYear(ANY);
              }}
              options={[{ value: ANY, label: vMake ? "Choose a model…" : "Choose a brand first" }, ...vModels.map((m) => ({ value: m.model, label: `${m.model} (${m.yearFrom}–${m.yearTo})` }))]}
            />
            <Select label="Year" value={year} disabled={!vehicle} onChange={setYear} options={[{ value: ANY, label: vehicle ? "Choose a year…" : "Choose a model first" }, ...years.map((y) => ({ value: y, label: y }))]} />
          </s-grid>
        )}

        {path === "vehicle" && (
          <Select
            label="Device type (optional, e.g. Laptop)"
            value={deviceType}
            onChange={setDeviceType}
            options={[{ value: ANY, label: "Any device" }, ...choices.deviceTypes.map((t) => ({ value: t.type, label: `${t.type} — ${kitText(t.kits, t.products)}` }))]}
          />
        )}
        </s-stack>
        </s-box>

        <s-box padding="base" border="base" borderRadius="large" data-form-box="where">
        <s-grid gridTemplateColumns="1fr 1fr 1fr" gap="base">
          <Select
            label="Where it mounts (optional)"
            value={area}
            onChange={(v) => {
              setArea(v);
              setSpot(ANY);
            }}
            options={[{ value: ANY, label: "Not asked" }, ...areas.map((a) => ({ value: a, label: a }))]}
          />
          <Select label="Spot" value={spot} disabled={!area} onChange={setSpot} options={[{ value: ANY, label: area ? "Anywhere in this area" : "Choose an area first" }, ...spots.map((s) => ({ value: s.spot!, label: `${s.spot} — ${kitText(s.kits, s.products)}` }))]} />
          <Select
            label="Is drilling OK?"
            value={drilling}
            onChange={(v) => setDrilling(v === "yes" || v === "no" ? v : "")}
            options={[
              { value: "", label: "Not asked" },
              { value: "yes", label: "Yes, drilling is OK" },
              { value: "no", label: "No drilling" },
            ]}
          />
        </s-grid>
        </s-box>

        {problem && <s-banner tone="warning"><s-paragraph>{problem}</s-paragraph></s-banner>}
        {!inModal && <s-stack direction="inline" gap="base">{runButton}</s-stack>}
      </s-stack>
  );
  if (inModal)
    return (
      <>
        {fields}
        {runButton}
      </>
    );
  return <s-section heading={heading}>{fields}</s-section>;
}
