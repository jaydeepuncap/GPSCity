// One RAM product on its own page (R.3, approved design). All edits are one
// form, saved with ONE reason by Update (R.1: POST /api/products/ram/:sku/update).
//
// Shopify App Home v2.0:
//  - s-page slots: breadcrumb-actions ("‹ Products"), primary-action (Update),
//    secondary-actions (Hide from Builder / Show in Builder), accessory (the
//    type badge beside the heading), supplemental-start (page messages) and
//    aside (the side column: GPS City product, Builder, History; shown when the
//    page's inlineSize is "base", the default).
//  - No Update or Discard button at the bottom of the page (Page best practices:
//    "Don't include any actions at the bottom of the page"); Update is at the top,
//    Save and Discard are in the save bar (or the "Unsaved changes" message).
//  - Save Bar API: <ui-save-bar> + shopify.saveBar.show/hide while there are
//    unsaved changes. Shopify guards link clicks and Back while it is visible.
//    Outside the admin (no save bar), an "Unsaved changes" banner is shown instead.

import { useCallback, useEffect, useRef, useState } from "react";
import { useParams } from "react-router";
import { TextField } from "../components/TextField";
import { ErrorState, Loading, OutsideAdmin } from "../components/states";
import { apiSend, showSaveBar, toast } from "../lib/api";
import { useApi } from "../lib/useApi";
import { roleText } from "./parts/types";
import { BasicCard, BuilderCard, ConnectsCard, DevicesCard, MountingCard, PartsCard } from "./product/cards";
import { GpsProductCard } from "./product/GpsProductCard";
import { VehiclesCard } from "./product/VehiclesCard";
import { hiddenEverywhere, useProductForm } from "./product/useProductForm";
import { HistoryList } from "./products/HistoryList";
import { linkWarnings } from "./products/labels";
import type { RamProductDetail } from "./products/types";

const SAVE_BAR_ID = "product-save-bar";
/** The list's address (search, filters, page), kept by the Products list for "‹ Products". */
export const LIST_ADDRESS_KEY = "products:list-address";

export const listAddress = () => {
  try {
    const a = sessionStorage.getItem(LIST_ADDRESS_KEY);
    return a && a.startsWith("/products") ? a : "/products";
  } catch {
    return "/products";
  }
};

export function ProductPage() {
  const sku = useParams().sku ?? "";
  const detail = useApi<{ product: RamProductDetail }>(`/products/ram/${encodeURIComponent(sku)}`);
  if (detail.status === "outside") {
    return (
      <s-page heading={sku}>
        <OutsideAdmin />
      </s-page>
    );
  }
  if (detail.status === "loading") {
    return (
      <s-page heading={sku}>
        <s-link slot="breadcrumb-actions" href={listAddress()}>
          Products
        </s-link>
        <Loading what={`Loading ${sku}…`} />
      </s-page>
    );
  }
  if (detail.status === "error") {
    return (
      <s-page heading={sku}>
        <s-link slot="breadcrumb-actions" href={listAddress()}>
          Products
        </s-link>
        <ErrorState message={detail.message} onRetry={detail.reload} />
      </s-page>
    );
  }
  const p = detail.data.product;
  // A new form after every save (the newest history line changes), so it starts from the saved values.
  return <ProductEditor key={`${p.sku}|${p.history.lines[0]?.id ?? ""}|${p.pinsHides.length}`} p={p} onSaved={detail.reload} />;
}

