// The cards of the product page (R.3, approved design): Basic information,
// Connects, Mounting, Devices it fits, Builder, and Kit parts / Listed as a part of.
// Every editable value is part of ONE form, saved with one reason (useProductForm).

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Select } from "../../components/Select";
import { TextField } from "../../components/TextField";
import { num, when, who } from "../../lib/format";
import { plural } from "../products/labels";
import { useApi } from "../../lib/useApi";
import { roleText, show, type FieldName } from "../parts/types";
import type { HideImpact, RamProductDetail } from "../products/types";
import { ChipField, FieldBox, RemovableChip } from "./ChipField";
import { DevicePicker } from "./DevicePicker";
import { AddButtonModal, AddPairForm, AddTextForm } from "./AddModal";
import type { ProductForm } from "./useProductForm";

/** How many devices to show as chips before searching. */
const SHOW_DEVICES = 50;
/** Show the device search box only when the list is longer than this. */
const SEARCH_FROM = 10;
/** How many "listed as a part of" products to list by name. */
const LIST_USED_IN = 20;

const BALL_OPTIONS = [
  { value: "", label: "None" },
  ...["A", "B", "C", "D", "E"].map((x) => ({ value: x, label: `${x} ball` })),
  { value: "SNAP-LINK", label: "Snap-Link" },
];
const DRILLING_OPTIONS = [
  { value: "required", label: "Needs drilling" },
  { value: "not_needed", label: "No drilling needed" },
  { value: "unknown", label: "Unknown (counts as drilling)" },
];

export const productHref = (sku: string) => `/products/ram/${encodeURIComponent(sku)}`;

/** "RAM says: X · Use RAM's value" under a field staff changed (or a note when it comes from its parts). */
function RamSays({ form, field }: { form: ProductForm; field: FieldName }) {
  const f = form.info[field];
  if (!f) return null;
  if (form.reverted.has(field)) return <s-text color="subdued">RAM's value is used again when you update.</s-text>;
  if (f.source === "inherited") return <s-text color="subdued">Taken from its parts (RAM gives none for this product).</s-text>;
  if (f.source !== "correction") return null;
  return (
    <s-stack direction="inline" gap="small-200" alignItems="center" data-ram-says={field}>
      <s-text color="subdued">RAM says: {show(field, f.ram)}</s-text>
      <s-button variant="tertiary" onClick={() => form.backToRam(field)} data-action={`ram-value-${field}`}>
        Use RAM's value
      </s-button>
    </s-stack>
  );
}

/** Basic information's tiles: 3 across when the card is wider than 560px, else 2. */
const FACT_COLUMNS = "@container (inline-size > 560px) 1fr 1fr 1fr, 1fr 1fr";
/** Part rows: SKU, title, role side by side on a wide card; stacked on a narrow one. */
const PART_ROW = "@container (inline-size > 500px) auto 1fr auto, 1fr";
const USED_IN_ROW = "@container (inline-size > 400px) auto 1fr, 1fr";
/** A field next to a read-only tile: side by side on a wide card, stacked on a narrow one. */
const FIELD_AND_FACT = "@container (inline-size > 500px) 1fr 1fr, 1fr";

/**
 * A read-only value from RAM in an editing card, in the same bordered tile as
 * Basic information, so it reads as "can't be changed here".
 */
export function FactTile({ label, children, note, name }: { label: string; children: ReactNode; note?: string; name: string }) {
  return (
    <s-box padding="small" paddingInline="base" border="base" borderRadius="large" data-fact={name}>
      <s-stack gap="small-300">
        <s-text color="subdued">{label}</s-text>
        {children}
        {note && <s-text color="subdued">{note}</s-text>}
      </s-stack>
    </s-box>
  );
}

