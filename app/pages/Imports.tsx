import { useState } from "react";
import { ErrorState, Loading, OutsideAdmin } from "../components/states";
import { IMPORT_STATUS, num, when, who } from "../lib/format";
import { useApi } from "../lib/useApi";
import { ImportDetails } from "./imports/ImportDetails";
import type { ImportListItem } from "./imports/types";
import { RunImport } from "./overview/RunImport";

/** Imports (R7): history, what changed, run now, roll back. */
export function Imports() {
  const list = useApi<{ imports: ImportListItem[] }>("/imports");
  const [selected, setSelected] = useState<string | null>(null);

  return (
    <s-page inlineSize="large" heading="RAM updates">
      {list.status === "outside" && <OutsideAdmin />}
      <s-section heading="Run an import now">
        <RunImport onDone={list.reload} />
      </s-section>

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
                  <s-table-row key={i.id}>
                    <s-table-cell>{when(i.startedAt)}</s-table-cell>
                    <s-table-cell>
                      <s-badge tone={i.isLive ? "success" : st.tone}>{i.isLive ? "Live" : st.label}</s-badge>
                    </s-table-cell>
                    <s-table-cell>{i.fileName ?? "—"}</s-table-cell>
                    <s-table-cell>{num(i.productsTotal)}</s-table-cell>
                    <s-table-cell>
                      {num(i.added)} / {num(i.changed)} / {num(i.removed)}
                    </s-table-cell>
                    <s-table-cell>{who(i.startedBy)}</s-table-cell>
                    <s-table-cell>
                      <s-button variant="tertiary" onClick={() => setSelected(i.id)}>
                        Details
                      </s-button>
                    </s-table-cell>
                  </s-table-row>
                );
              })}
            </s-table-body>
          </s-table>
        )}
      </s-section>

      {selected && <ImportDetails key={selected} id={selected} onChanged={list.reload} />}
    </s-page>
  );
}
