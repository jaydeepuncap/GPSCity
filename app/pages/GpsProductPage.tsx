// A GPS City product with no RAM match ("GPS City only") on its own page
// (R.3, approved choice 1): what it is, Open in Shopify, its history, and the
// existing "Link to a RAM product" form (POST /api/matching/manual-link).

import { useState } from "react";
import { useParams } from "react-router";
import { ErrorState, Loading, OutsideAdmin } from "../components/states";
import { toast } from "../lib/api";
import { when, who } from "../lib/format";
import { useApi } from "../lib/useApi";
import { LinkForm } from "./matching/LinkForm";
import { listAddress } from "./ProductPage";
import { productHref } from "./product/cards";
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
  return (
    <s-page heading={g.title ?? g.handle}>
      {back}
      <s-stack gap="base">
        <s-stack direction="inline" gap="small-200">
          <s-badge tone="info">GPS City only</s-badge>
          {avail && <s-badge tone={avail.tone}>{avail.label}</s-badge>}
        </s-stack>
        <s-paragraph color="subdued">This GPS City product has no RAM match, so it has no RAM values to correct. If it really is a RAM product, link it below.</s-paragraph>
        <s-query-container>
          <s-grid gridTemplateColumns="@container (inline-size > 900px) 1fr 1fr, 1fr" gap="base">
            <s-section heading="GPS City product">
              <s-stack gap="small">
                <s-text type="strong">{g.title ?? g.handle}</s-text>
                <s-text color="subdued">
                  {[g.gpsSku ? `SKU ${g.gpsSku}` : null, g.mpn ? `MPN ${g.mpn}` : null, g.barcode ? `Barcode ${g.barcode}` : null, g.vendor ? `Vendor ${g.vendor}` : null].filter(Boolean).join(" · ") ||
                    "No SKU, MPN or barcode"}
                </s-text>
                {g.manual && (
                  <s-text color="subdued">
                    Marked by staff ({who(g.manual.by)}, {when(g.manual.at)}){g.manual.reason ? `: ${g.manual.reason}` : ""}.
                  </s-text>
                )}
                {warnings.map((w) => (
                  <s-badge key={w} tone="warning">
                    {w}
                  </s-badge>
                ))}
                <s-text color="subdued">Read from Shopify {when(g.readAt)}.</s-text>
                <s-stack direction="inline" gap="small">
                  {g.numericId ? (
                    <s-button href={`shopify://admin/products/${g.numericId}`} target="_top">
                      Open in Shopify
                    </s-button>
                  ) : (
                    <s-text color="subdued">Can't open in Shopify: this test product came from the spreadsheet file.</s-text>
                  )}
                  <s-button onClick={() => setChanging((c) => !c)} data-action="change-link">
                    {changing ? "Cancel" : "Link to a RAM product"}
                  </s-button>
                </s-stack>
                {changing && (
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
                )}
              </s-stack>
            </s-section>
            <s-section heading="History">
              <HistoryList initial={history} query={{ variantId }} />
            </s-section>
          </s-grid>
        </s-query-container>
      </s-stack>
    </s-page>
  );
}
