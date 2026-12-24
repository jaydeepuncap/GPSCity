import { useCallback, useId, useState } from "react";
import Modal from "../components/ui/modal";
import { ErrorState, Loading, OutsideAdmin } from "../components/states";
import { IMPORT_STATUS, num, when, who } from "../lib/format";
import { showModal } from "../lib/modal";
import { useApi } from "../lib/useApi";
import { ImportDetails } from "./imports/ImportDetails";
import type { ImportListItem } from "./imports/types";
import { RunImport } from "./overview/RunImport";

// Imports (R7): history, what changed, run now, roll back.
// Redesign step 1 (approved): "Run RAM update" is the page's title-bar button
// and opens the same pop-up as the Products list (App Home v2.0 s-page
// primary-action + s-modal); the history has one-line rows like the Products
// list, with the full counts in a tooltip and one View button.

const RAM_ID = "run-ram-update";

/** Keeps a cell on one line (like the Products list). */
const line = { whiteSpace: "nowrap" } as const;

function Changes({ i }: { i: ImportListItem }) {
  const tip = `tip-${useId().replace(/:/g, "")}`;
  const words = `${num(i.added)} added, ${num(i.changed)} changed, ${num(i.removed)} removed`;
  return (
    <>
      <s-clickable interestFor={tip} accessibilityLabel={words} data-cell="changes">
        <span style={{ ...line, textDecoration: "underline dotted" }}>
          +{num(i.added)} / ~{num(i.changed)} / −{num(i.removed)}
        </span>
      </s-clickable>
      <s-tooltip id={tip}>{words}</s-tooltip>
    </>
  );
}

function ViewButton({ i, onView }: { i: ImportListItem; onView: () => void }) {
  const tip = `tip-${useId().replace(/:/g, "")}`;
  return (
    <>
      <s-button icon="view" accessibilityLabel={`View the import of ${when(i.startedAt)}`} interestFor={tip} onClick={onView} data-action="view" />
      <s-tooltip id={tip}>View</s-tooltip>
    </>
  );
}

export function Imports() {
  const list = useApi<{ imports: ImportListItem[] }>("/imports");
  const [selected, setSelected] = useState<string | null>(null);
  // The pop-up's form is only built while it's open, so it looks for uploaded files each time.
  const [ramOpen, setRamOpen] = useState(false);
  const openRam = () => {
    setRamOpen(true);
    showModal(RAM_ID);
  };
  const onRamHide = useCallback(() => setRamOpen(false), []);

  return (
    <s-page inlineSize="large" heading="RAM updates">
      <s-button slot="primary-action" variant="primary" icon="refresh" onClick={openRam} data-action="ram">
        Run RAM update
      </s-button>
      {list.status === "outside" && <OutsideAdmin />}

      <s-section heading="History (latest 20)">
        {list.status === "loading" && <Loading what="Loading import history…" />}
        {list.status === "error" && <ErrorState message={list.message} onRetry={list.reload} />}
        {list.status === "ready" && list.data.imports.length === 0 && <s-paragraph>No imports yet. Run one above.</s-paragraph>}
        {list.status === "ready" && list.data.imports.length > 0 && (
          <s-table>
            <s-table-header-row>
              <s-table-header listSlot="primary">Started</s-table-header>
              <s-table-header listSlot="secondary">Result</s-table-header>
              <s-table-header listSlot="labeled">File</s-table-header>
              <s-table-header listSlot="labeled" format="numeric">Products</s-table-header>
              <s-table-header listSlot="labeled">Added / changed / removed</s-table-header>
              <s-table-header listSlot="labeled">By</s-table-header>
              <s-table-header listSlot="inline" />
            </s-table-header-row>
            <s-table-body>
              {list.data.imports.map((i) => {
                const st = IMPORT_STATUS[i.status] ?? { label: i.status, tone: "neutral" as const };
                return (
                  <s-table-row key={i.id} data-import={i.id}>
                    <s-table-cell>
                      <span style={line}>{when(i.startedAt)}</span>
                    </s-table-cell>
                    <s-table-cell>
                      <s-badge tone={i.isLive ? "success" : st.tone}>{i.isLive ? "Live" : st.label}</s-badge>
                    </s-table-cell>
                    <s-table-cell>
                      <span style={line}>{i.fileName ?? "—"}</span>
                    </s-table-cell>
                    <s-table-cell>{num(i.productsTotal)}</s-table-cell>
                    <s-table-cell>
                      <Changes i={i} />
                    </s-table-cell>
                    <s-table-cell>
                      <span style={line}>{who(i.startedBy)}</span>
                    </s-table-cell>
                    <s-table-cell>
                      <ViewButton i={i} onView={() => setSelected(i.id)} />
                    </s-table-cell>
                  </s-table-row>
                );
              })}
            </s-table-body>
          </s-table>
        )}
      </s-section>

      {selected && <ImportDetails key={selected} id={selected} onChanged={list.reload} />}

      <Modal id={RAM_ID} heading="Run RAM update" onHide={onRamHide} data-dialog="Run RAM update">
        {ramOpen && <RunImport onDone={list.reload} />}
      </Modal>
    </s-page>
  );
}
