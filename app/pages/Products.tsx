import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useSearchParams } from "react-router";
import { ErrorState, OutsideAdmin } from "../components/states";
import { apiGet, inShopifyAdmin } from "../lib/api";
import { num, when } from "../lib/format";
import { EMPTY_FILTER, FILTER_BUTTONS } from "./products/labels";
import { ProductPanel, type Selection } from "./products/ProductPanel";
import { ProductTableHeader, ProductTableRow } from "./products/ProductRows";
import type { Filter, ProductList } from "./products/types";

/** Wait this long after the last key press before searching (so we don't ask the server on every key). */
const SEARCH_DELAY_MS = 300;

const FILTER_IDS = new Set<string>(FILTER_BUTTONS.map((f) => f.id));

/**
 * Products (P.4): one list of every RAM product plus GPS City's RAM products
 * with no RAM match. One search box, filter buttons with counts, 50 rows a
 * page. "View" opens the details panel below the table (P.5).
 *
 * The page address keeps the search, filter, page and open product (?q=&filter=&page=&view=), so
 * refreshing or pressing Back keeps your place.
 *
 * Built with Shopify's table component (App Home web components v2.0:
 * https://shopify.dev/docs/api/app-home/v2.0/web-components/layout-and-structure/table):
 * its "filters" slot holds the search and filter buttons, and "paginate" gives
 * the Previous / Next buttons.
 */
