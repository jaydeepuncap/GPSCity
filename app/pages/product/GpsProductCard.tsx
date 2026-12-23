// The GPS City product card of the product page (R.3, approved design): the
// linked Shopify product(s), "Select product" (Shopify's own product picker,
// only RAM-vendor products) and the bin icon to remove the link. The choice is
// part of the form and saved with Update (R.1 server rules: known, not
// deleted, RAM vendor; any other linked product becomes "no RAM match").

import { useState } from "react";
import { hasResourcePicker, pickVariant } from "../../lib/api";
import { when, who } from "../../lib/format";
import { useApi } from "../../lib/useApi";
import { AVAILABILITY, HOW_LINKED, linkWarnings } from "../products/labels";
import type { LinkedDetail, RamProductDetail } from "../products/types";
import type { ProductForm } from "./useProductForm";

/** Shopify search syntax for the RAM vendors in Settings, e.g. vendor:'RAM Mount'. */
export const vendorQuery = (vendors: string[]) => vendors.map((v) => `vendor:'${v.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`).join(" OR ");

export function GpsProductCard({ p, form }: { p: RamProductDetail; form: ProductForm }) {
  const settings = useApi<{ ramVendors: string[] }>("/settings");
  const [error, setError] = useState<string | null>(null);
  const link = form.values.link;
  const vendors = settings.status === "ready" ? settings.data.ramVendors : ["RAM Mount"];

  const select = () => {
    setError(null);
    pickVariant(vendorQuery(vendors))
      .then((picked) => {
        if (!picked) return;
        if (link.kind === "keep" && p.gpsCity.length === 1 && p.gpsCity[0].variantId === picked.variantId) return; // already linked
        form.set("link", { kind: "pick", picked });
      })
      .catch((e: Error) => setError(e.message));
  };

  return (
    <s-section heading="GPS City product" subheading={`Only products from a RAM vendor (${vendors.join(", ")}) are shown. A new product must be read from Shopify first.`}>
      {/* The card's own actions in its header (Section best practices: accessory takes actions, two at most). */}
      <s-button slot="accessory" onClick={select} disabled={!hasResourcePicker() || undefined} data-action="select-product">
        Select product
      </s-button>
      {link.kind === "keep" && p.gpsCity.length > 0 && (
        <s-button slot="accessory" icon="delete" tone="critical" accessibilityLabel="Remove the link to the GPS City product" onClick={() => form.set("link", { kind: "remove" })} data-action="remove-link" />
      )}
      {link.kind !== "keep" && (
        <s-button slot="accessory" variant="tertiary" onClick={() => form.set("link", { kind: "keep" })} data-action="keep-link">
          Keep the current link
        </s-button>
      )}
      <s-stack gap="base">
        {link.kind === "keep" &&
          (p.gpsCity.length ? (
            p.gpsCity.map((g) => <Linked key={g.variantId} g={g} />)
          ) : (
            <s-text color="subdued">Not sold by GPS City. Select the GPS City product that is this RAM product.</s-text>
          ))}
        {link.kind === "pick" && (
          <s-banner tone="info" heading="Will be linked when you update" data-link-choice="pick">
            <s-paragraph>
              {link.picked.title}
              {link.picked.sku ? ` (SKU ${link.picked.sku})` : ""}.
              {p.gpsCity.length > 0 ? ` ${p.gpsCity.map((g) => g.title ?? g.handle).join(", ")} will be marked “no RAM match”, so ${p.sku} stays linked once.` : ""}
            </s-paragraph>
          </s-banner>
        )}
        {link.kind === "remove" && (
          <s-banner tone="warning" heading="The link will be removed when you update" data-link-choice="remove">
            <s-paragraph>{p.gpsCity.map((g) => g.title ?? g.handle).join(", ")} will be marked “no RAM match” and show under GPS City only.</s-paragraph>
          </s-banner>
        )}
        {error && (
          <s-banner tone="critical">
            <s-paragraph>{error}</s-paragraph>
          </s-banner>
        )}
        {!hasResourcePicker() && <s-text color="subdued">Shopify's product picker opens only inside the Shopify admin.</s-text>}
      </s-stack>
    </s-section>
  );
}

function Linked({ g }: { g: LinkedDetail }) {
  const warnings = linkWarnings([g]);
  const avail = g.availability ? AVAILABILITY[g.availability.trim().toLowerCase() as keyof typeof AVAILABILITY] : null;
  const how = g.manual ? `chosen by staff (${who(g.manual.by)}, ${when(g.manual.at)}${g.manual.reason ? `: ${g.manual.reason}` : ""})` : g.method ? HOW_LINKED[g.method] ?? g.method : null;
  const hasBadges = !!avail || !!g.status || g.availableForSale === false;
  // One bordered tile per linked product (same tile as the page's facts).
  return (
    <s-box padding="base" border="base" borderRadius="large" data-linked={g.variantId}>
      <s-stack gap="small-200">
        <s-text type="strong">{g.title ?? g.handle}</s-text>
        <s-text color="subdued">{[g.gpsSku ? `SKU ${g.gpsSku}` : null, g.mpn ? `MPN ${g.mpn}` : null, g.barcode ? `Barcode ${g.barcode}` : null].filter(Boolean).join(" · ") || "No SKU, MPN or barcode"}</s-text>
        {hasBadges && (
          <s-stack direction="inline" gap="small-300">
            {avail && <s-badge tone={avail.tone}>{avail.label}</s-badge>}
            {g.status && <s-badge tone={g.status.toUpperCase() === "ACTIVE" ? "success" : "neutral"}>{g.status.charAt(0).toUpperCase() + g.status.slice(1).toLowerCase()}</s-badge>}
            {g.availableForSale === false && <s-badge tone="warning">Out of stock</s-badge>}
          </s-stack>
        )}
        {how && <s-text color="subdued">Linked {how}.</s-text>}
        {warnings.length > 0 && (
          <s-stack direction="inline" gap="small-300">
            {warnings.map((w) => (
              <s-badge key={w} tone="warning">
                {w}
              </s-badge>
            ))}
          </s-stack>
        )}
        {g.numericId ? (
          // Shopify App Home v2.0 Navigation docs: shopify://admin/products/<id>, target _top.
          <s-stack direction="inline">
            <s-button href={`shopify://admin/products/${g.numericId}`} target="_top" data-action="open-in-shopify">
              Open in Shopify
            </s-button>
          </s-stack>
        ) : (
          <s-text color="subdued">Can't open in Shopify: this test product came from the spreadsheet file and has no Shopify number.</s-text>
        )}
      </s-stack>
    </s-box>
  );
}
