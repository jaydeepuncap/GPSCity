import { useCallback, useEffect, useState } from "react";
import { Checkbox } from "../components/Checkbox";
import { Select } from "../components/Select";
import { ErrorState, Loading, OutsideAdmin } from "../components/states";
import { TextField } from "../components/TextField";
import { apiSend } from "../lib/api";
import { num } from "../lib/format";
import { useApi } from "../lib/useApi";
import { RamKeyTest } from "./settings/RamKeyTest";

interface Builder {
  enabledPaths: string[];
  hideLegacy: boolean;
  specialOrder: "show" | "hide";
  drillMethods: string[];
  assembledKits: "off" | "tester_only" | "live";
  otherOptions: boolean;
  nearDuplicateByArm: boolean;
}
interface Limits {
  maxDropPercent: number;
  maxBadProductPercent: number;
  maxBrokenRefIncrease: number;
  keepImports: number;
}
interface SettingsResponse {
  builder: Builder;
  importLimits: Limits;
  ramVendors: string[];
  defaults: { importLimits: Limits; ramVendors: string[] };
  paths: Array<{ id: string; label: string; inScope: boolean }>;
  mountMethods: Array<{ method: string; products: number }>;
  ramApiKeySet: boolean;
}

const LIMIT_FIELDS: Array<{ key: keyof Limits; label: string; details: string }> = [
  { key: "maxDropPercent", label: "Largest allowed drop (%)", details: "Reject a new RAM file if products, kits or devices fall by more than this." },
  { key: "maxBadProductPercent", label: "Largest share of unreadable products (%)", details: "Reject a file if more products than this can't be read (e.g. no SKU)." },
  { key: "maxBrokenRefIncrease", label: "Extra missing kit parts allowed", details: "Reject a file if this many more kit parts point to SKUs missing from it." },
  { key: "keepImports", label: "Imports kept for roll back", details: "Older imports are tidied away. Staff corrections are never removed." },
];