export function Products() {
  const [params, setParams] = useSearchParams();
  const q = (params.get("q") ?? "").trim();
  const filterParam = params.get("filter") ?? "all";
  const filter: Filter = FILTER_IDS.has(filterParam) ? (filterParam as Filter) : "all";
  const page = Math.max(1, Number.parseInt(params.get("page") ?? "1", 10) || 1);

  // The open details panel: ?view=ram:<SKU> or ?view=gps:<variant id>.
  const viewParam = params.get("view") ?? "";
  const selection: Selection | null = viewParam.startsWith("ram:")
    ? { kind: "ram", sku: viewParam.slice(4) }
    : viewParam.startsWith("gps:")
      ? { kind: "gps", variantId: viewParam.slice(4) }
      : null;

  // Change the address. A new search or filter starts at page 1 and keeps the panel
  // open; paging keeps it open too. view: null closes the panel.
  const go = useCallback(
    (next: { q?: string; filter?: Filter; page?: number; view?: Selection | null }, replace = false) => {
      const p = new URLSearchParams();
      const nq = next.q ?? q;
      const nf = next.filter ?? filter;
      const np = next.page ?? (next.q !== undefined || next.filter !== undefined ? 1 : page);
      const nv = next.view === undefined ? viewParam : next.view === null ? "" : next.view.kind === "ram" ? `ram:${next.view.sku}` : `gps:${next.view.variantId}`;
      if (nq) p.set("q", nq);
      if (nf !== "all") p.set("filter", nf);
      if (np > 1) p.set("page", String(np));
      if (nv) p.set("view", nv);
      setParams(p, { replace });
    },
    [q, filter, page, viewParam, setParams],
  );

  // The search box: typed text, sent to the address after a short pause.
  const [text, setText] = useState(q);
  const lastSent = useRef(q);
  useEffect(() => {
    // The address changed from outside (Back button, "Clear search"): show it in the box.
    if (q !== lastSent.current) {
      lastSent.current = q;
      setText(q);
    }
  }, [q]);
  useEffect(() => {
    const t = setTimeout(() => {
      const typed = text.trim();
      if (typed !== lastSent.current) {
        lastSent.current = typed;
        go({ q: typed }, true);
      }
    }, SEARCH_DELAY_MS);
    return () => clearTimeout(t);
  }, [text, go]);

  const { data, error, loading, retry } = useProductList(q, filter, page);

  // A page past the end (e.g. an old link after the data changed): go to the last page.
  useEffect(() => {
    if (data && data.rows.length === 0 && data.total > 0) go({ page: Math.ceil(data.total / data.pageSize) }, true);
  }, [data, go]);

  if (!inShopifyAdmin()) {
    return (
      <s-page heading="Products">
        <OutsideAdmin />
      </s-page>
    );
  }

  const noRamData = data !== null && data.ramDataFrom === null && data.totals.ramProducts === 0;
  const first = data && data.total > 0 ? (data.page - 1) * data.pageSize + 1 : 0;
  const last = data ? Math.min(data.total, data.page * data.pageSize) : 0;

  return (
    <s-page heading="Products">
      <s-stack gap="base">
        <s-paragraph color="subdued">
          Every RAM product, and every GPS City RAM product with no RAM match, in one list. The values shown are the ones the Builder uses: RAM's data with
          any staff corrections.
        </s-paragraph>
        {data && <DataDates data={data} />}
        {error && <ErrorState message={error} onRetry={retry} />}
        {noRamData && (
          <s-banner tone="info" heading="RAM's product data hasn't been imported yet">
            <s-paragraph>Run a RAM import from the Overview page first. GPS City products with no RAM match are still listed below.</s-paragraph>
          </s-banner>
        )}
        <s-section padding="none" accessibilityLabel="Products">
          <ProductTable
            loading={loading}
            hasPrevious={!!data && data.page > 1}
            hasNext={!!data && last < data.total}
            onPrevious={() => data && go({ page: data.page - 1 })}
            onNext={() => data && go({ page: data.page + 1 })}
            filters={
              <s-stack gap="small">
                <SearchField value={text} onChange={setText} />
                <s-stack direction="inline" gap="small-200">
                  {FILTER_BUTTONS.map((f) => (
                    <s-button
                      key={f.id}
                      variant={f.id === filter ? "primary" : "secondary"}
                      accessibilityLabel={`${f.label}: ${data ? num(data.counts[f.id]) : "…"}${f.id === filter ? " (selected)" : ""}`}
                      onClick={() => f.id !== filter && go({ filter: f.id })}
                    >
                      {f.label} {data ? num(data.counts[f.id]) : ""}
                    </s-button>
                  ))}
                </s-stack>
                <s-text color="subdued">
                  {!data
                    ? error
                      ? "Couldn't load the products."
                      : "Loading…"
                    : data.total === 0
                      ? "Nothing found"
                      : `Showing ${num(first)}–${num(last)} of ${num(data.total)}${loading ? " · Loading…" : ""}`}
                </s-text>
              </s-stack>
            }
          >
            {/* After a failed request, don't leave the old rows on screen as if they were current. */}
            {data &&
              !error &&
              data.rows.map((r) => {
                const view = r.kind === "ram" ? `ram:${r.sku}` : `gps:${r.variantId}`;
                return (
                  <ProductTableRow
                    key={view}
                    row={r}
                    selected={view === viewParam}
                    onView={() => go({ view: r.kind === "ram" ? { kind: "ram", sku: r.sku! } : { kind: "gps", variantId: r.variantId! } })}
                  />
                );
              })}
          </ProductTable>
          {data && !error && data.total === 0 && (
            <s-box padding="base">
              <s-stack gap="small">
                <s-paragraph>{q ? `Nothing matches “${q}”${filter === "all" ? "" : " with this filter"}.` : EMPTY_FILTER[filter]}</s-paragraph>
                <s-stack direction="inline" gap="small">
                  {q && <s-button onClick={() => go({ q: "" })}>Clear search</s-button>}
                  {filter !== "all" && <s-button onClick={() => go({ filter: "all" })}>Show all</s-button>}
                </s-stack>
              </s-stack>
            </s-box>
          )}
        </s-section>
        {selection && <ProductPanel selection={selection} onClose={() => go({ view: null })} onChanged={retry} onOpen={(v) => go({ view: v })} />}
      </s-stack>
    </s-page>
  );
}

