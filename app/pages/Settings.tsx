import { useCallback, useEffect, useState } from "react";
import { Checkbox } from "../components/Checkbox";
import { Select } from "../components/Select";
import { Switch } from "../components/Switch";
import { ErrorState, Loading, OutsideAdmin } from "../components/states";
import { TextField } from "../components/TextField";
import { apiSend, showSaveBar } from "../lib/api";
import { num } from "../lib/format";
import { useApi } from "../lib/useApi";
import { RamKeyTest } from "./settings/RamKeyTest";

interface Builder {
  enabledPaths: string[];
  hideLegacy: boolean;
  specialOrder: "show" | "hide";
  drillMethods: string[];
  assembledKits: "off" | "tester_only" | "live";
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

const SAVE_BAR_ID = "settings-save-bar";
const BOX = { padding: "base", border: "base", borderRadius: "large" } as const;

/**
 * Settings (R12): Builder options, import limits, RAM vendor names, API key status.
 * Layout (approved, Settings step 1): one bordered box per Builder setting, switches for on/off
 * settings, and Shopify's save bar instead of a "Save settings" card.
 */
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

  // Unsaved changes? (worked out before the early returns, so the save-bar hooks always run)
  const saved = data.status === "ready" ? data.data : null;
  const vendorList = [...new Set(vendors.split(",").map((v) => v.trim()).filter(Boolean))];
  const limitNumbers = limits ? (Object.fromEntries(Object.entries(limits).map(([k, v]) => [k, Number(v)])) as unknown as Limits) : null;
  const dirty =
    !!saved &&
    !!builder &&
    !!limitNumbers &&
    (JSON.stringify(builder) !== JSON.stringify(saved.builder) ||
      JSON.stringify(limitNumbers) !== JSON.stringify(saved.importLimits) ||
      JSON.stringify(vendorList) !== JSON.stringify(saved.ramVendors));
  // Shopify's save bar while there are unsaved changes (Save Bar API, App Home v2.0), as on Rules.
  const [hasBar, setHasBar] = useState(true);
  useEffect(() => {
    setHasBar(showSaveBar(SAVE_BAR_ID, dirty));
  }, [dirty]);
  useEffect(() => () => void showSaveBar(SAVE_BAR_ID, false), []);

  if (data.status === "outside") return <s-page heading="Settings"><OutsideAdmin /></s-page>;
  if (data.status === "error") return <s-page heading="Settings"><ErrorState message={data.message} onRetry={data.reload} /></s-page>;
  if (data.status === "loading" || !builder || !limits || !limitNumbers) return <s-page heading="Settings"><Loading what="Loading settings…" /></s-page>;
  const d = data.data;

  const set = <K extends keyof Builder>(k: K, v: Builder[K]) => setBuilder({ ...builder, [k]: v });
  const toggle = (list: string[], item: string, on: boolean) => (on ? [...new Set([...list, item])] : list.filter((x) => x !== item));