/** A read-only value from RAM inside a field's box (no border of its own, so no box in a box). */
function PlainFact({ label, children, note, name }: { label: string; children: ReactNode; note?: string; name: string }) {
  return (
    <s-stack gap="small-300" data-fact={name}>
      <s-text color="subdued">{label}</s-text>
      {children}
      {note && <s-text color="subdued">{note}</s-text>}
    </s-stack>
  );
}

/** A date only, e.g. "Dec 15, 2026" (US style, like the other dates in the app). */
const day = (ms: number) => new Date(ms).toLocaleDateString("en-US", { dateStyle: "medium" });

export function BasicCard({ p }: { p: RamProductDetail }) {
  // Facts shown nowhere else on the page (approved): the SKU is the page's
  // heading, the title the line under it, the type the badge beside the heading,
  // and the mounting method and arm length are tiles in Mounting and Connects.
  const rows: Array<[string, string]> = [
    ["Barcode (UPC)", p.barcode ?? "—"],
    ["In RAM's data", p.firstSeenAt ? `Yes, since ${day(p.firstSeenAt)}` : "Yes"],
    ["Last RAM update", p.ramDataAt ? day(p.ramDataAt) : "—"],
    ["RAM group", p.solutionType ?? "—"],
    ["Sold by GPS City", p.soldByGpsCity ? "Yes" : "No"],
  ];
  return (
    <s-section heading="Basic information" subheading="From RAM's data. These can't be changed here.">
      {p.isLegacy && (
        <s-badge slot="accessory" size="base" tone="warning">
          Legacy product
        </s-badge>
      )}
      <s-stack gap="base">
        {/* Fact tiles, like the Overview page: 3 across on a wide card, 2 on a narrow one. */}
        <s-query-container>
          {/* Each tile only as tall as its own text (alignItems start). */}
          <s-grid gridTemplateColumns={FACT_COLUMNS} gap="small" alignItems="start">
            {rows.map(([k, v]) => (
              <FactTile key={k} label={k} name={k}>
                <s-text fontWeight="semibold">{v}</s-text>
              </FactTile>
            ))}
          </s-grid>
        </s-query-container>
        {p.ignoredCorrections.length > 0 && (
          <s-banner tone="warning" heading="Some staff changes couldn't be used">
            {p.ignoredCorrections.map((x) => (
              <s-paragraph key={x.id}>{x.reason}</s-paragraph>
            ))}
          </s-banner>
        )}
      </s-stack>
    </s-section>
  );
}

export function ConnectsCard({ p, form }: { p: RamProductDetail; form: ProductForm }) {
  const v = form.values;
  return (
    <s-section heading="Connects">
      <s-stack gap="base">
        <ChipField
          label="Part types"
          name="partTypes"
          chips={v.partTypes}
          onRemove={(i) => form.set("partTypes", v.partTypes.filter((_, j) => j !== i))}
          add={
            <AddButtonModal
              name="partTypes"
              title="Add a part type"
              form={(close) => (
                <AddTextForm
                  name="partTypes"
                  label="Part type"
                  placeholder="e.g. Socket Arm"
                  help="The Builder reads these: Base, Socket Arm, Adapter Plate, Ball Adapter, Holder, Case, Lower Pole, Upper Pole."
                  close={close}
                  onAdd={(x) => !v.partTypes.includes(x) && form.set("partTypes", [...v.partTypes, x])}
                />
              )}
            />
          }
        >
          <RamSays form={form} field="partTypes" />
        </ChipField>
        <FieldBox name="ballSize">
          <s-query-container>
            <s-grid gridTemplateColumns={FIELD_AND_FACT} gap="base" alignItems="start">
              <s-stack gap="small-200" data-field="ballSize">
                <Select label="Ball size" value={v.ballSize ?? ""} options={BALL_OPTIONS} onChange={(x) => form.set("ballSize", x === "" ? null : x)} />
                <RamSays form={form} field="ballSize" />
              </s-stack>
              <PlainFact label="Arm length" note="From RAM's data." name="armLength">
                <s-text fontWeight="semibold">{p.armLength ?? "—"}</s-text>
              </PlainFact>
            </s-grid>
          </s-query-container>
        </FieldBox>
        <ChipField
          label="Screw-hole patterns"
          name="holePatterns"
          chips={v.holePatterns}
          onRemove={(i) => form.set("holePatterns", v.holePatterns.filter((_, j) => j !== i))}
          add={
            <AddButtonModal
              name="holePatterns"
              title="Add a hole pattern"
              form={(close) => (
                <AddTextForm
                  name="holePatterns"
                  label="Hole pattern"
                  placeholder="e.g. AMPS 4-Hole"
                  close={close}
                  onAdd={(x) => !v.holePatterns.includes(x) && form.set("holePatterns", [...v.holePatterns, x])}
                />
              )}
            />
          }
        >
          <RamSays form={form} field="holePatterns" />
        </ChipField>
      </s-stack>
    </s-section>
  );
}