/** "RAM data from … · GPS City products read …", and the matching summary (from the old Product matching screen). */
function DataDates({ data }: { data: ProductList }) {
  const ramDate = data.ramDataFrom ? when(data.ramDataFrom.fileGeneratedAt ?? data.ramDataFrom.liveSince) : null;
  const m = data.matching;
  return (
    <s-stack gap="small-300">
      <s-text color="subdued">
        {[
          `${num(data.totals.ramProducts)} RAM products`,
          `${num(data.totals.gpsOnly)} GPS City products with no RAM match`,
          ramDate ? `RAM data from ${ramDate}` : null,
          data.gpsProductsReadAt ? `GPS City products read ${when(data.gpsProductsReadAt)}` : "GPS City products not read yet",
        ]
          .filter(Boolean)
          .join(" · ")}
      </s-text>
      {m && (
        <s-text color="subdued">
          {[
            `Matching: ${num(m.matched)} of GPS City's ${num(m.gpsRamProducts)} RAM products are linked to RAM (${num(m.byMethod.mpn)} by MPN, ${num(m.byMethod.barcode)} by barcode, ${num(m.byMethod.manual)} chosen by staff)`,
            m.ramSkusLinkedTwice ? `${num(m.ramSkusLinkedTwice)} RAM product${m.ramSkusLinkedTwice === 1 ? " is" : "s are"} linked to two GPS City products` : null,
            m.computedAt ? `checked ${when(m.computedAt)}` : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </s-text>
      )}
    </s-stack>
  );
}

/**
 * Loads one page of the list. Keeps showing the current page while the next
 * one loads (the table shows its loading state), and ignores answers that
 * arrive after the search has already moved on.
 */
function useProductList(q: string, filter: Filter, page: number) {
  const [state, setState] = useState<{ data: ProductList | null; error: string | null; loading: boolean }>({ data: null, error: null, loading: true });
  const [tick, setTick] = useState(0);
  const retry = useCallback(() => setTick((t) => t + 1), []);
  useEffect(() => {
    if (!inShopifyAdmin()) return;
    let cancelled = false;
    setState((s) => ({ ...s, loading: true, error: null }));
    const path = `/products?filter=${filter}&page=${page}${q ? `&search=${encodeURIComponent(q)}` : ""}`;
    apiGet<ProductList>(path)
      .then((data) => !cancelled && setState({ data, error: null, loading: false }))
      .catch((err: Error) => !cancelled && setState((s) => ({ data: s.data, error: err.message || "The app couldn't load the products.", loading: false })));
    return () => {
      cancelled = true;
    };
  }, [q, filter, page, tick]);
  return { ...state, retry };
}

/**
 * Shopify's s-table with paging. React 18 doesn't pass custom events, so the
 * "nextpage" / "previouspage" events are listened to directly.
 */
function ProductTable({
  loading,
  hasPrevious,
  hasNext,
  onPrevious,
  onNext,
  filters,
  children,
}: {
  loading: boolean;
  hasPrevious: boolean;
  hasNext: boolean;
  onPrevious: () => void;
  onNext: () => void;
  filters: ReactNode;
  children: ReactNode;
}) {
  const ref = useRef<HTMLElement>(null);
  const handlers = useRef({ onPrevious, onNext });
  handlers.current = { onPrevious, onNext };
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const prev = () => handlers.current.onPrevious();
    const next = () => handlers.current.onNext();
    el.addEventListener("previouspage", prev);
    el.addEventListener("nextpage", next);
    return () => {
      el.removeEventListener("previouspage", prev);
      el.removeEventListener("nextpage", next);
    };
  }, []);
  return (
    <s-table ref={ref} paginate haspreviouspage={hasPrevious || undefined} hasnextpage={hasNext || undefined} loading={loading || undefined}>
      <div slot="filters">{filters}</div>
      <ProductTableHeader />
      <s-table-body>{children}</s-table-body>
    </s-table>
  );
}

/**
 * Shopify's search box (s-search-field). Like the other fields in this app,
 * its native "input" event is listened to directly.
 */
function SearchField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const ref = useRef<HTMLElement & { value?: string }>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const handler = () => onChange(String(el.value ?? ""));
    el.addEventListener("input", handler);
    return () => el.removeEventListener("input", handler);
  }, [onChange]);
  useEffect(() => {
    if (ref.current && ref.current.value !== value) ref.current.value = value;
  }, [value]);
  return (
    <s-search-field
      ref={ref}
      label="Search products"
      labelAccessibilityVisibility="exclusive"
      placeholder="Search RAM SKU, title, GPS City SKU, MPN, barcode or device"
      value={value}
    />
  );
}