/** Settings (R12): Builder options, import limits, RAM vendor names, API key status. */
export function Settings() {
  const data = useApi<SettingsResponse>("/settings");
  const [builder, setBuilder] = useState<Builder | null>(null);
  const [limits, setLimits] = useState<Record<keyof Limits, string> | null>(null);
  const [vendors, setVendors] = useState("");
  const [state, setState] = useState<{ kind: "idle" } | { kind: "saving" } | { kind: "saved" } | { kind: "error"; message: string }>({ kind: "idle" });

  useEffect(() => {
    if (data.status !== "ready") return;
    setBuilder(data.data.builder);
    setLimits(Object.fromEntries(Object.entries(data.data.importLimits).map(([k, v]) => [k, String(v)])) as Record<keyof Limits, string>);
    setVendors(data.data.ramVendors.join(", "));
  }, [data.status === "ready" ? data.data : null]); // eslint-disable-line react-hooks/exhaustive-deps

  const onVendors = useCallback((v: string) => setVendors(v), []);
  const onLimit = useCallback((k: keyof Limits) => (v: string) => setLimits((l) => (l ? { ...l, [k]: v } : l)), []);

  if (data.status === "outside") return <s-page heading="Settings"><OutsideAdmin /></s-page>;
  if (data.status === "error") return <s-page heading="Settings"><ErrorState message={data.message} onRetry={data.reload} /></s-page>;
  if (data.status === "loading" || !builder || !limits) return <s-page heading="Settings"><Loading what="Loading settings…" /></s-page>;
  const d = data.data;

  const vendorList = [...new Set(vendors.split(",").map((v) => v.trim()).filter(Boolean))];
  const limitNumbers = Object.fromEntries(Object.entries(limits).map(([k, v]) => [k, Number(v)])) as unknown as Limits;
  const dirty =
    JSON.stringify(builder) !== JSON.stringify(d.builder) ||
    JSON.stringify(limitNumbers) !== JSON.stringify(d.importLimits) ||
    JSON.stringify(vendorList) !== JSON.stringify(d.ramVendors);
  const set = <K extends keyof Builder>(k: K, v: Builder[K]) => setBuilder({ ...builder, [k]: v });
  const toggle = (list: string[], item: string, on: boolean) => (on ? [...new Set([...list, item])] : list.filter((x) => x !== item));

  const save = () => {
    for (const f of LIMIT_FIELDS) if (limits[f.key].trim() === "" || !Number.isFinite(limitNumbers[f.key])) return setState({ kind: "error", message: `“${f.label}” must be a number.` });
    setState({ kind: "saving" });
    apiSend("PUT", "/settings", { builder, importLimits: limitNumbers, ramVendors: vendorList })
      .then(() => {
        setState({ kind: "saved" });
        data.reload();
      })
      .catch((e: Error) => setState({ kind: "error", message: e.message }));
  };

  return (
    <s-page heading="Settings">
      <s-section heading="Builder">
        <s-stack gap="base">
          <s-text>Ways a shopper can start</s-text>
          {d.paths.map((p) => (
            <Checkbox
              key={p.id}
              label={p.label}
              details={p.inScope ? undefined : "Off until its scope is confirmed (OUT OF SCOPE – needs Nil's approval)."}
              disabled={!p.inScope}
              checked={builder.enabledPaths.includes(p.id)}
              onChange={(on) => set("enabledPaths", toggle(builder.enabledPaths, p.id, on))}
            />
          ))}
          <Checkbox label='Hide "(Legacy)" products' details="RAM marks older versions of some kits as (Legacy)." checked={builder.hideLegacy} onChange={(on) => set("hideLegacy", on)} />
          <Select
            label="Special-order products"
            value={builder.specialOrder}
            onChange={(v) => set("specialOrder", v === "hide" ? "hide" : "show")}
            options={[
              { value: "show", label: 'Show, with a "Special order" label' },
              { value: "hide", label: "Hide" },
            ]}
          />
          <s-text>What counts as drilling (when the shopper says "no drilling")</s-text>
          <s-paragraph>A kit whose mounting method RAM doesn't give always counts as drilling.</s-paragraph>
          {d.mountMethods.length === 0 && <s-paragraph>RAM's mounting methods appear here after the first import.</s-paragraph>}
          {d.mountMethods.map((m) => (
            <Checkbox key={m.method} label={`${m.method} (${num(m.products)} products)`} checked={builder.drillMethods.includes(m.method)} onChange={(on) => set("drillMethods", toggle(builder.drillMethods, m.method, on))} />
          ))}
          <Select
            label="Kits assembled by the Builder from loose parts"
            value={builder.assembledKits}
            onChange={(v) => set("assembledKits", v === "off" || v === "live" ? v : "tester_only")}
            options={[
              { value: "off", label: "Off" },
              { value: "tester_only", label: "Kit tester only (until GPS City approves the connection rules)" },
              { value: "live", label: "Also shown to shoppers" },
            ]}
          />
          {builder.assembledKits === "live" && (
            <s-banner tone="warning">
              <s-paragraph>Only show assembled kits to shoppers after GPS City's product team has approved the connection rules.</s-paragraph>
            </s-banner>
          )}
          <Checkbox
            label="Let shoppers swap a part (“See other options”)"
            details="Shoppers can change one part of a kit for another part that is proven to connect. Staff can always preview this in the Kit tester. Separate from assembled kits above."
            checked={builder.otherOptions}
            onChange={(on) => set("otherOptions", on)}
          />
          {builder.otherOptions && (
            <s-banner tone="warning">
              <s-paragraph>Swaps use the connection rules. Only switch this on after GPS City's product team has approved those rules.</s-paragraph>
            </s-banner>
          )}
          <Checkbox
            label="Treat the same kit with a different arm length as one option"
            details="The standard (medium) arm is shown, and the other lengths are mentioned."
            checked={builder.nearDuplicateByArm}
            onChange={(on) => set("nearDuplicateByArm", on)}
          />
        </s-stack>
      </s-section>

      <s-section heading="Nightly RAM import">
        <s-stack gap="base">
          <s-grid gridTemplateColumns="1fr 1fr" gap="base">
            {LIMIT_FIELDS.map((f) => (
              <TextField key={f.key} label={f.label} details={`${f.details} Default: ${d.defaults.importLimits[f.key]}.`} value={limits[f.key]} onChange={onLimit(f.key)} />
            ))}
          </s-grid>
          <TextField label="RAM vendor name(s) in Shopify" value={vendors} onChange={onVendors} details={`Products with these vendors are matched to RAM. Separate with commas. Default: ${d.defaults.ramVendors.join(", ")}.`} />
          <s-stack direction="inline" gap="small" alignItems="center">
            <s-text>RAM's API key:</s-text>
            <s-badge tone={d.ramApiKeySet ? "success" : "warning"}>{d.ramApiKeySet ? "Set" : "Not set"}</s-badge>
          </s-stack>
          <s-paragraph>
            {d.ramApiKeySet
              ? "The key is stored as a Cloudflare secret. It's never shown here. Test key asks RAM once whether it accepts it (RAM allows 10 requests a minute, shared with the nightly import)."
              : "When GPS City shares RAM's API key, a developer stores it as a Cloudflare secret. It's never typed into this screen, shown, or saved in the app's database."}
          </s-paragraph>
          {d.ramApiKeySet && <RamKeyTest />}
        </s-stack>
      </s-section>

      <s-section>
        <s-stack gap="base">
          {state.kind === "saved" && !dirty && (
            <s-banner tone="success">
              <s-paragraph>Settings saved. The Builder and the next import use them from now on.</s-paragraph>
            </s-banner>
          )}
          {state.kind === "error" && <ErrorState message={state.message} />}
          <s-stack direction="inline" gap="base">
            <s-button variant="primary" onClick={save} disabled={!dirty || state.kind === "saving" || undefined}>
              Save settings
            </s-button>
          </s-stack>
        </s-stack>
      </s-section>
    </s-page>
  );
}
