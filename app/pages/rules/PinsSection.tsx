// Rules and ranking, "Pins and hides" card (approved, step 2): a table like the
// Products list (the SKU opens its product page, its title in a tooltip; a
// badge for Pinned #N / Hidden; where; why, with who and when in a tooltip; a
// red bin), "+ Add" opening a pop-up with the add form, and a "Remove this
// pin?" pop-up before removing. Each pin or hide is still saved straight away,
// with the same requests as before (POST /api/rules/pins, DELETE /api/rules/pins/:id).
//
// Tooltips (s-tooltip, App Home web components v2.0) open with a mouse only and
// only hold extra facts (shopify.dev, "Migrate Tooltip from Polaris React"); the
// trigger is an s-clickable, as in the Products list.

import { useCallback, useId, useState } from "react";
import { Select } from "../../components/Select";
import { TextField } from "../../components/TextField";
import Modal from "../../components/ui/modal";
import { apiSend } from "../../lib/api";
import { when, who } from "../../lib/format";
import { hideModal, showModal } from "../../lib/modal";
import { productHref } from "../product/cards";
import type { RulesResponse } from "./types";

type Pin = RulesResponse["pins"][number];

const ADD_ID = "add-pin-hide";
const REMOVE_ID = "remove-pin-hide";

const where = (p: Pin) => (p.device ? `${p.device.make} ${p.device.model}` : "Everywhere");
const dotted = { textDecoration: "underline dotted", textUnderlineOffset: "3px" } as const;

/** Pins and hides: list, remove (after a confirmation), add (everywhere or one device, always with a reason). */
export function PinsSection({ pins, onChanged }: { pins: RulesResponse["pins"]; onChanged: (message: string) => void }) {
  // The add form is created each time its pop-up opens, so it starts empty.
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<Pin | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const [removeBusy, setRemoveBusy] = useState(false);
  const onAddHide = useCallback(() => setAdding(false), []);

  const openAdd = () => {
    setAdding(true);
    showModal(ADD_ID);
  };
  const openRemove = (p: Pin) => {
    setRemoving(p);
    setRemoveError(null);
    showModal(REMOVE_ID);
  };
  const remove = () => {
    if (!removing || removeBusy) return;
    const p = removing;
    setRemoveBusy(true);
    setRemoveError(null);
    apiSend("DELETE", `/rules/pins/${p.id}`)
      .then(() => {
        hideModal(REMOVE_ID);
        onChanged(`The pin or hide on ${p.kitSku} was removed.`);
      })
      .catch((e: Error) => setRemoveError(e.message))
      .finally(() => setRemoveBusy(false));
  };

  return (
    <s-section>
      <s-stack gap="base">
        {/* Heading line: the card's title, and "+ Add" at the right. */}
        <s-grid gridTemplateColumns="1fr auto" gap="base" alignItems="center">
          <s-heading>Pins and hides</s-heading>
          <s-button icon="plus" accessibilityLabel="Add a pin or hide" onClick={openAdd} data-action="open-add-pin">
            Add
          </s-button>
        </s-grid>
        {pins.length === 0 ? (
          <s-paragraph color="subdued" data-empty>
            No kits or parts are pinned or hidden.
          </s-paragraph>
        ) : (
          <s-table data-pins>
            <s-table-header-row>
              <s-table-header listSlot="primary">Kit or part</s-table-header>
              <s-table-header listSlot="secondary">What</s-table-header>
              <s-table-header listSlot="labeled">Where</s-table-header>
              <s-table-header listSlot="labeled">Why</s-table-header>
              <s-table-header listSlot="inline" />
            </s-table-header-row>
            <s-table-body>
              {pins.map((p) => (
                <PinRow key={p.id} p={p} onRemove={() => openRemove(p)} />
              ))}
            </s-table-body>
          </s-table>
        )}
      </s-stack>

      <Modal id={ADD_ID} heading="Add a pin or hide" onHide={onAddHide} data-dialog="Add a pin or hide">
        {adding && <AddForm onChanged={onChanged} close={() => hideModal(ADD_ID)} />}
      </Modal>

      <Modal id={REMOVE_ID} heading={removing?.action === "hide" ? "Remove this hide?" : "Remove this pin?"} data-dialog="Remove pin or hide">
        {removing && (
          <s-stack gap="base">
            <s-paragraph>
              {removing.action === "pin" ? `${removing.kitSku} will no longer be pinned to position ${removing.position ?? 1}` : `${removing.kitSku} will show again`}{" "}
              ({removing.device ? `for the ${where(removing)}` : "everywhere"}). This is saved straight away.
            </s-paragraph>
            {removeError && (
              <s-banner tone="critical">
                <s-paragraph>{removeError}</s-paragraph>
              </s-banner>
            )}
          </s-stack>
        )}
        <s-button slot="primary-action" variant="primary" tone="critical" onClick={remove} loading={removeBusy || undefined} data-action="confirm-remove-pin">
          Remove
        </s-button>
        <s-button slot="secondary-actions" onClick={() => hideModal(REMOVE_ID)}>
          Cancel
        </s-button>
      </Modal>
    </s-section>
  );
}

