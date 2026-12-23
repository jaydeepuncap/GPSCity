import { Fragment, type ReactNode } from "react";
import { ErrorState, Loading, OutsideAdmin } from "../components/states";
import type { ShopResponse } from "../lib/api";
import { ago, IMPORT_STATUS, num, when, who } from "../lib/format";
import { useApi } from "../lib/useApi";
import { mostUrgentFirst } from "./overview/attention-order";
import { ReadProducts } from "./overview/ReadProducts";
import { RunImport } from "./overview/RunImport";
import type { AttentionItem, ImportInfo, OverviewData } from "./overview/types";

const SCREEN_PATH: Record<string, { href: string; label: string }> = {
  imports: { href: "/imports", label: "Open RAM updates" },
  matching: { href: "/products", label: "Open Products" },
  settings: { href: "/settings", label: "Open Settings" },
  "question-flow": { href: "/question-flow", label: "Open Question flow" },
};
/** Each level's icon (Polaris icon library) and the word screen readers hear in its place. */
const LEVEL: Record<AttentionItem["level"], { icon: string; tone: "critical" | "warning" | "info"; spoken: string }> = {
  critical: { icon: "alert-octagon", tone: "critical", spoken: "Critical:" },
  warning: { icon: "alert-triangle", tone: "warning", spoken: "Warning:" },
  info: { icon: "info", tone: "info", spoken: "Info:" },
};

/** One "Needs attention" row: icon, message, and its button (right when wide, underneath when narrow). */
function AttentionRow({ item }: { item: AttentionItem }) {
  const level = LEVEL[item.level];
  const go = item.screen ? SCREEN_PATH[item.screen] : undefined;
  return (
    <s-stack direction="inline" gap="small" alignItems="start" data-attention={item.level}>
      <s-icon type={level.icon} tone={level.tone} />
      <s-box inlineSize="100%">
        <s-query-container>
          <s-stack direction={WIDE_INLINE} gap="small" justifyContent="space-between" alignItems="start">
            <s-paragraph>
              <s-box accessibilityVisibility="exclusive">{level.spoken}</s-box>
              {item.text}
            </s-paragraph>
            {go && <s-button href={go.href}>{go.label}</s-button>}
          </s-stack>
        </s-query-container>
      </s-box>
    </s-stack>
  );
}

/** One number box: the label small and grey on top, the number below. Same height across a row. */
function Fact({ label, value }: { label: string; value: string }) {
  return (
    <s-box padding="base" border="base" borderRadius="base" blockSize="100%" data-fact={label}>
      <s-stack gap="small-200">
        <s-text color="subdued">{label}</s-text>
        <s-heading>{value}</s-heading>
      </s-stack>
    </s-box>
  );
}

/**
 * Four number boxes: 4 across when the section is wider than 600px, otherwise
 * 2 across (Polaris responsive value, one container query:
 * https://shopify.dev/docs/api/polaris/using-polaris-web-components#responsive-values).
 */
function Facts({ children }: { children: ReactNode }) {
  return (
    <s-query-container>
      <s-grid gridTemplateColumns={FACT_COLUMNS} gap="base">
        {children}
      </s-grid>
    </s-query-container>
  );
}
const FACT_COLUMNS = "@container (inline-size > 600px) 1fr 1fr 1fr 1fr, 1fr 1fr";
/** Side by side when the container is wider than 500px, otherwise one under the other. */
const WIDE_INLINE = "@container (inline-size > 500px) inline, block";

function ImportSummary({ imp }: { imp: ImportInfo }) {
  const status = IMPORT_STATUS[imp.status] ?? { label: imp.status, tone: "neutral" as const };
  const c = imp.counts ?? {};
  return (
    <s-stack gap="base">
      <s-query-container>
        <s-stack direction={WIDE_INLINE} gap="small" alignItems="start">
          <s-badge tone={status.tone}>{status.label}</s-badge>
          <s-text>
            RAM's file from {when(imp.fileGeneratedAt)}, imported {when(imp.finishedAt ?? imp.startedAt)} ({ago(imp.finishedAt ?? imp.startedAt)}) by {who(imp.startedBy)}.
          </s-text>
        </s-stack>
      </s-query-container>
      <Facts>
        <Fact label="Products" value={num(c.products ?? imp.productsTotal)} />
        <Fact label="Complete kits" value={num(c.kits)} />
        <Fact label="Kits with parts listed" value={num(c.kitsWithParts)} />
        <Fact label="Devices" value={num(c.devices)} />
      </Facts>
      <s-text color="subdued">
        Since the previous import: {num(imp.added)} added, {num(imp.changed)} changed, {num(imp.removed)} removed.
        {imp.warningsCount ? ` ${num(imp.warningsCount)} small data oddities noted.` : ""}
      </s-text>
    </s-stack>
  );
}

