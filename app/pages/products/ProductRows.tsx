// One table row per product on the Products screen (approved design, P.4).
// Columns: RAM SKU · Description · Type · Connects · Mounting · Where it mounts ·
// Fits · GPS City product · Availability · Actions (R.2: View / Edit / Hide icons;
// R.3: View and Edit open the product's own page; they are real links).

import { AVAILABILITY, HOW_LINKED, ballText, hiddenText, linkWarnings, locationText, plural, shorten } from "./labels";
import type { ProductRow } from "./types";

/** How many "where it mounts" places to show before "+ N more". */
const MAX_PLACES = 3;

export function ProductTableHeader() {
  return (
    <s-table-header-row>
      <s-table-header listSlot="primary">RAM SKU</s-table-header>
      <s-table-header listSlot="secondary">Description</s-table-header>
      <s-table-header listSlot="labeled">Type</s-table-header>
      <s-table-header listSlot="labeled">Connects</s-table-header>
      <s-table-header listSlot="labeled">Mounting</s-table-header>
      <s-table-header listSlot="labeled">Where it mounts</s-table-header>
      <s-table-header listSlot="labeled" format="numeric">
        Fits
      </s-table-header>
      <s-table-header listSlot="labeled">GPS City product</s-table-header>
      <s-table-header listSlot="inline">Availability</s-table-header>
      <s-table-header listSlot="inline">Actions</s-table-header>
    </s-table-header-row>
  );
}

export interface RowActions {
  /** The product's page (View and Edit) */
  href: string;
  onHide: () => void;
  onShow: () => void;
}

export function ProductTableRow({ row, actions }: { row: ProductRow; actions: RowActions }) {
  const ram = row.kind === "ram";
  const hidden = hiddenText(row.hidden);
  const avail = AVAILABILITY[row.availability];
  const problem = linkWarnings(row.linked).length > 0;
  const name = ram ? row.sku! : row.title ?? "this GPS City product";
  return (
    <s-table-row>
      <s-table-cell>
        <s-stack gap="small-300">
          {ram ? (
            <s-link href={actions.href} data-sku={row.sku}>
              {row.sku}
            </s-link>
          ) : (
            <s-text type="strong">—</s-text>
          )}
          {(row.corrected || hidden || row.isLegacy || !ram || problem) && (
            <s-stack direction="inline" gap="small-300">
              {!ram && <s-badge tone="info">GPS City only</s-badge>}
              {problem && <s-badge tone="critical">Link problem</s-badge>}
              {row.corrected && <s-badge tone="info">Corrected</s-badge>}
              {hidden && <s-badge tone="neutral">{hidden}</s-badge>}
              {row.isLegacy && <s-badge tone="neutral">Legacy</s-badge>}
            </s-stack>
          )}
        </s-stack>
      </s-table-cell>
      <s-table-cell>{shorten(row.title)}</s-table-cell>
      <s-table-cell>{row.typeLabel}</s-table-cell>
      <s-table-cell>
        {ram ? (
          <s-stack gap="small-300">
            <s-text>{ballText(row.ballSize)}</s-text>
            {row.holePatterns.length > 0 && <s-text color="subdued">{row.holePatterns.join(", ")}</s-text>}
          </s-stack>
        ) : (
          "—"
        )}
      </s-table-cell>
      <s-table-cell>
        <Mounting row={row} />
      </s-table-cell>
      <s-table-cell>
        <Places row={row} />
      </s-table-cell>
      <s-table-cell>
        <Fits row={row} />
      </s-table-cell>
      <s-table-cell>
        <GpsProduct row={row} />
      </s-table-cell>
      <s-table-cell>
        <s-badge tone={avail.tone}>{avail.label}</s-badge>
      </s-table-cell>
      <s-table-cell>
        <s-stack direction="inline" gap="small-300" data-actions={name}>
          <s-button icon="view" accessibilityLabel={`View ${name}`} href={actions.href} data-action="view" />
          {ram && <s-button icon="edit" accessibilityLabel={`Edit ${name}`} href={actions.href} data-action="edit" />}
          {ram &&
            (row.hidden?.everywhere ? (
              <s-button accessibilityLabel={`Show ${name} in the Builder again`} onClick={actions.onShow} data-action="show">
                Show
              </s-button>
            ) : (
              <s-button icon="hide" tone="critical" accessibilityLabel={`Hide ${name} from the Builder`} onClick={actions.onHide} data-action="hide" />
            ))}
        </s-stack>
      </s-table-cell>
    </s-table-row>
  );
}

function Mounting({ row }: { row: ProductRow }) {
  if (row.kind !== "ram") return <>—</>;
  return (
    <s-stack gap="small-300">
      {row.mountMethods.length > 0 ? <s-text>{row.mountMethods.join(", ")}</s-text> : <s-text color="subdued">Not given</s-text>}
      {row.drilling === "required" && <s-badge tone="caution">Drilling needed</s-badge>}
    </s-stack>
  );
}

function Places({ row }: { row: ProductRow }) {
  if (row.locations.length === 0) return <>—</>;
  const shown = row.locations.slice(0, MAX_PLACES);
  const more = row.locations.length - shown.length;
  return (
    <s-stack direction="inline" gap="small-300">
      {shown.map((l, i) => (
        <s-chip key={i}>{locationText(l)}</s-chip>
      ))}
      {more > 0 && <s-text color="subdued">+ {more} more</s-text>}
    </s-stack>
  );
}

function Fits({ row }: { row: ProductRow }) {
  if (row.kind !== "ram") return <>—</>;
  if (row.deviceCount === 0 && row.vehicleCount === 0) return <>—</>;
  return (
    <s-stack gap="small-300">
      {row.deviceCount > 0 && <s-text>{plural(row.deviceCount, "device")}</s-text>}
      {row.vehicleCount > 0 && <s-text color="subdued">{plural(row.vehicleCount, "vehicle")}</s-text>}
    </s-stack>
  );
}

function GpsProduct({ row }: { row: ProductRow }) {
  if (row.linked.length === 0) return <s-text color="subdued">Not sold</s-text>;
  const first = row.linked[0];
  const how = row.kind === "ram" && first.method ? HOW_LINKED[first.method] ?? null : null;
  const warnings = linkWarnings(row.linked);
  return (
    <s-stack gap="small-300">
      <s-text type="strong">{shorten(first.title, 70)}</s-text>
      <s-text color="subdued">{[first.gpsSku ? `SKU ${first.gpsSku}` : null, how].filter(Boolean).join(" · ") || "—"}</s-text>
      {row.linked.length > 1 && <s-text color="subdued">+ {plural(row.linked.length - 1, "more GPS City product")}</s-text>}
      {warnings.map((w) => (
        <s-badge key={w} tone="warning">
          {w}
        </s-badge>
      ))}
    </s-stack>
  );
}
