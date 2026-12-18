import { useCallback, useEffect, useState } from "react";
import { ErrorState, Loading, OutsideAdmin } from "../components/states";
import { TextField } from "../components/TextField";
import { num } from "../lib/format";
import { useApi } from "../lib/useApi";
import { PartDetail } from "./parts/PartDetail";
import type { PartListItem } from "./parts/types";

interface ListResponse {
  liveImportId: string | null;
  total: number;
  page: number;
  pageSize: number;
  parts: PartListItem[];
}

/** Part data (R9): search a part or kit, see RAM's value beside GPS City's correction, correct and undo. */
export function Parts() {
  const [search, setSearch] = useState("");
  const [debounced, setDebounced] = useState("");
  const [view, setView] = useState<"all" | "corrected">("all");
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<string | null>(null);
  const onSearch = useCallback((v: string) => setSearch(v), []);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(search.trim()), 400);
    return () => clearTimeout(t);
  }, [search]);
  useEffect(() => setPage(1), [view, debounced]);

  const list = useApi<ListResponse>(`/parts?view=${view}&page=${page}${debounced ? `&search=${encodeURIComponent(debounced)}` : ""}`);
  const pages = list.status === "ready" ? Math.max(1, Math.ceil(list.data.total / list.data.pageSize)) : 1;

  return (
    <s-page heading="Part data">
      {list.status === "outside" && <OutsideAdmin />}
      <s-section heading="Find a part or kit">
        <s-stack gap="base">
          <s-paragraph>Fix wrong RAM data here. A correction is used by the Builder straight away, survives every RAM import, and can be undone.</s-paragraph>
          <s-stack direction="inline" gap="small">
            <s-button variant={view === "all" ? "primary" : "secondary"} onClick={() => setView("all")}>
              All
            </s-button>
            <s-button variant={view === "corrected" ? "primary" : "secondary"} onClick={() => setView("corrected")}>
              Corrected by staff
            </s-button>
          </s-stack>
          <TextField label="Search" value={search} onChange={onSearch} placeholder="RAM SKU or title, e.g. RAM-202U or round plate" />
          {list.status === "loading" && <Loading what="Searching…" />}
          {list.status === "error" && <ErrorState message={list.message} onRetry={list.reload} />}
          {list.status === "ready" && !list.data.liveImportId && <s-paragraph>RAM's product data hasn't been imported yet. Run an import from the Overview page first.</s-paragraph>}
          {list.status === "ready" && list.data.liveImportId && list.data.total === 0 && (
            <s-paragraph>{view === "corrected" && !debounced ? "No staff corrections yet." : `Nothing matches “${debounced}”.`}</s-paragraph>
          )}
          {list.status === "ready" && list.data.total > 0 && (
            <>
              <s-text color="subdued">
                {num(list.data.total)} found · page {num(list.data.page)} of {num(pages)}
              </s-text>
              <s-table>
                <s-table-header-row>
                  <s-table-header listSlot="primary">RAM SKU</s-table-header>
                  <s-table-header>Title</s-table-header>
                  <s-table-header>Kind</s-table-header>
                  <s-table-header>Sold by GPS City</s-table-header>
                  <s-table-header>Corrections</s-table-header>
                  <s-table-header />
                </s-table-header-row>
                <s-table-body>
                  {list.data.parts.map((x) => (
                    <s-table-row key={x.sku}>
                      <s-table-cell>{x.sku}</s-table-cell>
                      <s-table-cell>
                        {x.title}
                        {x.isLegacy ? " (Legacy)" : ""}
                      </s-table-cell>
                      <s-table-cell>{x.isKit ? "Complete kit" : x.solutionType ?? "Part"}</s-table-cell>
                      <s-table-cell>{x.soldByGpsCity ? "Yes" : "No"}</s-table-cell>
                      <s-table-cell>{x.corrections ? num(x.corrections) : "—"}</s-table-cell>
                      <s-table-cell>
                        <s-button variant="tertiary" onClick={() => setSelected(x.sku)}>
                          Open {x.sku}
                        </s-button>
                      </s-table-cell>
                    </s-table-row>
                  ))}
                </s-table-body>
              </s-table>
              <s-stack direction="inline" gap="base">
                <s-button disabled={page <= 1 || undefined} onClick={() => setPage((p) => Math.max(1, p - 1))}>
                  Previous
                </s-button>
                <s-button disabled={page >= pages || undefined} onClick={() => setPage((p) => Math.min(pages, p + 1))}>
                  Next
                </s-button>
              </s-stack>
            </>
          )}
        </s-stack>
      </s-section>
      {selected && <PartDetail key={selected} sku={selected} onOpen={setSelected} onChanged={list.reload} />}
    </s-page>
  );
}
