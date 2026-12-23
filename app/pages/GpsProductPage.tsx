// A GPS City product with no RAM match ("GPS City only") on its own page
// (R.3, approved choice 1): what it is, Open in Shopify, its history, and the
// existing "Link to a RAM product" form (POST /api/matching/manual-link).
//
// Same frame as the RAM product page (Shopify App Home v2.0 s-page): "GPS City
// only" as the accessory badge beside the heading, the same top card (picture,
// title, SKU chip, actions at the right end), the product's facts as bordered
// tiles under "Basic information", and History in the aside slot.

import { useState } from "react";
import { useParams } from "react-router";
import { ErrorState, Loading, OutsideAdmin } from "../components/states";
import { toast } from "../lib/api";
import { when, who } from "../lib/format";
import { useApi } from "../lib/useApi";
import { LinkForm } from "./matching/LinkForm";
import { listAddress } from "./ProductPage";
import { FactTile, productHref } from "./product/cards";
import { HistoryList } from "./products/HistoryList";
import { AVAILABILITY, linkWarnings } from "./products/labels";
import type { GpsProductDetail } from "./products/types";

export function GpsProductPage() {
  const variantId = useParams().variantId ?? "";
  const detail = useApi<GpsProductDetail>(`/products/gps/${encodeURIComponent(variantId)}`);
  const [linked, setLinked] = useState<string | null>(null);
  const [changing, setChanging] = useState(false);

  const back = (
    <s-link slot="breadcrumb-actions" href={listAddress()}>
      Products
    </s-link>
  );
  if (detail.status === "outside") {
    return (
      <s-page heading="GPS City product">
        <OutsideAdmin />
      </s-page>
    );
  }
  if (linked) {
    // After linking to a RAM SKU it is no longer "GPS City only": point to its RAM product.
    return (
      <s-page heading="GPS City product">
        {back}
        <s-banner tone="success" heading="Link changed" data-linked-to={linked}>
          <s-paragraph>It is now part of its RAM product.</s-paragraph>
          <s-link href={productHref(linked)}>Open {linked}</s-link>
        </s-banner>
      </s-page>
    );
  }
  if (detail.status === "loading") {
    return (
      <s-page heading="GPS City product">
        {back}
        <Loading what="Loading the GPS City product…" />
      </s-page>
    );
  }
  if (detail.status === "error") {
    return (
      <s-page heading="GPS City product">
        {back}
        <ErrorState message={detail.message} onRetry={detail.reload} />
      </s-page>
    );
  }
  const { product: g, history } = detail.data;
  const avail = g.availability ? AVAILABILITY[g.availability.trim().toLowerCase() as keyof typeof AVAILABILITY] : null;
  const warnings = linkWarnings([g]);
  const facts: Array<[string, string]> = [
    ["SKU", g.gpsSku ?? "—"],
    ["MPN", g.mpn ?? "—"],
    ["Barcode", g.barcode ?? "—"],
    ["Vendor", g.vendor ?? "—"],
  ];
  return (
    <s-page heading={g.title ?? g.handle}>
      {back}
      <s-badge slot="accessory" tone="info" data-type-badge>
        GPS City only
      </s-badge>
      {/* The top card (approved: same as the RAM product page): the product as a line item (its own picture
          from Shopify or Shopify's placeholder, bold title, SKU chip, warnings), its actions at the right end
          of the top row (under the title on a narrow screen), and under a thin line what it means plus the
          link form. */}
      <s-section>
        <s-stack gap="base">
          <s-query-container>
            <s-grid gridTemplateColumns="@container (inline-size > 640px) 1fr auto, 1fr" gap="base" alignItems="center">
              <s-grid gridTemplateColumns="auto 1fr" gap="base" alignItems="center" data-title-line>
                <s-thumbnail src={g.imageUrl ?? undefined} alt={g.title ?? g.handle} size="base" data-thumbnail={g.imageUrl ? "image" : "placeholder"} />
                <s-stack gap="small-200">
                  <s-text type="strong">{g.title ?? g.handle}</s-text>
                  <s-stack direction="inline" gap="small-200" alignItems="center">
                    {g.gpsSku && (
                      <s-badge tone="neutral" data-sku-chip>
                        {g.gpsSku}
                      </s-badge>
                    )}
                    {warnings.map((w) => (
                      <s-badge key={w} tone="warning">
                        {w}
                      </s-badge>
                    ))}
                  </s-stack>
                </s-stack>
              </s-grid>
              <s-stack direction="inline" gap="small-200" alignItems="center" data-product-actions>
                {g.numericId && (
                  // Shopify App Home v2.0 Navigation docs: shopify://admin/products/<id>, target _top.
                  <s-button href={`shopify://admin/products/${g.numericId}`} target="_top" data-action="open-in-shopify">
                    Open in Shopify
                  </s-button>
                )}
                <s-button onClick={() => setChanging((c) => !c)} data-action="change-link">
                  {changing ? "Cancel" : "Link to a RAM product"}
                </s-button>
              </s-stack>
            </s-grid>
          </s-query-container>
          <s-divider />
          <s-stack gap="small-200" data-gps-city>
            <s-text color="subdued">This GPS City product has no RAM match, so it has no RAM values to correct. If it really is a RAM product, link it below.</s-text>
            {!g.numericId && <s-text color="subdued">Can't open in Shopify: this test product came from the spreadsheet file.</s-text>}
            {g.manual && (
              <s-text color="subdued">
                Marked by staff ({who(g.manual.by)}, {when(g.manual.at)}){g.manual.reason ? `: ${g.manual.reason}` : ""}.
              </s-text>
            )}
          </s-stack>
          {changing && (
            <s-box padding="base" border="base" borderRadius="large" data-link-form>
              <LinkForm
                row={{ ...g, ramSku: null }}
                onCancel={() => setChanging(false)}
                onDone={(message, linkedTo) => {
                  toast(message);
                  if (linkedTo) setLinked(linkedTo);
                  else {
                    setChanging(false);
                    detail.reload();
                  }
                }}
              />
            </s-box>
          )}
        </s-stack>
      </s-section>

      {/* Facts as bordered tiles, like the RAM product page's Basic information: 3 across on a wide card, 2 on a narrow one. */}
      <s-section heading="Basic information" subheading="From Shopify. Change these in Shopify.">
        <s-query-container>
          <s-grid gridTemplateColumns="@container (inline-size > 560px) 1fr 1fr 1fr, 1fr 1fr" gap="small" alignItems="start">
            {facts.map(([k, v]) => (
              <FactTile key={k} label={k} name={k}>
                <s-text fontWeight="semibold">{v}</s-text>
              </FactTile>
            ))}
            <FactTile label="Availability" name="Availability">
              {avail ? (
                <s-stack direction="inline">
                  <s-badge tone={avail.tone}>{avail.label}</s-badge>
                </s-stack>
              ) : (
                <s-text fontWeight="semibold">—</s-text>
              )}
            </FactTile>
            <FactTile label="Read from Shopify" name="Read from Shopify">
              <s-text fontWeight="semibold">{when(g.readAt)}</s-text>
            </FactTile>
          </s-grid>
        </s-query-container>
      </s-section>

      <s-stack slot="aside" gap="base" data-side-column>
        {/* History in its own card at the bottom of the right column (approved: like the Uncap Quote app's Activity). */}
        <s-box padding="base" background="base" border="base" borderRadius="large" data-history-card>
          <s-stack gap="base">
            <s-heading>History</s-heading>
            <HistoryList initial={history} query={{ variantId }} />
          </s-stack>
        </s-box>
      </s-stack>
    </s-page>
  );
}
