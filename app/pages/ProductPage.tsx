// One RAM product on its own page (R.3, approved design). All edits are one
// form, saved with ONE reason by Update (R.1: POST /api/products/ram/:sku/update).
//
// Shopify App Home v2.0:
//  - s-page slots: breadcrumb-actions ("‹ Products"), primary-action (Update),
//    secondary-actions (Hide from Builder / Show in Builder), accessory (the
//    type badge beside the heading), supplemental-start (page messages) and
//    aside (the side column: Builder, History; shown when the
//    page's inlineSize is "base", the default).
//  - No Update or Discard button at the bottom of the page (Page best practices:
//    "Don't include any actions at the bottom of the page"); Update is at the top,
//    Save and Discard are in the save bar (or the "Unsaved changes" message).
//  - Save Bar API: <ui-save-bar> + shopify.saveBar.show/hide while there are
//    unsaved changes. Shopify guards link clicks and Back while it is visible.
//    Outside the admin (no save bar), an "Unsaved changes" banner is shown instead.
//  - Update (and Save in the save bar) opens a confirmation pop-up (s-modal,
//    approved) that asks for the one reason; a failed save keeps it open with
//    the message. After saving, a green notice (s-banner, dismissible) at the
//    top of the page says what was saved.

import { useCallback, useEffect, useRef, useState } from "react";
import Modal from "../components/ui/modal";
import { useParams } from "react-router";
import { TextField } from "../components/TextField";
import { ErrorState, Loading, OutsideAdmin } from "../components/states";
import { apiSend, showSaveBar } from "../lib/api";
import { hideModal, showModal } from "../lib/modal";
import { useApi } from "../lib/useApi";
import { roleText } from "./parts/types";
import { BasicCard, BuilderCard, ConnectsCard, DevicesCard, MountingCard, PartsCard } from "./product/cards";
import { ProductHeaderCard } from "./product/GpsProductCard";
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
  const [notice, setNotice] = useState<string | null>(null);
  const closeNotice = useCallback(() => setNotice(null), []);
  useEffect(() => setNotice(null), [sku]); // another product: no old notice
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
  // The "updated" notice lives here, so it stays after that new form appears.
  return (
    <ProductEditor
      key={`${p.sku}|${p.history.lines[0]?.id ?? ""}|${p.pinsHides.length}`}
      p={p}
      notice={notice}
      onCloseNotice={closeNotice}
      onSaved={(message) => {
        setNotice(message);
        detail.reload();
      }}
    />
  );
}

const REASON_MODAL_ID = "update-reason";

/** The green "updated" notice at the top of the page; staff can close it (s-banner dismissible → dismiss event). */
function SavedNotice({ sku, message, onClose }: { sku: string; message: string; onClose: () => void }) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.addEventListener("dismiss", onClose);
    return () => el.removeEventListener("dismiss", onClose);
  }, [onClose]);
  return (
    <s-banner ref={ref} slot="supplemental-start" tone="success" heading={`${sku} updated`} dismissible data-saved-notice>
      <s-paragraph>{message}</s-paragraph>
    </s-banner>
  );
}

function ProductEditor({ p, notice, onCloseNotice, onSaved }: { p: RamProductDetail; notice: string | null; onCloseNotice: () => void; onSaved: (message: string) => void }) {
  const form = useProductForm(p);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [hasBar, setHasBar] = useState(true);
  const onReason = useCallback((v: string) => setReason(v), []);

  // Shopify's save bar while there are unsaved changes.
  useEffect(() => {
    setHasBar(showSaveBar(SAVE_BAR_ID, form.dirty));
  }, [form.dirty]);
  useEffect(() => () => void showSaveBar(SAVE_BAR_ID, false), []);

  const discard = () => {
    form.discard();
    setError(null);
  };
  /** Update / Save: ask for the reason in the confirmation pop-up. */
  const save = () => {
    if (!form.dirty || busy) return;
    setError(null);
    onCloseNotice();
    showModal(REASON_MODAL_ID);
  };
  /** The pop-up's Update: save with the reason; on failure the pop-up stays open with the message. */
  const confirm = () => {
    if (!form.dirty || busy || !reason.trim()) return;
    setBusy(true);
    setError(null);
    apiSend<{ changes: string[] }>("POST", `/products/ram/${encodeURIComponent(p.sku)}/update`, form.request(reason.trim()))
      .then((r) => {
        hideModal(REASON_MODAL_ID);
        showSaveBar(SAVE_BAR_ID, false);
        const n = r.changes.length;
        onSaved(`${n} change${n === 1 ? "" : "s"} added to the history.`);
      })
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(false));
  };

  const hidden = hiddenEverywhere(p);
  const problem = linkWarnings(p.gpsCity).length > 0;
  const corrected = p.fields.some((f) => f.source === "correction");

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
          <s-paragraph>{form.changes.join(", ")}. Press Update (you'll be asked why), or Discard.</s-paragraph>
          <s-button slot="secondary-actions" onClick={discard} data-action="discard">
            Discard
          </s-button>
        </s-banner>
      )}
      {notice && <SavedNotice sku={p.sku} message={notice} onClose={onCloseNotice} />}

      {/* The confirmation pop-up: what's changing and the one reason (required). */}
      <Modal id={REASON_MODAL_ID} heading={`Save changes to ${p.sku}`} data-dialog="update-reason">
        <s-stack gap="base">
          {form.changes.length > 0 && <s-text color="subdued">Changing: {form.changes.join(", ")}</s-text>}
          <TextField
            label="Why are you making these changes? (required)"
            value={reason}
            onChange={onReason}
            placeholder="e.g. Checked the box photo: it's a C ball"
            details="One reason covers every change you save together. It is saved in the history."
          />
          {error && (
            <s-banner tone="critical" heading="Not saved" data-save-error>
              <s-paragraph>{error}</s-paragraph>
            </s-banner>
          )}
        </s-stack>
        <s-button slot="primary-action" variant="primary" onClick={confirm} disabled={!reason.trim() || busy || undefined} loading={busy || undefined} data-action="confirm-update">
          Update
        </s-button>
        <s-button slot="secondary-actions" onClick={() => hideModal(REASON_MODAL_ID)} data-action="cancel-update">
          Cancel
        </s-button>
      </Modal>

      <s-stack gap="base">
        <ProductHeaderCard
          p={p}
          form={form}
          badges={
            <>
              {corrected && <s-badge tone="info">Corrected</s-badge>}
              {hidden && <s-badge tone="neutral">Hidden from Builder</s-badge>}
              {problem && <s-badge tone="critical">Link problem</s-badge>}
            </>
          }
        />
        <BasicCard p={p} />
        <ConnectsCard p={p} form={form} />
        <MountingCard p={p} form={form} />
        <DevicesCard p={p} form={form} />
        <VehiclesCard p={p} />
        <PartsCard p={p} />
      </s-stack>

      <s-stack slot="aside" gap="base" data-side-column>
        <BuilderCard p={p} form={form} />
        {/* History in its own card at the bottom of the right column (approved: like the Uncap Quote app's Activity). */}
        <s-box padding="base" background="base" border="base" borderRadius="large" data-history-card>
          <s-stack gap="base">
            <s-heading>History</s-heading>
            <HistoryList initial={p.history} query={{ ramSku: p.sku }} />
          </s-stack>
        </s-box>
      </s-stack>
    </s-page>
  );
}