export function MountingCard({ p, form }: { p: RamProductDetail; form: ProductForm }) {
  const v = form.values;
  return (
    <s-section heading="Mounting">
      <s-stack gap="base">
        <FieldBox name="drilling">
          <s-query-container>
            <s-grid gridTemplateColumns={FIELD_AND_FACT} gap="base" alignItems="start">
              <PlainFact label="Mounting method" note="From RAM's data." name="mountMethods">
                <s-text fontWeight="semibold">{p.mountMethods.join(", ") || "Not given"}</s-text>
              </PlainFact>
              <s-stack gap="small-200" data-field="drilling">
                <Select label="Drilling" value={v.drilling} options={DRILLING_OPTIONS} onChange={(x) => form.set("drilling", x)} />
                <RamSays form={form} field="drilling" />
              </s-stack>
            </s-grid>
          </s-query-container>
        </FieldBox>
        <ChipField
          label="Where it mounts"
          name="locations"
          chips={v.locations.map((l) => (l.spot ? `${l.area} › ${l.spot}` : l.area))}
          onRemove={(i) => form.set("locations", v.locations.filter((_, j) => j !== i))}
          add={
            <AddButtonModal
              name="locations"
              title="Add a place"
              form={(close) => (
                <AddPairForm
                  name="locations"
                  labels={["Area", "Spot (optional)"]}
                  placeholders={["e.g. Car & Truck", "e.g. Dashboard"]}
                  required={[true, false]}
                  close={close}
                  onAdd={(area, spot) =>
                    !v.locations.some((l) => l.area.toLowerCase() === area.toLowerCase() && (l.spot ?? "").toLowerCase() === spot.toLowerCase()) &&
                    form.set("locations", [...v.locations, { area, spot: spot || null }])
                  }
                />
              )}
            />
          }
        >
          <RamSays form={form} field="locations" />
        </ChipField>
      </s-stack>
    </s-section>
  );
}

/** Group name for a device: its own type(s) from RAM, e.g. "Phone" or "GPS / Phone". */
const NO_TYPE = "Type not given";
const deviceGroup = (types: string[]) => (types.length ? [...types].sort((a, b) => a.localeCompare(b)).join(" / ") : NO_TYPE);

/** The product's device type (read-only): RAM's own, its holders', or none. */
function DeviceTypeLine({ t }: { t: RamProductDetail["deviceTypes"] }) {
  const example = t.value[0] ?? "Phone";
  const note =
    t.source === "ram"
      ? `From RAM. Used when a shopper picks only a device type (e.g. "${example}") without a model.`
      : t.source === "inherited"
        ? `Taken from its holder ${t.from.join(", ")} (RAM gives this kit no type of its own). Used when a shopper picks only a device type (e.g. "${example}").`
        : `RAM gives no device type, so this won't show when a shopper picks only a device type (e.g. "Phone") without a model.`;
  return (
    <s-box padding="base" border="base" borderRadius="large" data-device-type={t.source} data-fact="deviceType">
      <s-stack gap="small-300">
        <s-text color="subdued">Device type</s-text>
        <s-stack direction="inline" gap="small-200">
          {t.value.length ? t.value.map((x) => <s-badge key={x}>{x}</s-badge>) : <s-badge tone="warning">Not given</s-badge>}
        </s-stack>
        <s-text color="subdued">{note} It can't be changed here.</s-text>
      </s-stack>
    </s-box>
  );
}

