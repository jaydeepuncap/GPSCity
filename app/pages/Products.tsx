import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router";
import { TextField } from "../components/TextField";
import { ErrorState, OutsideAdmin } from "../components/states";
import Modal from "../components/ui/modal";
import { apiGet, apiSend, inShopifyAdmin, toast } from "../lib/api";
import { num, when } from "../lib/format";
import { ReadProducts } from "./overview/ReadProducts";
import { RunImport } from "./overview/RunImport";
import { ExportButton } from "./products/ExportButton";
import { FilterButton, FilterChips } from "./products/FilterPopover";
import { HideForm } from "./products/HideForm";
import { PageBar, QuickViews } from "./products/ListControls";
import { GROUP_ORDER, LEGACY_FILTER, NO_GROUPS } from "./products/labels";
import { LIST_ADDRESS_KEY } from "./ProductPage";
import { productHref } from "./product/cards";
import { ProductTableHeader, ProductTableRow } from "./products/ProductRows";
import type { Filter, FilterGroup, GroupChoices, ProductList } from "./products/types";

const gpsHref = (variantId: string) => `/products/gps/${encodeURIComponent(variantId)}`;

/** Wait this long after the last key press before searching (so we don't ask the server on every key). */
const SEARCH_DELAY_MS = 300;

type Dialog = { kind: "hide"; sku: string } | { kind: "show"; sku: string } | { kind: "ram" } | { kind: "shopify" };

/** The chosen filters from the address (?type=kits,parts&gps=sold&attention=hidden). Unknown values are dropped. */
function readGroups(params: URLSearchParams): GroupChoices {
  const out = { type: [], gps: [], attention: [] } as Record<FilterGroup, string[]>;
  const allowed: Record<FilterGroup, string[]> = { type: ["kits", "parts", "gps_only"], gps: ["sold", "special_order", "discontinued", "not_sold"], attention: ["problems", "corrected", "hidden"] };
  for (const g of GROUP_ORDER) {
    for (const v of (params.get(g) ?? "").split(",")) if (allowed[g].includes(v) && !out[g].includes(v)) out[g].push(v);
  }
  return out as GroupChoices;
}

/**
 * Products (R.2, approved design): one list of every RAM product plus GPS
 * City's RAM products with no RAM match, in the Uncap Quote app's list style:
 * one card with underline tabs (All, Kits, Parts, ...), then search · Filter
 * (three groups, removable chips) · Export, the table (a click on a row opens
 * the product's page, R.3), and "1–10 of N" with ‹ Previous / Next ›. Run RAM
 * update / Read products from Shopify are at the top of the page.
 *
 * The address keeps the search, filters and page (?q=&type=&gps=&attention=&page=),
 * so refresh, Back and shared links keep your place; the product page's
 * "‹ Products" comes back to it. Old links with ?filter= are turned into the
 * new filters, and old ?view= links open the product's page.
 *
 * Shopify's App Home web components v2.0: s-page (primary-action /
 * secondary-actions slots), s-table (clickDelegate rows), s-popover, s-choice-list,
 * s-clickable-chip, s-tooltip, s-modal.
 */