  const discard = () => {
    setBuilder(d.builder);
    setLimits(Object.fromEntries(Object.entries(d.importLimits).map(([k, v]) => [k, String(v)])) as Record<keyof Limits, string>);
    setVendors(d.ramVendors.join(", "));
    setState({ kind: "idle" });
  };
  const save = () => {
    if (!dirty || state.kind === "saving") return;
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
      <ui-save-bar id={SAVE_BAR_ID}>
        {/* "variant" is App Bridge's attribute on the save bar's button (Save Bar API docs). */}
        <button {...{ variant: "primary" }} onClick={save} disabled={state.kind === "saving"}>
          Save
        </button>
        <button onClick={discard}>Discard</button>
      </ui-save-bar>

      {(state.kind === "saved" && !dirty) || state.kind === "error" || (!hasBar && dirty) ? (
        <s-stack gap="base">
          {state.kind === "saved" && !dirty && (
            <s-banner tone="success" data-saved>
              <s-paragraph>Settings saved. The Builder and the next import use them from now on.</s-paragraph>
            </s-banner>
          )}
          {/* Outside Shopify's admin there's no save bar: the same Save and Discard in a banner. */}
          {!hasBar && dirty && (
            <s-banner tone="warning" heading="Unsaved changes" data-unsaved>
              <s-paragraph>Save them, or Discard to go back to the saved settings.</s-paragraph>
              <s-button slot="secondary-actions" variant="primary" onClick={save} loading={state.kind === "saving" || undefined} data-action="save">
                Save settings
              </s-button>
              <s-button slot="secondary-actions" onClick={discard} data-action="discard">
                Discard
              </s-button>
            </s-banner>
          )}
          {state.kind === "error" && <ErrorState message={state.message} />}
        </s-stack>
      ) : null}

      <s-section heading="Builder">
        <s-stack gap="base">
          <s-box {...BOX} data-setting="paths">
            <s-stack gap="small">
              <s-text type="strong">Ways a shopper can start</s-text>
              {d.paths
                .filter((p) => p.inScope)
                .map((p) => (
                  <Switch key={p.id} label={p.label} checked={builder.enabledPaths.includes(p.id)} onChange={(on) => set("enabledPaths", toggle(builder.enabledPaths, p.id, on))} />
                ))}
              {/* Component, Push-to-Talk and Other are out of scope for now: one line, always off. */}
              {d.paths.some((p) => !p.inScope) && (
                <Checkbox
                  label="Other (Component and Push-to-Talk kits, not available yet)"
                  details="Off until its scope is confirmed (OUT OF SCOPE – needs Nil's approval)."
                  disabled
                  checked={d.paths.some((p) => !p.inScope && builder.enabledPaths.includes(p.id))}
                  onChange={() => {}}
                />
              )}
            </s-stack>
          </s-box>
          <s-box {...BOX} data-setting="legacy">
            <s-stack gap="small-200">
              <Switch label='Hide "(Legacy)" products' checked={builder.hideLegacy} onChange={(on) => set("hideLegacy", on)} />
              <s-text color="subdued">RAM marks older versions of some kits as (Legacy).</s-text>
            </s-stack>
          </s-box>
          <s-box {...BOX} data-setting="special-order">
            <Select
              label="Special-order products"
              value={builder.specialOrder}
              onChange={(v) => set("specialOrder", v === "hide" ? "hide" : "show")}
              options={[
                { value: "show", label: 'Show, with a "Special order" label' },
                { value: "hide", label: "Hide" },
              ]}
            />
          </s-box>
          <s-box {...BOX} data-setting="drilling">
            <s-stack gap="small">
              <s-text type="strong">What counts as drilling (when the shopper says "no drilling")</s-text>
              <s-text color="subdued">A kit whose mounting method RAM doesn't give always counts as drilling.</s-text>
              {d.mountMethods.length === 0 && <s-paragraph>RAM's mounting methods appear here after the first import.</s-paragraph>}
              {d.mountMethods.map((m) => (
                <Checkbox key={m.method} label={`${m.method} (${num(m.products)} ${m.products === 1 ? "product" : "products"})`} checked={builder.drillMethods.includes(m.method)} onChange={(on) => set("drillMethods", toggle(builder.drillMethods, m.method, on))} />
              ))}
            </s-stack>
          </s-box>
          <s-box {...BOX} data-setting="assembled">
            <s-stack gap="base">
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
            </s-stack>
          </s-box>
          <s-box {...BOX} data-setting="near-duplicate">
            <s-stack gap="small-200">
              <Switch label="Treat the same kit with a different arm length as one option" checked={builder.nearDuplicateByArm} onChange={(on) => set("nearDuplicateByArm", on)} />
              <s-text color="subdued">The standard (medium) arm is shown, and the other lengths are mentioned.</s-text>
            </s-stack>
          </s-box>
        </s-stack>
      </s-section>

      <s-section heading="Nightly RAM import">
        {/* Approved, Settings step 2: the limits as a 2×2 grid of boxes, then the vendors box and one API key box. */}
        <s-stack gap="base">
          <s-query-container>
            <s-grid gridTemplateColumns="@container (inline-size > 500px) 1fr 1fr, 1fr" gap="base" data-limits>
              {LIMIT_FIELDS.map((f) => (
                <s-box key={f.key} {...BOX} data-setting={f.key}>
                  <TextField label={f.label} details={`${f.details} Default: ${d.defaults.importLimits[f.key]}.`} value={limits[f.key]} onChange={onLimit(f.key)} />
                </s-box>
              ))}
            </s-grid>
          </s-query-container>
          <s-box {...BOX} data-setting="vendors">
            <TextField label="RAM vendor name(s) in Shopify" value={vendors} onChange={onVendors} details={`Products with these vendors are matched to RAM. Separate with commas. Default: ${d.defaults.ramVendors.join(", ")}.`} />
          </s-box>
          <s-box {...BOX} data-setting="ram-key">
            {(() => {
              const status = (
                <s-stack direction="inline" gap="small" alignItems="center" data-key-status>
                  <s-text type="strong">RAM's API key</s-text>
                  <s-badge tone={d.ramApiKeySet ? "success" : "warning"}>{d.ramApiKeySet ? "Set" : "Not set"}</s-badge>
                </s-stack>
              );
              const note = (
                <s-text color="subdued">
                  {d.ramApiKeySet
                    ? "The key is stored as a Cloudflare secret. It's never shown here. Test key asks RAM once whether it accepts it (RAM allows 10 requests a minute, shared with the nightly import)."
                    : "When GPS City shares RAM's API key, a developer stores it as a Cloudflare secret. It's never typed into this screen, shown, or saved in the app's database."}
                </s-text>
              );
              return d.ramApiKeySet ? (
                <RamKeyTest status={status} note={note} />
              ) : (
                <s-stack gap="small">
                  {status}
                  {note}
                </s-stack>
              );
            })()}
          </s-box>
        </s-stack>
      </s-section>

    </s-page>
  );
}
