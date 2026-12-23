// The product card at the top of the RAM product page (R.3; approved: "one
// product card at the top"): the RAM product (title, SKU chip, badges), its actions at the right end of the top row (Open in Shopify,
// "Select product" = Shopify's own product picker, only RAM-vendor products,
// and the bin icon to remove the link), and under a thin line the linked GPS
// City product(s). The link choice is part of the form and saved with Update
// (R.1 server rules: known, not deleted, RAM vendor; any other linked product
// becomes "no RAM match").

import { useState, type ReactNode } from "react";
import { hasResourcePicker, pickVariant } from "../../lib/api";
import { useApi } from "../../lib/useApi";
import { AVAILABILITY, linkWarnings } from "../products/labels";
import type { LinkedDetail, RamProductDetail } from "../products/types";
import type { ProductForm } from "./useProductForm";

/** Shopify search syntax for the RAM vendors in Settings, e.g. vendor:'RAM Mount'. */
export const vendorQuery = (vendors: string[]) => vendors.map((v) => `vendor:'${v.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`).join(" OR ");

/**
 * The product card at the top of the page (approved: "one product card at the
 * top"). Top row: the RAM product's bold title, SKU chip and badges on the left; Open in Shopify, Select product and
 * the bin at the right end (under the title on a narrow screen). Under a thin
 * line: the GPS City product(s), each laid out like a line item in Shopify's
 * lists (its own picture from Shopify, or Shopify's placeholder, with its
 * details beside it), the pending link change and the RAM-vendor note.
 */
export function ProductHeaderCard({ p, form, badges }: { p: RamProductDetail; form: ProductForm; badges: ReactNode }) {
  const settings = useApi<{ ramVendors: string[] }>("/settings");
  const [error, setError] = useState<string | null>(null);
  const link = form.values.link;
  const vendors = settings.status === "ready" ? settings.data.ramVendors : ["RAM Mount"];
  const one = link.kind === "keep" && p.gpsCity.length === 1 ? p.gpsCity[0] : null;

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
    <s-section>
      <s-stack gap="base">
        <s-query-container>
          <s-grid gridTemplateColumns="@container (inline-size > 640px) 1fr auto, 1fr" gap="base" alignItems="center">
            {/* The RAM product: title, SKU chip and badges. When GPS City sells it, no picture here: the GPS City
                product's own picture is shown with it below. When GPS City has no product for it (approved), RAM's
                own picture on the left (Shopify's placeholder until a RAM update has saved it). */}
            <s-grid gridTemplateColumns={p.gpsCity.length ? "1fr" : "auto 1fr"} gap="base" alignItems="center">
              {p.gpsCity.length === 0 && (
                <s-thumbnail src={p.ramImageUrl ?? undefined} alt={p.title} size="base" data-ram-thumbnail={p.ramImageUrl ? "image" : "placeholder"} />
              )}
              <s-stack gap="small-200" data-title-line>
                <s-text type="strong">{p.title}</s-text>
                <s-stack direction="inline" gap="small-200" alignItems="center">
                  <s-badge tone="neutral" data-sku-chip>
                    {p.sku}
                  </s-badge>
                  {badges}
                </s-stack>
              </s-stack>
            </s-grid>
            {/* The product's actions at the right end of the top row. */}
            <s-stack direction="inline" gap="small-200" alignItems="center" data-product-actions>
              {one?.numericId && (
                // Shopify App Home v2.0 Navigation docs: shopify://admin/products/<id>, target _top.
                <s-button href={`shopify://admin/products/${one.numericId}`} target="_top" data-action="open-in-shopify">
                  Open in Shopify
                </s-button>
              )}
              <s-button onClick={select} disabled={!hasResourcePicker() || undefined} data-action="select-product">
                Select product
              </s-button>
              {link.kind === "keep" && p.gpsCity.length > 0 && (
                <s-button icon="delete" tone="critical" accessibilityLabel="Remove the link to the GPS City product" onClick={() => form.set("link", { kind: "remove" })} data-action="remove-link" />
              )}
              {link.kind !== "keep" && (
                <s-button variant="tertiary" onClick={() => form.set("link", { kind: "keep" })} data-action="keep-link">
                  Keep the current link
                </s-button>
              )}
            </s-stack>
          </s-grid>
        </s-query-container>
        <s-divider />
        <s-stack gap="small-200" data-gps-city>
          <s-heading>GPS City product</s-heading>
          {link.kind === "keep" &&
            (p.gpsCity.length ? (
              p.gpsCity.map((g) => <Linked key={g.variantId} g={g} openHere={p.gpsCity.length > 1} />)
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
          <s-text color="subdued">Only products from a RAM vendor ({vendors.join(", ")}) are shown. A new product must be read from Shopify first.</s-text>
        </s-stack>
      </s-stack>
    </s-section>
  );
}

/**
 * One linked GPS City product: its picture on the left, its details beside it
 * (when it's the only one, its buttons are in the top row). How it was linked
 * isn't repeated here (approved): it's in History and the list's tooltip.
 */
function Linked({ g, openHere }: { g: LinkedDetail; openHere: boolean }) {
  const warnings = linkWarnings([g]);
  const avail = g.availability ? AVAILABILITY[g.availability.trim().toLowerCase() as keyof typeof AVAILABILITY] : null;
  const hasBadges = !!avail || !!g.status || g.availableForSale === false;
  return (
    <s-grid gridTemplateColumns="auto 1fr" gap="base" alignItems="start" data-linked={g.variantId}>
      <s-thumbnail src={g.imageUrl ?? undefined} alt={g.title ?? g.handle ?? "GPS City product"} size="base" data-thumbnail={g.imageUrl ? "image" : "placeholder"} />
      <s-stack gap="small-200">
        <s-text type="strong">{g.title ?? g.handle}</s-text>
        <s-stack direction="inline" gap="small-200" alignItems="center">
          <s-text color="subdued">{[g.gpsSku ? `SKU ${g.gpsSku}` : null, g.mpn ? `MPN ${g.mpn}` : null, g.barcode ? `Barcode ${g.barcode}` : null].filter(Boolean).join(" · ") || "No SKU, MPN or barcode"}</s-text>
          {hasBadges && (
            <s-stack direction="inline" gap="small-300">
              {avail && <s-badge tone={avail.tone}>{avail.label}</s-badge>}
              {g.status && <s-badge tone={g.status.toUpperCase() === "ACTIVE" ? "success" : "neutral"}>{g.status.charAt(0).toUpperCase() + g.status.slice(1).toLowerCase()}</s-badge>}
              {g.availableForSale === false && <s-badge tone="warning">Out of stock</s-badge>}
            </s-stack>
          )}
        </s-stack>
        {warnings.length > 0 && (
          <s-stack direction="inline" gap="small-300">
            {warnings.map((w) => (
              <s-badge key={w} tone="warning">
                {w}
              </s-badge>
            ))}
          </s-stack>
        )}
        {!g.numericId ? (
          <s-text color="subdued">Can't open in Shopify: this test product came from the spreadsheet file and has no Shopify number.</s-text>
        ) : (
          openHere && (
            // Several linked products: each opens on its own (one button at the top can't open them all).
            <s-stack direction="inline">
              <s-button href={`shopify://admin/products/${g.numericId}`} target="_top" data-action="open-in-shopify">
                Open in Shopify
              </s-button>
            </s-stack>
          )
        )}
      </s-stack>
    </s-grid>
  );
}