export function DevicesCard({ p, form }: { p: RamProductDetail; form: ProductForm }) {
  const v = form.values;
  const [search, setSearch] = useState("");
  const onSearch = useCallback((x: string) => setSearch(x), []);
  const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  // Search matches the brand, the model and the device's type (e.g. "tablet").
  const matches = v.devices
    .map((d, i) => ({ d, i }))
    .filter(({ d }) => words.every((w) => `${d.make} ${d.model} ${(d.types ?? []).join(" ")}`.toLowerCase().includes(w)));
  const shown = matches.slice(0, SHOW_DEVICES);
  // Grouped by each device's own type, A–Z, "Type not given" last; counts are for all matches.
  const groupCount = new Map<string, number>();
  for (const { d } of matches) groupCount.set(deviceGroup(d.types ?? []), (groupCount.get(deviceGroup(d.types ?? [])) ?? 0) + 1);
  const groups = [...new Set(shown.map(({ d }) => deviceGroup(d.types ?? [])))].sort((a, b) =>
    a === NO_TYPE ? 1 : b === NO_TYPE ? -1 : a.localeCompare(b),
  );
  const changed = form.fieldChanges.devices !== undefined && form.fieldChanges.devices !== null;
  const total = v.devices.length;
  // The search box only helps on a long list (kept while a search is typed, so it's never a hidden filter).
  const searchable = total > SEARCH_FROM || search.trim() !== "";
  const types = p.deviceTypes.value;
  return (
    <s-section heading="Devices it fits">
      <s-stack gap="base">
        <DeviceTypeLine t={p.deviceTypes} />
        {/* The device list in its own box: "Devices" with "+ Add" at the end of the line, like the other fields. */}
        <FieldBox name="devices">
          <s-grid gridTemplateColumns="1fr auto" gap="small" alignItems="center">
            <s-heading>Devices</s-heading>
            <AddButtonModal
              name="devices"
              title="Add a device"
              form={(close) => (
                <DevicePicker
                  close={close}
                  onList={v.devices}
                  onAdd={(d) =>
                    !v.devices.some((x) => `${x.make}|${x.model}`.toLowerCase() === `${d.make}|${d.model}`.toLowerCase()) && form.set("devices", [...v.devices, d])
                  }
                />
              )}
            />
          </s-grid>
          {total === 0 ? (
            types.length ? (
              <s-banner tone="info" heading="No specific devices listed" data-no-devices>
                <s-paragraph>
                  It still shows when a shopper picks only a device type ({types.join(" or ")}). It won't show when they pick a specific device (brand and model).
                </s-paragraph>
              </s-banner>
            ) : (
              <s-banner tone="info" heading="No devices on the list" data-no-devices>
                <s-paragraph>This product won't show when a shopper picks a specific device. It can still show when they search by vehicle or don't pick a device.</s-paragraph>
              </s-banner>
            )
          ) : (
            <s-stack gap="small-200">
              <s-text color="subdued" data-devices-count>
                {search.trim()
                  ? `${num(matches.length)} of ${plural(total, "device")} match.`
                  : total > SHOW_DEVICES
                    ? `Showing ${num(SHOW_DEVICES)} of ${plural(total, "device")}. Search to find the rest.`
                    : `${plural(total, "device")}.`}
              </s-text>
              {searchable && <TextField label="Search the devices" value={search} onChange={onSearch} placeholder="e.g. iPhone 15 or tablet" />}
              <s-stack gap="base" data-field="devices">
                {shown.length === 0 && <s-text color="subdued">No device matches.</s-text>}
                {groups.map((g) => (
                  <s-stack key={g} gap="small-200" data-device-group={g}>
                    <s-text type="strong">
                      {g} · {num(groupCount.get(g) ?? 0)}
                    </s-text>
                    <s-stack direction="inline" gap="small-200">
                      {shown
                        .filter(({ d }) => deviceGroup(d.types ?? []) === g)
                        .map(({ d, i }) => (
                          <RemovableChip key={`${d.make}|${d.model}|${i}`} label={`${d.make} ${d.model}`} onRemove={() => form.set("devices", v.devices.filter((_, j) => j !== i))} />
                        ))}
                    </s-stack>
                  </s-stack>
                ))}
              </s-stack>
            </s-stack>
          )}
          <RamSays form={form} field="devices" />
        </FieldBox>
        {changed && (
          <s-banner tone="warning">
            <s-paragraph>Saving replaces RAM's device list for this product. RAM's future changes to it won't show until you use RAM's value again.</s-paragraph>
          </s-banner>
        )}
      </s-stack>
    </s-section>
  );
}