export function Products() {
  const [params, setParams] = useSearchParams();
  const q = (params.get("q") ?? "").trim();
  const groups = useMemo(() => readGroups(params), [params]);
  const page = Math.max(1, Number.parseInt(params.get("page") ?? "1", 10) || 1);
  const legacy = params.get("filter");

  const navigate = useNavigate();
  const location = useLocation();

  // An old link to the details panel (?view=ram:<SKU> or ?view=gps:<variant id>): open the product's page.
  const viewParam = params.get("view");
  useEffect(() => {
    if (viewParam?.startsWith("ram:")) navigate(productHref(viewParam.slice(4)), { replace: true });
    else if (viewParam?.startsWith("gps:")) navigate(gpsHref(viewParam.slice(4)), { replace: true });
  }, [viewParam, navigate]);

  // Remember this list's address for the product page's "‹ Products" (not an old ?view= link, which moves on).
  useEffect(() => {
    if (new URLSearchParams(location.search).has("view")) return;
    try {
      sessionStorage.setItem(LIST_ADDRESS_KEY, `${location.pathname}${location.search}`);
    } catch {
      /* private mode: "‹ Products" opens the plain list */
    }
  }, [location.pathname, location.search]);

  // Change the address. A new search or filter starts at page 1.
  const go = useCallback(
    (next: { q?: string; groups?: GroupChoices; page?: number }, replace = false) => {
      const p = new URLSearchParams();
      const nq = next.q ?? q;
      const ng = next.groups ?? groups;
      const np = next.page ?? (next.q !== undefined || next.groups !== undefined ? 1 : page);
      if (nq) p.set("q", nq);
      for (const g of GROUP_ORDER) if (ng[g].length) p.set(g, (ng[g] as string[]).join(","));
      if (np > 1) p.set("page", String(np));
      setParams(p, { replace });
    },
    [q, groups, page, setParams],
  );

  // An old link (?filter=gps_only, e.g. from the old Product matching screen): same list, new filters.
  useEffect(() => {
    if (legacy === null) return;
    const mapped = LEGACY_FILTER[legacy as Filter] ?? {};
    go({ groups: { ...NO_GROUPS, ...mapped } as GroupChoices }, true);
  }, [legacy, go]);

  // The search box: typed text, sent to the address after a short pause.
  const [text, setText] = useState(q);
  const lastSent = useRef(q);
  useEffect(() => {
    // The address changed from outside (Back button, "Clear all"): show it in the box.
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

  // What the server is asked for: the same search and filters for the list and the export.
  const filterQuery = useMemo(() => {
    const p = new URLSearchParams();
    if (q) p.set("search", q);
    for (const g of GROUP_ORDER) if (groups[g].length) p.set(g, (groups[g] as string[]).join(","));
    return p.toString();
  }, [q, groups]);
  const { data, error, loading, retry } = useProductList(`${filterQuery}${filterQuery ? "&" : ""}page=${page}`);

  // A page past the end (e.g. an old link after the data changed): go to the last page.
  useEffect(() => {
    if (data && data.rows.length === 0 && data.total > 0) go({ page: Math.ceil(data.total / data.pageSize) }, true);
  }, [data, go]);

  // Pop-up windows (hide, show again, RAM update, Shopify read) and short messages.
  const [dialog, setDialog] = useState<Dialog | null>(null);
  // The SKU shown in the Hide / Show window's heading (kept while the window closes).
  const [rowSku, setRowSku] = useState("");
  const closeDialog = useCallback(() => setDialog(null), []);
  // Each window has an id and is opened by it, the way Shopify documents it
  // (App Home v2.0 Modal API: shopify.modal.show(id)), never from an effect.
  const openDialog = useCallback((d: Dialog) => {
    if (d.kind === "hide" || d.kind === "show") setRowSku(d.sku);
    setDialog(d);
    showModal(MODAL_IDS[d.kind]);
  }, []);
  const openRam = useCallback(() => setDialog({ kind: "ram" }), []);
  const openShopify = useCallback(() => setDialog({ kind: "shopify" }), []);
  const [notice, setNotice] = useState<{ text: string; isError: boolean } | null>(null);
  const notify = useCallback((message: string, isError = false) => {
    toast(message, isError);
    // Outside the admin's toast (or if it is missing), say it on the page.
    if (!(window.shopify as { toast?: unknown } | undefined)?.toast) setNotice({ text: message, isError });
  }, []);
  const changed = useCallback(
    (message: string) => {
      notify(message);
      retry();
    },
    [notify, retry],
  );

  if (!inShopifyAdmin()) {
    return (
      <s-page inlineSize="large" heading="Products">
        <OutsideAdmin />
      </s-page>
    );
  }

  const noRamData = data !== null && data.ramDataFrom === null && data.totals.ramProducts === 0;
  const anyFilter = GROUP_ORDER.some((g) => groups[g].length > 0);

  return (
    <s-page inlineSize="large" heading="Products">
      <s-button slot="primary-action" icon="import" onClick={() => openDialog({ kind: "shopify" })} data-action="shopify">
        Read products from Shopify
      </s-button>
      <s-button slot="secondary-actions" icon="refresh" onClick={() => openDialog({ kind: "ram" })} data-action="ram">
        Run RAM update
      </s-button>
      <s-stack gap="base">
        {data && <DataDates data={data} />}
        {notice && (
          <s-banner tone={notice.isError ? "critical" : "success"} data-notice>
            <s-stack direction="inline" gap="base" alignItems="center">
              <s-paragraph>{notice.text}</s-paragraph>
              <s-button variant="tertiary" onClick={() => setNotice(null)}>
                Close
              </s-button>
            </s-stack>
          </s-banner>
        )}
        {error && <ErrorState message={error} onRetry={retry} />}
        {noRamData && (
          <s-banner tone="info" heading="RAM's product data hasn't been imported yet">
            <s-paragraph>Use “Run RAM update” first. GPS City products with no RAM match are still listed below.</s-paragraph>
          </s-banner>
        )}
        {/* One card, in the Uncap Quote app's list style: tabs, then search · Filter · Export,
            then the chosen filters, the table and the page bar. */}
        <s-section padding="none" accessibilityLabel="Products">
          <QuickViews groups={groups} counts={data?.counts ?? null} onChange={(g) => go({ groups: g })} />
          <s-box padding="base">
            <s-grid gridTemplateColumns="1fr auto auto" gap="small-300" alignItems="center">
              <SearchField value={text} onChange={setText} />
              <FilterButton groups={groups} counts={data?.choiceCounts ?? null} onChange={(g) => go({ groups: g })} />
              <ExportButton query={filterQuery} onMessage={notify} />
            </s-grid>
          </s-box>
          {anyFilter && (
            <s-box paddingInline="base" paddingBlockEnd="small-300">
              <FilterChips groups={groups} onChange={(g) => go({ groups: g })} onClearAll={() => go({ groups: NO_GROUPS, q: "" })} />
            </s-box>
          )}
          {!data && (
            <s-box paddingInline="base" paddingBlockEnd="base">
              <s-text color="subdued">{error ? "Couldn't load the products." : "Loading…"}</s-text>
            </s-box>
          )}
          <ProductTable loading={loading}>
            {/* After a failed request, don't leave the old rows on screen as if they were current. */}
            {data &&
              !error &&
              data.rows.map((r) => {
                const href = r.kind === "ram" ? productHref(r.sku!) : gpsHref(r.variantId!);
                return (
                  <ProductTableRow
                    key={href}
                    row={r}
                    actions={{
                      href,
                      onHide: () => r.sku && openDialog({ kind: "hide", sku: r.sku }),
                      onShow: () => r.sku && openDialog({ kind: "show", sku: r.sku }),
                    }}
                  />
                );
              })}
          </ProductTable>
          {data && !error && data.total === 0 && (
            <s-box padding="base">
              <s-stack gap="small">
                <s-paragraph data-empty>
                  {q || anyFilter ? `Nothing matches${q ? ` “${q}”` : ""}${anyFilter ? " with these filters" : ""}.` : "There are no products yet."}
                </s-paragraph>
                {(q || anyFilter) && (
                  <s-stack direction="inline" gap="small">
                    <s-button onClick={() => go({ groups: NO_GROUPS, q: "" })}>Clear all</s-button>
                  </s-stack>
                )}
              </s-stack>
            </s-box>
          )}
          {data && !error && data.total > 0 && (
            <PageBar
              page={data.page}
              pageSize={data.pageSize}
              total={data.total}
              disabled={loading}
              onPrevious={() => go({ page: data.page - 1 })}
              onNext={() => go({ page: data.page + 1 })}
            />
          )}
        </s-section>
      </s-stack>

      {/* Pop-up windows: Shopify's s-modal through the shared Modal (components/ui), always
          on the page with an id and opened by it (openDialog). `onHide` keeps the page in step
          however a window closes (X, Esc, outside click, Cancel, after saving). Each form is
          created when its window opens, so it starts fresh every time. */}
      <Modal id={MODAL_IDS.hide} heading={`Hide ${rowSku} from the Builder`} onHide={closeDialog} data-dialog="Hide">
        {dialog?.kind === "hide" && (
          <HideForm
            sku={dialog.sku}
            onCancel={() => hideModal(MODAL_IDS.hide)}
            onDone={(m) => {
              hideModal(MODAL_IDS.hide);
              changed(m);
            }}
          />
        )}
      </Modal>
      <Modal id={MODAL_IDS.show} heading={`Show ${rowSku} in the Builder`} onHide={closeDialog} data-dialog="Show">
        {dialog?.kind === "show" && (
          <ShowForm
            sku={dialog.sku}
            onCancel={() => hideModal(MODAL_IDS.show)}
            onDone={(m) => {
              hideModal(MODAL_IDS.show);
              changed(m);
            }}
          />
        )}
      </Modal>
      <Modal id={MODAL_IDS.ram} heading="Run RAM update" onShow={openRam} onHide={closeDialog} data-dialog="Run RAM update">
        {dialog?.kind === "ram" && <RunImport onDone={retry} />}
      </Modal>
      <Modal id={MODAL_IDS.shopify} heading="Read products from Shopify" onShow={openShopify} onHide={closeDialog} data-dialog="Read products from Shopify">
        {dialog?.kind === "shopify" && <ReadProducts onDone={retry} />}
      </Modal>
    </s-page>
  );
}

/** The id of each pop-up window (s-modal). */
const MODAL_IDS = { ram: "run-ram-update", shopify: "read-products", hide: "hide-product", show: "show-product" } as const;

type OverlayElement = HTMLElement & { showOverlay?: () => void; hideOverlay?: () => void };
type ModalApi = { show?: (id: string) => Promise<void>; hide?: (id: string) => Promise<void> };
const modalApi = () => (window.shopify as { modal?: ModalApi } | undefined)?.modal;
const overlay = (id: string) => document.getElementById(id) as OverlayElement | null;

/** Open a pop-up window by its id: Shopify's Modal API (App Home v2.0), or the window's own method outside the admin. */
function showModal(id: string) {
  const api = modalApi();
  if (typeof api?.show === "function") void api.show(id).catch(() => overlay(id)?.showOverlay?.());
  else overlay(id)?.showOverlay?.();
}

/** Close a pop-up window by its id (same rules as showModal). */
function hideModal(id: string) {
  const api = modalApi();
  if (typeof api?.hide === "function") void api.hide(id).catch(() => overlay(id)?.hideOverlay?.());
  else overlay(id)?.hideOverlay?.();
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
function useProductList(query: string) {
  const [state, setState] = useState<{ data: ProductList | null; error: string | null; loading: boolean }>({ data: null, error: null, loading: true });
  const [tick, setTick] = useState(0);
  const retry = useCallback(() => setTick((t) => t + 1), []);
  useEffect(() => {
    if (!inShopifyAdmin()) return;
    let cancelled = false;
    setState((s) => ({ ...s, loading: true, error: null }));
    apiGet<ProductList>(`/products?${query}`)
      .then((data) => !cancelled && setState({ data, error: null, loading: false }))
      .catch((err: Error) => !cancelled && setState((s) => ({ data: s.data, error: err.message || "The app couldn't load the products.", loading: false })));
    return () => {
      cancelled = true;
    };
  }, [query, tick]);
  return { ...state, retry };
}

/** Shopify's s-table (paging is the bar below it: "1–10 of N" with Previous / Next). */
function ProductTable({ loading, children }: { loading: boolean; children: ReactNode }) {
  return (
    <s-table loading={loading || undefined}>
      <ProductTableHeader />
      <s-table-body>{children}</s-table-body>
    </s-table>
  );
}

/** "Show in the Builder" again from the list: removes the everywhere hide, with a reason (R.1 Update). */
function ShowForm({ sku, onDone, onCancel }: { sku: string; onDone: (message: string) => void; onCancel: () => void }) {
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const onReason = useCallback((v: string) => setReason(v), []);
  const save = () => {
    if (!reason.trim()) return setError("Please give a short reason. It is saved in the history.");
    setBusy(true);
    setError(null);
    apiSend("POST", `/products/ram/${encodeURIComponent(sku)}/update`, { reason: reason.trim(), showInBuilder: true })
      .then(() => onDone(`${sku} shows in the Builder again.`))
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(false));
  };
  return (
    <s-stack gap="base">
      <s-paragraph>
        {sku} is hidden everywhere. Showing it again lets shoppers and the Kit tester see it. Hides for one device (Rules and ranking) stay as they are.
      </s-paragraph>
      <TextField label="Reason" value={reason} onChange={onReason} placeholder="e.g. RAM fixed the product" />
      {error && (
        <s-banner tone="critical">
          <s-paragraph>{error}</s-paragraph>
        </s-banner>
      )}
      <s-stack direction="inline" gap="base">
        <s-button variant="primary" onClick={save} loading={busy || undefined} data-action="confirm-show">
          Show in the Builder
        </s-button>
        <s-button variant="tertiary" onClick={onCancel} disabled={busy || undefined}>
          Cancel
        </s-button>
      </s-stack>
    </s-stack>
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
