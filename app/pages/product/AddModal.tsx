// The product page's "Add" pop-ups (approved): a "+ Add" button beside a
// field's heading opens a pop-up window (Polaris s-modal, through the shared
// Modal) with the boxes to add one value. Add puts the value on the form and
// closes the window; as before, nothing is saved until Update.
//
// The window's Add and Cancel are its own footer buttons (s-modal slots
// primary-action / secondary-actions). The form is created each time the
// window opens, so it starts empty.

import { useCallback, useState, type ReactNode } from "react";
import { TextField } from "../../components/TextField";
import Modal from "../../components/ui/modal";
import { hideModal, showModal } from "../../lib/modal";

/** "+ Add" and its pop-up. `form` gets `close` to call after adding. */
export function AddButtonModal({ name, title, form, slot }: { name: string; title: string; form: (close: () => void) => ReactNode; slot?: string }) {
  const id = `add-${name}`;
  const [open, setOpen] = useState(false);
  const onHide = useCallback(() => setOpen(false), []);
  const close = useCallback(() => hideModal(id), [id]);
  const button = (
    <s-button
      slot={slot}
      icon="plus"
      accessibilityLabel={title}
      onClick={() => {
        setOpen(true);
        showModal(id);
      }}
      data-action={`open-add-${name}`}
    >
      Add
    </s-button>
  );
  const modal = (
    <Modal id={id} heading={title} onHide={onHide} data-dialog={title}>
      {open && form(close)}
    </Modal>
  );
  // In a card header (slot) the button must be the section's own child. Elsewhere
  // (a field's heading line), button and window share one wrapper, so the window
  // never takes a grid cell of its own.
  if (slot)
    return (
      <>
        {button}
        {modal}
      </>
    );
  return (
    <div>
      {button}
      {modal}
    </div>
  );
}

/** The pop-up's footer: Add (blue) and Cancel. */
function Footer({ onAdd, addDisabled, close, name }: { onAdd: () => void; addDisabled?: boolean; close: () => void; name: string }) {
  return (
    <>
      <s-button slot="primary-action" variant="primary" onClick={onAdd} disabled={addDisabled || undefined} data-action={`add-${name}`}>
        Add
      </s-button>
      <s-button slot="secondary-actions" onClick={close}>
        Cancel
      </s-button>
    </>
  );
}

/** One text box (e.g. a part type). Add is off until something is typed. */
export function AddTextForm({ label, placeholder, help, onAdd, close, name }: { label: string; placeholder: string; help?: string; onAdd: (value: string) => void; close: () => void; name: string }) {
  const [text, setText] = useState("");
  const onText = useCallback((v: string) => setText(v), []);
  const add = () => {
    if (!text.trim()) return;
    onAdd(text.trim());
    close();
  };
  return (
    <>
      <s-stack gap="small-200" data-add={name}>
        <TextField label={label} value={text} onChange={onText} placeholder={placeholder} />
        {help && <s-text color="subdued">{help}</s-text>}
      </s-stack>
      <Footer onAdd={add} addDisabled={!text.trim()} close={close} name={name} />
    </>
  );
}

/** Two text boxes (e.g. area and spot). */
export function AddPairForm({
  labels,
  placeholders,
  required,
  onAdd,
  close,
  name,
}: {
  labels: [string, string];
  placeholders: [string, string];
  required: [boolean, boolean];
  onAdd: (a: string, b: string) => void;
  close: () => void;
  name: string;
}) {
  const [a, setA] = useState("");
  const [b, setB] = useState("");
  const [error, setError] = useState<string | null>(null);
  const onA = useCallback((v: string) => setA(v), []);
  const onB = useCallback((v: string) => setB(v), []);
  const add = () => {
    if (required[0] && !a.trim()) return setError(`Type the ${labels[0].toLowerCase()}.`);
    if (required[1] && !b.trim()) return setError(`Type the ${labels[1].toLowerCase()}.`);
    onAdd(a.trim(), b.trim());
    close();
  };
  return (
    <>
      <s-stack gap="base" data-add={name}>
        <TextField label={labels[0]} value={a} onChange={onA} placeholder={placeholders[0]} />
        <TextField label={labels[1]} value={b} onChange={onB} placeholder={placeholders[1]} />
        {error && <s-text tone="critical">{error}</s-text>}
      </s-stack>
      <Footer onAdd={add} close={close} name={name} />
    </>
  );
}
