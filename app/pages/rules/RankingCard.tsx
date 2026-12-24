// Rules and ranking, "Ranking order" card (approved, step 1): one row per step
// with its number, name and an info button whose tooltip says what it does;
// small up / down / remove icon buttons; "+ Add step" opens a pop-up to put a
// removed step back at the bottom. Nothing is saved here: the page's save bar
// saves rules and ranking together, as before.
//
// Tooltips (s-tooltip, App Home web components v2.0) open with a mouse only.
//
// Drag and drop (approved): Polaris web components have no reorder list, so each
// movable step has a "⋮⋮" handle using the browser's own drag and drop. It needs a
// mouse; the up / down buttons stay for keyboards, phones and the mobile app.
// "RAM SKU, A to Z" has no handle and isn't a drop target (always last).

import { useId, useState } from "react";
import { Select } from "../../components/Select";
import Modal from "../../components/ui/modal";
import { hideModal, showModal } from "../../lib/modal";

const ADD_STEP_ID = "add-ranking-step";

export function RankingCard({
  ranking,
  steps,
  help,
  note,
  onChange,
}: {
  ranking: string[];
  steps: Array<{ id: string; label: string }>;
  help: Record<string, string>;
  note: string;
  onChange: (next: string[]) => void;
}) {
  const label = (id: string) => steps.find((s) => s.id === id)?.label ?? id;
  const missing = steps.filter((s) => !ranking.includes(s.id));
  const [choice, setChoice] = useState("");
  const [drag, setDrag] = useState<{ from: number; over: number | null } | null>(null);
  const drop = (to: number) => {
    if (!drag || drag.from === to) return setDrag(null);
    const next = [...ranking];
    const [moved] = next.splice(drag.from, 1);
    next.splice(to, 0, moved);
    setDrag(null);
    onChange(next);
  };
  const move = (i: number, by: -1 | 1) => {
    const next = [...ranking];
    [next[i], next[i + by]] = [next[i + by], next[i]];
    onChange(next);
  };
  const add = () => {
    if (!choice) return;
    onChange([...ranking, choice]);
    setChoice("");
    hideModal(ADD_STEP_ID);
  };

  return (
    <s-section>
      <s-stack gap="base">
        {/* Heading line: the card's title, and "+ Add step" at the right when a step was removed. */}
        <s-grid gridTemplateColumns="1fr auto" gap="base" alignItems="center">
          <s-heading>Ranking order</s-heading>
          {missing.length > 0 ? (
            <s-button
              icon="plus"
              onClick={() => {
                setChoice("");
                showModal(ADD_STEP_ID);
              }}
              data-action="open-add-step"
            >
              Add step
            </s-button>
          ) : (
            <span />
          )}
        </s-grid>
        <s-paragraph color="subdued">
          The Builder sorts every option that fits by step 1; when two options tie, step 2 decides, and so on. Shoppers see the top 3. {note}
        </s-paragraph>
        <s-table data-ranking>
          <s-table-header-row>
            <s-table-header listSlot="kicker">#</s-table-header>
            <s-table-header listSlot="primary">Step</s-table-header>
            <s-table-header listSlot="labeled">Change the order</s-table-header>
          </s-table-header-row>
          <s-table-body>
            {ranking.map((id, i) => (
              <s-table-row
                key={id}
                data-step={id}
                onDragOver={(e) => {
                  if (!drag) return;
                  e.preventDefault();
                  e.dataTransfer.dropEffect = "move";
                  if (drag.over !== i) setDrag({ ...drag, over: i });
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  drop(i);
                }}
              >
                <s-table-cell>
                  <span style={{ whiteSpace: "nowrap" }}>
                    <span
                      draggable
                      role="img"
                      aria-label="Drag to change the order"
                      data-drag-handle={id}
                      style={{ cursor: "grab", color: "#8a8a8a", userSelect: "none", paddingRight: 8, letterSpacing: -3 }}
                      onDragStart={(e) => {
                        e.dataTransfer.effectAllowed = "move";
                        e.dataTransfer.setData("text/plain", id);
                        setDrag({ from: i, over: null });
                      }}
                      onDragEnd={() => setDrag(null)}
                    >
                      ⋮⋮
                    </span>
                    {i + 1}
                  </span>
                </s-table-cell>
                <s-table-cell>
                  {/* While dragging: the dragged step is faded, and a blue line marks where it would land. */}
                  <div
                    data-drop-target={drag && drag.over === i && drag.from !== i ? (drag.from < i ? "below" : "above") : undefined}
                    style={{
                      opacity: drag?.from === i ? 0.4 : 1,
                      boxShadow: drag && drag.over === i && drag.from !== i ? `inset 0 ${drag.from < i ? -2 : 2}px 0 #005bd3` : undefined,
                    }}
                  >
                    <StepName name={label(id)} help={help[id] ?? ""} />
                  </div>
                </s-table-cell>
                <s-table-cell>
                  <s-stack direction="inline" gap="small-200">
                    <s-button variant="tertiary" icon="arrow-up" accessibilityLabel={`Move up: ${label(id)}`} disabled={i === 0 || undefined} onClick={() => move(i, -1)} data-action="move-up" />
                    <s-button
                      variant="tertiary"
                      icon="arrow-down"
                      accessibilityLabel={`Move down: ${label(id)}`}
                      disabled={i === ranking.length - 1 || undefined}
                      onClick={() => move(i, 1)}
                      data-action="move-down"
                    />
                    <s-button
                      variant="tertiary"
                      tone="critical"
                      icon="delete"
                      accessibilityLabel={`Remove: ${label(id)}`}
                      disabled={ranking.length === 1 || undefined}
                      onClick={() => onChange(ranking.filter((x) => x !== id))}
                      data-action="remove-step"
                    />
                  </s-stack>
                </s-table-cell>
              </s-table-row>
            ))}
            <s-table-row data-step="sku">
              <s-table-cell>{ranking.length + 1}</s-table-cell>
              <s-table-cell>
                <StepName name="RAM SKU, A to Z" help="If everything else is equal, the RAM SKU decides, so the same answers always give the same order." />
              </s-table-cell>
              <s-table-cell>
                <s-text color="subdued">Always last</s-text>
              </s-table-cell>
            </s-table-row>
          </s-table-body>
        </s-table>
      </s-stack>
      <Modal id={ADD_STEP_ID} heading="Add step" data-dialog="Add step">
        <s-stack gap="base">
          <Select
            label="Add a removed step back (it goes in at the bottom)"
            value={choice}
            onChange={setChoice}
            options={[{ value: "", label: "Choose a step…" }, ...missing.map((m) => ({ value: m.id, label: m.label }))]}
          />
        </s-stack>
        <s-button slot="primary-action" variant="primary" onClick={add} disabled={!choice || undefined} data-action="add-step">
          Add step
        </s-button>
        <s-button slot="secondary-actions" onClick={() => hideModal(ADD_STEP_ID)}>
          Cancel
        </s-button>
      </Modal>
    </s-section>
  );
}

/** The step's name, and an info button whose tooltip says what the step does. */
function StepName({ name, help }: { name: string; help: string }) {
  const tip = `tip-${useId().replace(/:/g, "")}`;
  return (
    <s-stack direction="inline" gap="small-200" alignItems="center">
      <s-text type="strong">{name}</s-text>
      {help && (
        <>
          <s-button variant="tertiary" icon="info" accessibilityLabel={`What it does: ${name}`} interestFor={tip} data-action="step-help" />
          <s-tooltip id={tip} data-tip="step">
            {help}
          </s-tooltip>
        </>
      )}
    </s-stack>
  );
}