export function Overview() {
  const data = useApi<OverviewData>("/overview");
  const shop = useApi<ShopResponse>("/shop");

  return (
    <s-page heading="Overview">
      {data.status === "outside" && <OutsideAdmin />}
      {data.status === "loading" && <Loading what="Loading the Builder's status…" />}
      {data.status === "error" && <ErrorState message={data.message} onRetry={data.reload} />}

      {data.status === "ready" && (
        <>
          {data.data.attention.length > 0 && (
            <s-section heading="Needs attention">
              {/* One clean list: a row per message, thin lines between rows. */}
              <s-stack gap="base">
                {mostUrgentFirst(data.data.attention).map((a, i) => (
                  <Fragment key={a.text}>
                    {i > 0 && <s-divider />}
                    <AttentionRow item={a} />
                  </Fragment>
                ))}
              </s-stack>
            </s-section>
          )}

          <s-section heading="RAM data">
            <s-stack gap="base">
              {data.data.liveImport ? (
                <ImportSummary imp={data.data.liveImport} />
              ) : (
                <s-paragraph>No RAM data is live yet. Run an import below to load RAM's products.</s-paragraph>
              )}
              {data.data.lastImport && data.data.lastImport.id !== data.data.liveImport?.id && (
                <s-banner tone={data.data.lastImport.status === "rejected" || data.data.lastImport.status === "failed" ? "critical" : "info"} heading={`Last import attempt: ${IMPORT_STATUS[data.data.lastImport.status]?.label ?? data.data.lastImport.status}, ${when(data.data.lastImport.startedAt)}`}>
                  {data.data.lastImport.problems.slice(0, 5).map((p) => (
                    <s-paragraph key={p}>{p}</s-paragraph>
                  ))}
                </s-banner>
              )}
              <s-divider />
              <RunImport onDone={data.reload} />
            </s-stack>
          </s-section>

          <s-section heading="Product matching">
            <s-stack gap="base">
              {data.data.matching ? (
                <Facts>
                  <Fact label="GPS City RAM products" value={num(data.data.matching.gpsRamProducts)} />
                  <Fact label="Matched to RAM" value={num(data.data.matching.matched)} />
                  <Fact label="No RAM match" value={num(data.data.matching.unmatched)} />
                  <Fact label="RAM products GPS City sells" value={num(data.data.matching.ramSkusCarried)} />
                </Facts>
              ) : (
                <s-paragraph>No products have been matched yet. Read GPS City's products from Shopify, and make sure RAM data is live.</s-paragraph>
              )}
              <s-divider />
              <s-paragraph>
                {data.data.lastProductRead
                  ? `Products last read from Shopify ${when(data.data.lastProductRead.startedAt)} (${ago(data.data.lastProductRead.startedAt)}) by ${who(data.data.lastProductRead.startedBy)}: ${data.data.lastProductRead.status === "completed" ? `${num(data.data.lastProductRead.variantsSaved)} products` : data.data.lastProductRead.status}.`
                  : "GPS City's products haven't been read from Shopify yet."}
              </s-paragraph>
              <ReadProducts onDone={data.reload} />
            </s-stack>
          </s-section>
        </>
      )}

      {/* A quiet footer line, outside any box (Polaris has no footer component). */}
      {(shop.status === "ready" || shop.status === "error") && (
        <s-box paddingBlock="base" paddingInline="base" data-store-connection>
          {shop.status === "ready" ? (
            <s-text color="subdued">
              Connected to {shop.data.shop.name ?? shop.data.shop.domain} ({shop.data.shop.domain}). Store access {shop.data.token.fresh ? "is working" : "needs renewing"}
              {shop.data.token.refreshable ? " and renews automatically" : ""}.
            </s-text>
          ) : (
            <s-text color="subdued">Store connection: {shop.message}</s-text>
          )}
        </s-box>
      )}
    </s-page>
  );
}
