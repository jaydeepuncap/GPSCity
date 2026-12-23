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
//
// A click anywhere on a row opens the product's page (Uncap Quote app list
// style), through Shopify's s-table-row clickDelegate: the click goes to the
// row's SKU link (or, for a GPS City only row, its View button). Every link in
// a row goes to that same page; Hide and Show stop the click there so the row
// doesn't also open the page.

import { useEffect, useId, useRef, type ReactNode } from "react";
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
  const openId = `open-${useId().replace(/:/g, "")}`;
  return (
    <s-table-row accessibilityLabel={name} clickDelegate={openId} data-click-delegate={openId}>
      <s-table-cell>
        <Line>
          {ram && row.linked.length === 0 ? (
            // Not sold (approved): RAM's own small picture beside the RAM SKU (Shopify's placeholder until a RAM
            // update has saved it). Rows GPS City sells show the GPS City product's picture in its own column instead.
            <s-stack direction="inline" gap="small-200" alignItems="center">
              <s-thumbnail src={row.ramImageUrl ?? undefined} alt={row.title ?? row.sku!} size="small-200" data-ram-thumbnail={row.ramImageUrl ? "image" : "placeholder"} />
              <s-link id={openId} href={actions.href} data-sku={row.sku}>
                {row.sku}
              </s-link>
            </s-stack>
          ) : ram ? (
            <s-link id={openId} href={actions.href} data-sku={row.sku}>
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
          <s-button id={ram ? undefined : openId} icon="view" accessibilityLabel={`View ${name}`} href={actions.href} interestFor={viewTip} data-action="view" />
          <s-tooltip id={viewTip}>View</s-tooltip>
          {ram &&
            (row.hidden?.everywhere ? (
              <RowButton accessibilityLabel={`Show ${name} in the Builder again`} onPress={actions.onShow} action="show">
                Show
              </RowButton>
            ) : (
              <>
                <RowButton icon="hide" tone="critical" accessibilityLabel={`Hide ${name} from the Builder`} onPress={actions.onHide} interestFor={hideTip} action="hide" />
                <s-tooltip id={hideTip}>Hide from the Builder</s-tooltip>
              </>
            ))}
        </s-stack>
      </s-table-cell>
    </s-table-row>
  );
}

/**
 * A row button that does its own thing (Hide, Show) without the row's click
 * also opening the product's page: its click is handled on the button and
 * stopped there (React's own onClick runs at the page root, after the row).
 */
function RowButton({
  onPress,
  action,
  children,
  ...attrs
}: {
  onPress: () => void;
  action: string;
  children?: ReactNode;
  icon?: string;
  tone?: string;
  accessibilityLabel: string;
  interestFor?: string;
}) {
  const ref = useRef<HTMLElement>(null);
  const latest = useRef(onPress);
  latest.current = onPress;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const handler = (e: Event) => {
      e.stopPropagation();
      latest.current();
    };
    el.addEventListener("click", handler);
    return () => el.removeEventListener("click", handler);
  }, []);
  return (
    <s-button ref={ref} {...attrs} data-action={action}>
      {children}
    </s-button>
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
  // The GPS City product's small picture beside its name (approved: in this column, not beside the RAM SKU):
  // the first linked product that has one, else Shopify's placeholder.
  const image = row.linked.find((l) => l.imageUrl)?.imageUrl ?? null;
  return (
    <s-stack direction="inline" gap="small-200" alignItems="center">
      <s-thumbnail src={image ?? undefined} alt={first.title ?? label} size="small-200" data-thumbnail={image ? "image" : "placeholder"} />
      <Tip href={href} text={more > 0 ? `${label} +${more}` : label} lines={lines} cell="gps" />
    </s-stack>
  );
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