function ProductEditor({ p, onSaved }: { p: RamProductDetail; onSaved: () => void }) {
  const form = useProductForm(p);
  const [reason, setReason] = useState("");
  const [reasonError, setReasonError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [hasBar, setHasBar] = useState(true);
  const reasonRef = useRef<HTMLElement>(null);
  const onReason = useCallback((v: string) => {
    setReason(v);
    setReasonError(null);
  }, []);

  // Shopify's save bar while there are unsaved changes.
  useEffect(() => {
    setHasBar(showSaveBar(SAVE_BAR_ID, form.dirty));
  }, [form.dirty]);
  useEffect(() => () => void showSaveBar(SAVE_BAR_ID, false), []);

  const discard = () => {
    form.discard();
    setReasonError(null);
    setError(null);
  };
  const save = () => {
    if (!form.dirty || busy) return;
    if (!reason.trim()) {
      setReasonError("Please write why you made these changes. It is saved in the history.");
      reasonRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    setBusy(true);
    setError(null);
    apiSend<{ changes: string[] }>("POST", `/products/ram/${encodeURIComponent(p.sku)}/update`, form.request(reason.trim()))
      .then((r) => {
        showSaveBar(SAVE_BAR_ID, false);
        const n = r.changes.length;
        toast(`${p.sku} saved: ${n} change${n === 1 ? "" : "s"} added to the history.`);
        onSaved();
      })
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(false));
  };

  const hidden = hiddenEverywhere(p);
  const problem = linkWarnings(p.gpsCity).length > 0;
  const corrected = p.fields.some((f) => f.source === "correction");
  /** The first linked GPS City product's image (read from Shopify); none → Shopify's placeholder. */
  const headerImage = p.gpsCity.find((g) => g.imageUrl)?.imageUrl ?? null;

  return (
    <s-page heading={p.sku}>
      <s-link slot="breadcrumb-actions" href={listAddress()} data-back>
        Products
      </s-link>
      <s-button slot="primary-action" variant="primary" onClick={save} disabled={!form.dirty || undefined} loading={busy || undefined} data-action="update">
        Update
      </s-button>
      <s-button slot="secondary-actions" onClick={() => form.set("show", !form.values.show)} data-action="toggle-builder">
        {form.values.show ? "Hide from Builder" : "Show in Builder"}
      </s-button>
      <s-badge slot="accessory" tone="info" data-type-badge>
        {p.isKit ? "Complete kit" : roleText(p.roles)}
      </s-badge>

      <ui-save-bar id={SAVE_BAR_ID}>
        {/* "variant" is App Bridge's attribute on the save bar's button (Save Bar API docs). */}
        <button {...{ variant: "primary" }} onClick={save} disabled={busy}>
          Save
        </button>
        <button onClick={discard}>Discard</button>
      </ui-save-bar>

      {!hasBar && form.dirty && (
        <s-banner slot="supplemental-start" tone="warning" heading="Unsaved changes" data-unsaved>
          <s-paragraph>{form.changes.join(", ")}. Write a reason below and press Update, or Discard.</s-paragraph>
          <s-button slot="secondary-actions" onClick={discard} data-action="discard">
            Discard
          </s-button>
        </s-banner>
      )}
      {error && (
        <s-banner slot="supplemental-start" tone="critical" heading="Not saved" data-save-error>
          <s-paragraph>{error}</s-paragraph>
        </s-banner>
      )}

      <s-stack gap="base">
        {/* The product as one row, like a line item in Shopify's lists: picture (the linked GPS City
            product's image from Shopify, or Shopify's placeholder), title, then the SKU chip and badges. */}
        <s-section>
          <s-grid gridTemplateColumns="auto 1fr" gap="base" alignItems="center" data-title-line>
            <s-thumbnail src={headerImage ?? undefined} alt={p.title ?? p.sku} size="base" data-thumbnail={headerImage ? "image" : "placeholder"} />
            <s-stack gap="small-200">
              <s-text type="strong">{p.title}</s-text>
              <s-stack direction="inline" gap="small-200" alignItems="center">
                <s-badge tone="neutral" data-sku-chip>{p.sku}</s-badge>
                {corrected && <s-badge tone="info">Corrected</s-badge>}
                {hidden && <s-badge tone="neutral">Hidden from Builder</s-badge>}
                {problem && <s-badge tone="critical">Link problem</s-badge>}
              </s-stack>
            </s-stack>
          </s-grid>
        </s-section>
        <BasicCard p={p} />
        <ConnectsCard p={p} form={form} />
        <MountingCard p={p} form={form} />
        <DevicesCard p={p} form={form} />
        <VehiclesCard p={p} />
        <PartsCard p={p} />
        <s-section heading="Reason for this update">
          <s-stack gap="base" ref={reasonRef}>
            <TextField
              label="Why are you making these changes? (required)"
              value={reason}
              onChange={onReason}
              placeholder="e.g. Checked the box photo: it's a C ball"
              error={reasonError ?? undefined}
              details="One reason covers every change you save together. It is saved in the history."
            />
          </s-stack>
        </s-section>
      </s-stack>

      <s-stack slot="aside" gap="base" data-side-column>
        <GpsProductCard p={p} form={form} />
        <BuilderCard p={p} form={form} />
        <s-section heading="History">
          <HistoryList initial={p.history} query={{ ramSku: p.sku }} />
        </s-section>
      </s-stack>
    </s-page>
  );
}