/** Polaris s-switch; its native "change" event is listened to directly. */
function Switch({ label, checked, onChange }: { label: string; checked: boolean; onChange: (checked: boolean) => void }) {
  const ref = useRef<HTMLElement & { checked?: boolean }>(null);
  const latest = useRef(onChange);
  latest.current = onChange;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const handler = () => latest.current(!!el.checked);
    el.addEventListener("change", handler);
    return () => el.removeEventListener("change", handler);
  }, []);
  useEffect(() => {
    if (ref.current && ref.current.checked !== checked) ref.current.checked = checked;
  }, [checked]);
  return <s-switch ref={ref} label={label} checked={checked || undefined} data-switch={label} />;
}

export function BuilderCard({ p, form }: { p: RamProductDetail; form: ProductForm }) {
  const v = form.values;
  const willHide = form.initial.show && !v.show;
  const impact = useApi<HideImpact>(willHide && !p.isKit ? `/products/ram/${encodeURIComponent(p.sku)}/hide-impact` : null);
  const deviceHides = p.pinsHides.filter((x) => x.action === "hide" && x.device);
  const everywhere = p.pinsHides.find((x) => x.action === "hide" && !x.device);
  const pins = p.pinsHides.filter((x) => x.action === "pin");
  const hiddenTip = `tip-${useId().replace(/:/g, "")}`;
  return (
    <s-section heading="Builder">
      <s-stack gap="base">
        {/* Why it's hidden: in Shopify's tooltip on an ⓘ button beside the switch (approved). Tooltips open
            with a mouse only; on a phone the same facts are in History. */}
        <s-stack direction="inline" gap="small-200" alignItems="center">
          <Switch label="Show in the Builder" checked={v.show} onChange={(x) => form.set("show", x)} />
          {!form.initial.show && everywhere && v.show === false && (
            <>
              <s-button icon="info" variant="tertiary" accessibilityLabel="Why it's hidden" interestFor={hiddenTip} data-action="why-hidden" />
              <s-tooltip id={hiddenTip} data-tip="hidden">
                Hidden everywhere{everywhere.reason ? `: ${everywhere.reason}` : ""} ({who(everywhere.by)}, {when(everywhere.at)}).
              </s-tooltip>
            </>
          )}
        </s-stack>
        {willHide && (
          <s-banner tone="warning" heading={p.isKit ? "This kit will be hidden everywhere" : "Hiding a part also hides its kits"} data-hide-warning>
            <s-paragraph>
              {p.isKit
                ? "After you update, shoppers and the Kit tester won't see this kit."
                : impact.status === "ready"
                  ? `After you update, ${p.sku} and ${num(impact.data.kits.length)} kit${impact.data.kits.length === 1 ? "" : "s"} that use it won't show in the Builder, nor any combination it would put together with it.`
                  : "Checking which kits use it…"}
            </s-paragraph>
            {!p.isKit && impact.status === "ready" && impact.data.partOf.length > 0 && (
              <s-paragraph>
                Not hidden: {num(impact.data.partOf.length)} other RAM part{impact.data.partOf.length === 1 ? " is" : "s are"} built with {p.sku}. Hide them separately if needed.
              </s-paragraph>
            )}
          </s-banner>
        )}
        {v.show && !form.initial.show && <s-text color="subdued">After you update, it shows in the Builder again. Hides for one device stay.</s-text>}
        {(deviceHides.length > 0 || pins.length > 0) && (
          <s-stack gap="small-200">
            <s-box padding="base" border="base" borderRadius="large" data-pins-hides>
              <s-stack gap="small-200">
                {deviceHides.map((h) => (
                  <s-text key={h.id} color="subdued">
                    Hidden for the {h.device!.make} {h.device!.model}
                    {h.reason ? ` (${h.reason})` : ""}.
                  </s-text>
                ))}
                {pins.map((x) => (
                  <s-text key={x.id} color="subdued">
                    Pinned at position {x.position ?? 1}
                    {x.device ? ` for the ${x.device.make} ${x.device.model}` : " everywhere"}.
                  </s-text>
                ))}
              </s-stack>
            </s-box>
            <s-link href="/rules">Change pins and per-device hides in Rules and ranking</s-link>
          </s-stack>
        )}
      </s-stack>
    </s-section>
  );
}

