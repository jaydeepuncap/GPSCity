import { useCallback, useEffect, useState } from "react";
import { ErrorState, Loading, OutsideAdmin } from "../components/states";
import { TextField } from "../components/TextField";
import { ago, num, when, who } from "../lib/format";
import { useApi } from "../lib/useApi";
import { LinkForm } from "./matching/LinkForm";
import { AVAILABILITY_LABEL, METHOD_LABEL, PROBLEM_LABEL, type MatchRow, type ProductsResponse, type SummaryResponse, type View } from "./matching/types";
import { ReadProducts } from "./overview/ReadProducts";

const VIEWS: Array<{ id: View; label: string }> = [
  { id: "unmatched", label: "No RAM match" },
  { id: "problems", label: "Problems" },
  { id: "matched", label: "Matched" },
  { id: "all", label: "All" },
];

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <s-box padding="base" background="subdued" borderRadius="base">
      <s-text color="subdued">{label}</s-text>
      <s-heading>{value}</s-heading>
    </s-box>
  );
}

/** Product matching (R8): matched, unmatched and duplicates, with manual linking. */
export function Matching() {
  const summary = useApi<SummaryResponse>("/matching/summary");
  const [view, setView] = useState<View>("unmatched");
  const [search, setSearch] = useState("");
  const [debounced, setDebounced] = useState("");
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<MatchRow | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(search.trim()), 400);
    return () => clearTimeout(t);
  }, [search]);
  useEffect(() => setPage(1), [view, debounced]);

  const query = `/matching/products?view=${view}&page=${page}${debounced ? `&search=${encodeURIComponent(debounced)}` : ""}`;
  const products = useApi<ProductsResponse>(query);
  const onSearch = useCallback((v: string) => setSearch(v), []);

  const refreshAll = (msg: string) => {
    setMessage(msg);
    setEditing(null);
    products.reload();
    summary.reload();
  };

  const s = summary.status === "ready" ? summary.data.summary : null;
  const pages = products.status === "ready" ? Math.max(1, Math.ceil(products.data.total / products.data.pageSize)) : 1;

  return (
    <s-page heading="Product matching">
      {summary.status === "outside" && <OutsideAdmin />}
      <s-section heading="Summary">
        {summary.status === "loading" && <Loading what="Loading the matching summary…" />}
        {summary.status === "error" && <ErrorState message={summary.message} onRetry={summary.reload} />}
        {summary.status === "ready" && !s && <s-paragraph>Nothing has been matched yet. Read GPS City's products from Shopify, and make sure RAM's data is live.</s-paragraph>}
        {s && (
          <s-grid gridTemplateColumns="repeat(5, 1fr)" gap="base">
            <Fact label="GPS City RAM products" value={num(s.gpsRamProducts)} />
            <Fact label="Matched to RAM" value={num(s.matched)} />
            <Fact label="No RAM match" value={num(s.unmatched)} />
            <Fact label="RAM products linked twice" value={num(s.ramSkusLinkedTwice)} />
            <Fact label="RAM products GPS City sells" value={num(s.ramSkusCarried)} />
          </s-grid>
        )}
        {summary.status === "ready" && (
          <s-box paddingBlockStart="base">
            <s-paragraph>
              {summary.data.lastProductRead
                ? `Products last read from Shopify ${when(summary.data.lastProductRead.startedAt)} (${ago(summary.data.lastProductRead.startedAt)}) by ${who(summary.data.lastProductRead.startedBy)}.`
                : "GPS City's products haven't been read from Shopify yet."}
            </s-paragraph>
            <ReadProducts onDone={() => refreshAll("Products were read from Shopify and links recalculated.")} />
          </s-box>
        )}
      </s-section>

      <s-section heading="GPS City's RAM products">
        <s-stack gap="base">
          <s-stack direction="inline" gap="small">
            {VIEWS.map((v) => (
              <s-button key={v.id} variant={v.id === view ? "primary" : "secondary"} onClick={() => setView(v.id)}>
                {v.label}
              </s-button>
            ))}
          </s-stack>
          <TextField label="Search" value={search} onChange={onSearch} placeholder="Title, handle, GPS City SKU, MPN, barcode or RAM SKU" />
          {message && (
            <s-banner tone="success">
              <s-paragraph>{message}</s-paragraph>
            </s-banner>
          )}
          {editing && <LinkForm key={editing.variantId} row={editing} onDone={refreshAll} onCancel={() => setEditing(null)} />}

          {products.status === "loading" && <Loading what="Loading products…" />}
          {products.status === "error" && <ErrorState message={products.message} onRetry={products.reload} />}
          {products.status === "ready" && products.data.total === 0 && (
            <s-paragraph>{debounced ? `Nothing matches “${debounced}” in this view.` : "No products in this view."}</s-paragraph>
          )}
          {products.status === "ready" && products.data.total > 0 && (
            <>
              <s-text color="subdued">
                {num(products.data.total)} products · page {num(products.data.page)} of {num(pages)}
              </s-text>
              <s-table>
                <s-table-header-row>
                  <s-table-header listSlot="primary">GPS City product</s-table-header>
                  <s-table-header>GPS City SKU</s-table-header>
                  <s-table-header>MPN</s-table-header>
                  <s-table-header>Barcode</s-table-header>
                  <s-table-header>RAM SKU</s-table-header>
                  <s-table-header>How it matched</s-table-header>
                  <s-table-header>Problems</s-table-header>
                  <s-table-header />
                </s-table-header-row>
                <s-table-body>
                  {products.data.products.map((r) => (
                    <s-table-row key={r.variantId}>
                      <s-table-cell>
                        {r.title ?? r.handle}
                        {r.availability && AVAILABILITY_LABEL[r.availability] ? ` (${AVAILABILITY_LABEL[r.availability]})` : ""}
                      </s-table-cell>
                      <s-table-cell>{r.gpsSku ?? "—"}</s-table-cell>
                      <s-table-cell>{r.mpn ?? "—"}</s-table-cell>
                      <s-table-cell>{r.barcode ?? "—"}</s-table-cell>
                      <s-table-cell>{r.ramSku ?? "—"}</s-table-cell>
                      <s-table-cell>
                        {r.method ? METHOD_LABEL[r.method] : "—"}
                        {r.manual ? ` by ${who(r.manual.by)}, ${when(r.manual.at)}${r.manual.reason ? `: “${r.manual.reason}”` : ""}` : ""}
                      </s-table-cell>
                      <s-table-cell>{r.problems.map((p) => PROBLEM_LABEL[p] ?? p).join(". ") || "—"}</s-table-cell>
                      <s-table-cell>
                        <s-button
                          variant="tertiary"
                          onClick={() => {
                            setMessage(null);
                            setEditing(r);
                          }}
                        >
                          Fix link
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
    </s-page>
  );
}