/** One pin or hide. */
function PinRow({ p, onRemove }: { p: Pin; onRemove: () => void }) {
  const skuTip = `tip-${useId().replace(/:/g, "")}`;
  const whyTip = `tip-${useId().replace(/:/g, "")}`;
  const titleLine = p.kitTitle ? `${p.kitTitle}${p.isPart ? " (part)" : ""}` : "No longer in RAM's data";
  const what = p.action === "pin" ? `Pinned #${p.position ?? 1}` : "Hidden";
  return (
    <s-table-row data-pin={p.id}>
      <s-table-cell>
        <div style={{ whiteSpace: "nowrap" }}>
          {/* Opens the product's page while RAM still has it; its title (and "(part)") in the tooltip. */}
          <s-clickable href={p.kitTitle ? productHref(p.kitSku) : undefined} interestFor={skuTip} data-sku={p.kitSku}>
            <span style={dotted}>{p.kitSku}</span>
          </s-clickable>
          <s-tooltip id={skuTip} data-tip="kit">
            <s-paragraph>{titleLine}</s-paragraph>
            {p.action === "hide" && p.isPart && <s-paragraph>Hidden, with every kit that uses it</s-paragraph>}
          </s-tooltip>
        </div>
      </s-table-cell>
      <s-table-cell>
        <s-badge tone={p.action === "pin" ? "info" : "warning"} data-what>
          {what}
        </s-badge>
      </s-table-cell>
      <s-table-cell>{where(p)}</s-table-cell>
      <s-table-cell>
        <s-clickable interestFor={whyTip} data-why>
          <span style={dotted}>{p.reason ?? "—"}</span>
        </s-clickable>
        <s-tooltip id={whyTip} data-tip="by">
          {who(p.by)}, {when(p.at)}
        </s-tooltip>
      </s-table-cell>
      <s-table-cell>
        <s-button
          variant="tertiary"
          tone="critical"
          icon="delete"
          accessibilityLabel={`Remove ${p.action === "pin" ? "pin" : "hide"} on ${p.kitSku}`}
          onClick={onRemove}
          data-action="remove-pin"
        />
      </s-table-cell>
    </s-table-row>
  );
}

/** The add form, inside its pop-up. Same fields, checks and request as before. */
function AddForm({ onChanged, close }: { onChanged: (message: string) => void; close: () => void }) {
  const [kit, setKit] = useState("");
  const [action, setAction] = useState<"pin" | "hide">("pin");
  const [position, setPosition] = useState("1");
  const [make, setMake] = useState("");
  const [model, setModel] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const onKit = useCallback((v: string) => setKit(v.trim()), []);
  const onMake = useCallback((v: string) => setMake(v), []);
  const onModel = useCallback((v: string) => setModel(v), []);
  const onReason = useCallback((v: string) => setReason(v), []);

  const add = () => {
    if (busy) return;
    if (!kit) return setError("Type the RAM kit SKU, e.g. RAM-B-166-UN10U.");
    if ((make.trim() && !model.trim()) || (!make.trim() && model.trim())) return setError("For one device, give both the brand and the model. Leave both empty for everywhere.");
    if (!reason.trim()) return setError("Please give a short reason, so others know why.");
    setBusy(true);
    setError(null);
    const body = {
      kitSku: kit,
      action,
      position: action === "pin" ? Number(position) : undefined,
      device: make.trim() ? { make: make.trim(), model: model.trim() } : null,
      reason: reason.trim(),
    };
    apiSend("POST", "/rules/pins", body)
      .then(() => {
        close();
        onChanged(`${kit} is now ${action === "pin" ? `pinned to position ${position}` : "hidden"} ${body.device ? `for the ${body.device.make} ${body.device.model}` : "everywhere"}.`);
      })
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(false));
  };

  return (
    <>
      <s-stack gap="base">
        <s-text color="subdued">To hide a part (which also hides every kit that uses it), open the part on the Products screen: it shows what else will be hidden before you confirm.</s-text>
        <TextField label="RAM kit SKU" value={kit} onChange={onKit} placeholder="e.g. RAM-B-166-UN10U" />
        <s-grid gridTemplateColumns="1fr 1fr" gap="base">
          <Select
            label="Pin or hide"
            value={action}
            onChange={(v) => setAction(v === "hide" ? "hide" : "pin")}
            options={[
              { value: "pin", label: "Pin (show first)" },
              { value: "hide", label: "Hide" },
            ]}
          />
          <Select
            label="Position"
            value={position}
            disabled={action === "hide"}
            onChange={setPosition}
            options={[
              { value: "1", label: "1 (Best Option)" },
              { value: "2", label: "2" },
              { value: "3", label: "3" },
            ]}
          />
        </s-grid>
        <s-grid gridTemplateColumns="1fr 1fr" gap="base">
          <TextField label="Only for this device brand (optional)" value={make} onChange={onMake} placeholder="Leave empty for everywhere" />
          <TextField label="…and model" value={model} onChange={onModel} placeholder="e.g. iPhone 11" />
        </s-grid>
        <TextField label="Reason" value={reason} onChange={onReason} placeholder="e.g. Best seller for this phone" />
        {error && (
          <s-banner tone="critical">
            <s-paragraph>{error}</s-paragraph>
          </s-banner>
        )}
      </s-stack>
      <s-button slot="primary-action" variant="primary" onClick={add} loading={busy || undefined} data-action="add-pin">
        Add {action === "pin" ? "pin" : "hide"}
      </s-button>
      <s-button slot="secondary-actions" onClick={close}>
        Cancel
      </s-button>
    </>
  );
}
