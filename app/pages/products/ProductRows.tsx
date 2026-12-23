// One table row per product on the Products screen, in the reference style
// (approved): one line per cell, the longer details in a tooltip.
// Columns: Product (RAM SKU) · Description · Type · Connects & mounting ·
// Where it mounts · Fits · GPS City product · Status (badges) · Actions (View,
// and Hide or Show).
//
// Tooltips (Shopify's s-tooltip, App Home web components v2.0) only open from
// a link or button, and only with a mouse or trackpad (shopify.dev, Tooltip:
// "they're desktop-only"). So each detail sits on an s-clickable that is also a
// link to the product's page: on a phone, tapping it opens the page with every
// detail. Problems and hides stay visible as badges, never only in a tooltip
// (Tooltip best practices: "Never hide essential information, errors ...").

import { useId, type ReactNode } from "react";
import { AVAILABILITY, HOW_LINKED, ballText, hiddenText, linkWarnings, locationText, plural, shorten } from "./labels";
import type { ProductRow } from "./types";

/** Longest description and place text shown in the row; the full text is in the tooltip. */
const DESCRIPTION_CHARS = 42;
const PLACE_CHARS = 26;
const GPS_TITLE_CHARS = 24;

/**
 * Keeps a cell on one line (the table scrolls sideways on a narrow window).
 * Shopify's components can't be styled inside, but app-owned wrappers around
 * them can (shopify.dev, "Migrate from Polaris React to Polaris web components").
 */
function Line({ children }: { children: ReactNode }) {
  return <div style={{ whiteSpace: "nowrap" }}>{children}</div>;
}

/**
 * Text with a tooltip: a plain-looking link to the product's page (dotted
 * underline, so it reads as "point here for more") and Shopify's tooltip.
 */
function Tip({ href, text, lines, cell }: { href: string; text: string; lines: string[]; cell: string }) {
  const id = `tip-${useId().replace(/:/g, "")}`;
  return (
    <>
      <s-clickable href={href} interestFor={id} data-cell={cell}>
        <span style={{ textDecoration: "underline dotted", textUnderlineOffset: "3px" }}>{text}</span>
      </s-clickable>
      <s-tooltip id={id} data-tip={cell}>
        {lines.map((l, i) => (
          <s-paragraph key={i}>{l}</s-paragraph>
        ))}
      </s-tooltip>
    </>
  );
}

export function ProductTableHeader() {
  return (
    <s-table-header-row>
      <s-table-header listSlot="primary">Product</s-table-header>
      <s-table-header listSlot="secondary">Description</s-table-header>
      <s-table-header listSlot="labeled">Type</s-table-header>
      <s-table-header listSlot="labeled">Connects &amp; mounting</s-table-header>
      <s-table-header listSlot="labeled">Where it mounts</s-table-header>
      <s-table-header listSlot="labeled">Fits</s-table-header>
      <s-table-header listSlot="labeled">GPS City product</s-table-header>
      <s-table-header listSlot="inline">Status</s-table-header>
      <s-table-header listSlot="inline">Actions</s-table-header>
    </s-table-header-row>
  );
}

export interface RowActions {
  /** The product's page (View, and every detail link in the row) */
  href: string;
  onHide: () => void;
  onShow: () => void;
}

export function ProductTableRow({ row, actions }: { row: ProductRow; actions: RowActions }) {
  const ram = row.kind === "ram";
  const name = ram ? row.sku! : row.title ?? "this GPS City product";
  const viewTip = `tip-${useId().replace(/:/g, "")}`;
  const hideTip = `tip-${useId().replace(/:/g, "")}`;
  return (
    <s-table-row accessibilityLabel={name}>
      <s-table-cell>
        <Line>
          {ram ? (
            <s-link href={actions.href} data-sku={row.sku}>
              {row.sku}
            </s-link>
          ) : (
            <s-text type="strong">—</s-text>
          )}
        </Line>
      </s-table-cell>
      <s-table-cell>
        <Line>
          <Description row={row} href={actions.href} />
        </Line>
      </s-table-cell>
      <s-table-cell>
        <Line>{row.typeLabel}</Line>
      </s-table-cell>
      <s-table-cell>
        <Line>
          <ConnectsMounting row={row} href={actions.href} />
        </Line>
      </s-table-cell>
      <s-table-cell>
        <Line>
          <Places row={row} href={actions.href} />
        </Line>
      </s-table-cell>
      <s-table-cell>
        <Line>
          <Fits row={row} />
        </Line>
      </s-table-cell>
      <s-table-cell>
        <Line>
          <GpsProduct row={row} href={actions.href} />
        </Line>
      </s-table-cell>
      <s-table-cell>
        <Status row={row} />
      </s-table-cell>
      <s-table-cell>
        <s-stack direction="inline" gap="small-300" data-actions={name}>
          <s-button icon="view" accessibilityLabel={`View ${name}`} href={actions.href} interestFor={viewTip} data-action="view" />
          <s-tooltip id={viewTip}>View</s-tooltip>
          {ram &&
            (row.hidden?.everywhere ? (
              <s-button accessibilityLabel={`Show ${name} in the Builder again`} onClick={actions.onShow} data-action="show">
                Show
              </s-button>
            ) : (
              <>
                <s-button icon="hide" tone="critical" accessibilityLabel={`Hide ${name} from the Builder`} onClick={actions.onHide} interestFor={hideTip} data-action="hide" />
                <s-tooltip id={hideTip}>Hide from the Builder</s-tooltip>
              </>
            ))}
        </s-stack>
      </s-table-cell>
    </s-table-row>
  );
}