/** One part or kit as a bordered row: SKU (a link to its page), title, and an optional end (role). Stacks on a narrow card. */
function PartRow({ sku, link, title, end }: { sku: string; link: boolean; title: string | null; end?: ReactNode }) {
  return (
    <s-box padding="small" paddingInline="base" border="base" borderRadius="large" data-part-row={sku}>
      <s-query-container>
        <s-grid gridTemplateColumns={end ? PART_ROW : USED_IN_ROW} gap="small" alignItems="center" justifyItems="start">
          {link ? <s-link href={productHref(sku)}>{sku}</s-link> : <s-text>{sku}</s-text>}
          <s-text>{title ?? ""}</s-text>
          {end}
        </s-grid>
      </s-query-container>
    </s-box>
  );
}

export function PartsCard({ p }: { p: RamProductDetail }) {
  return (
    <>
      {p.parts.length > 0 && (
        <s-section heading={p.isKit ? "Kit parts" : "Built from"}>
          <s-stack gap="small">
            <s-text color="subdued">{p.isKit ? "This kit is built from these RAM parts. Hiding one of them also hides this kit." : "RAM lists these parts as part of this product."}</s-text>
            <s-stack gap="small-200" data-part-rows>
              {p.parts.map((x) => (
                <PartRow
                  key={x.sku}
                  sku={x.sku}
                  link={x.inRamData}
                  title={x.title}
                  end={
                    <s-stack direction="inline" gap="small-200" alignItems="center">
                      <s-text color="subdued">{roleText(x.roles)}</s-text>
                      {!x.inRamData && <s-badge tone="neutral">Not in RAM's data</s-badge>}
                    </s-stack>
                  }
                />
              ))}
            </s-stack>
          </s-stack>
        </s-section>
      )}
      {!p.isKit && (
        <s-section heading={`Listed as a part of ${num(p.usedInCount)} RAM product${p.usedInCount === 1 ? "" : "s"}`}>
          <s-stack gap="small-200" data-used-in-rows>
            {p.usedIn.slice(0, LIST_USED_IN).map((k) => (
              <PartRow key={k.sku} sku={k.sku} link title={k.title} />
            ))}
            {p.usedInCount > LIST_USED_IN && <s-text color="subdued">…and {num(p.usedInCount - LIST_USED_IN)} more</s-text>}
            {p.usedInCount === 0 && <s-text color="subdued">None</s-text>}
          </s-stack>
        </s-section>
      )}
    </>
  );
}