/** The description, shortened; the whole of it in a tooltip when it was cut. */
function Description({ row, href }: { row: ProductRow; href: string }) {
  const short = shorten(row.title, DESCRIPTION_CHARS);
  if (!row.title || short === row.title) return <span data-cell="description">{short}</span>;
  return <Tip href={href} text={short} lines={[row.title]} cell="description" />;
}

/** Ball size in the row; hole patterns, mounting and drilling in the tooltip. */
function ConnectsMounting({ row, href }: { row: ProductRow; href: string }) {
  if (row.kind !== "ram") return <>—</>;
  const lines = [
    row.holePatterns.length > 0 ? `Hole patterns: ${row.holePatterns.join(", ")}` : null,
    row.mountMethods.length > 0 ? `Mounting: ${row.mountMethods.join(", ")}` : "Mounting not given",
    row.drilling === "required" ? "Drilling needed" : null,
  ].filter((l): l is string => !!l);
  return <Tip href={href} text={ballText(row.ballSize)} lines={lines} cell="connects" />;
}

/** The first place (+ how many more); every place in the tooltip. */
function Places({ row, href }: { row: ProductRow; href: string }) {
  if (row.locations.length === 0) return <>—</>;
  const all = row.locations.map(locationText);
  const first = shorten(all[0], PLACE_CHARS);
  const more = all.length - 1;
  const text = more > 0 ? `${first} +${more}` : first;
  if (more === 0 && first === all[0]) return <span data-cell="places">{text}</span>;
  return <Tip href={href} text={text} lines={all} cell="places" />;
}

function Fits({ row }: { row: ProductRow }) {
  if (row.kind !== "ram") return <>—</>;
  if (row.deviceCount === 0 && row.vehicleCount === 0) return <>—</>;
  return (
    <span data-cell="fits">
      {[row.deviceCount > 0 ? plural(row.deviceCount, "device") : null, row.vehicleCount > 0 ? plural(row.vehicleCount, "vehicle") : null]
        .filter(Boolean)
        .join(" · ")}
    </span>
  );
}

/** The linked GPS City SKU (+ how many more); its title, how it's linked and any link problem in the tooltip. */
function GpsProduct({ row, href }: { row: ProductRow; href: string }) {
  if (row.linked.length === 0) return <s-text color="subdued">Not sold</s-text>;
  const first = row.linked[0];
  const how = row.kind === "ram" && first.method ? HOW_LINKED[first.method] ?? null : null;
  const more = row.linked.length - 1;
  const label = first.gpsSku ?? shorten(first.title, GPS_TITLE_CHARS);
  const lines = [
    first.title ?? "—",
    [first.gpsSku ? `SKU ${first.gpsSku}` : null, how].filter(Boolean).join(" · ") || null,
    more > 0 ? `+ ${plural(more, "more GPS City product")}` : null,
    ...linkWarnings(row.linked),
  ].filter((l): l is string => !!l);
  return <Tip href={href} text={more > 0 ? `${label} +${more}` : label} lines={lines} cell="gps" />;
}

/**
 * Availability, then what needs a look. Always visible, never only in a tooltip.
 * "GPS City only" is already the Type, so it isn't repeated here.
 */
function Status({ row }: { row: ProductRow }) {
  const avail = AVAILABILITY[row.availability];
  const hidden = hiddenText(row.hidden);
  const problem = linkWarnings(row.linked).length > 0;
  return (
    <s-stack direction="inline" gap="small-300" data-cell="status">
      <s-badge tone={avail.tone}>{avail.label}</s-badge>
      {problem && <s-badge tone="critical">Link problem</s-badge>}
      {hidden && <s-badge tone="neutral">{hidden}</s-badge>}
      {row.corrected && <s-badge tone="info">Corrected</s-badge>}
      {row.isLegacy && <s-badge tone="neutral">Legacy</s-badge>}
    </s-stack>
  );
}
