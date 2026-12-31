import type { ReactNode } from "react";
import { ErrorState, Loading, OutsideAdmin } from "../components/states";
import type { ShopResponse } from "../lib/api";
import { ago, IMPORT_STATUS, num, when, who } from "../lib/format";
import { useApi } from "../lib/useApi";
import { mostUrgentFirst } from "./overview/attention-order";
import { ReadProductsButton, ReadProductsMessages, useReadProducts } from "./overview/ReadProducts";
import { SetupCard } from "./overview/SetupCard";
import { RunImport } from "./overview/RunImport";
import type { AttentionItem, ImportInfo, OverviewData } from "./overview/types";

// Layout: Polaris web components v2.0 (https://shopify.dev/docs/api/app-home/polaris-web-components).
// Cards use the section's heading, subheading (grey line under the title) and
// accessory slot (a badge or button beside the title).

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

/**
 * Responsive values (one container query each:
 * https://shopify.dev/docs/api/polaris/using-polaris-web-components#responsive-values).
 * Grids, not wrapping stacks, so an icon never drops onto its own line.
 */
const FACT_COLUMNS = "@container (inline-size > 600px) 1fr 1fr 1fr 1fr, 1fr 1fr";
const TEXT_AND_BUTTON = "@container (inline-size > 440px) 1fr auto, 1fr";

const thingsToLookAt = (n: number) => `${n} ${n === 1 ? "thing" : "things"} to look at`;

/** One "Needs attention" row in its own rounded box: icon, message, and its button (right when wide, underneath when narrow). */
function AttentionRow({ item }: { item: AttentionItem }) {
  const level = LEVEL[item.level];
  const go = item.screen ? SCREEN_PATH[item.screen] : undefined;
  return (
    <s-box padding="base" border="base" borderRadius="large" data-attention={item.level}>
      <s-grid gridTemplateColumns="auto 1fr" gap="small" alignItems="center">
        <s-icon type={level.icon} tone={level.tone} />
        <s-query-container>
          <s-grid gridTemplateColumns={TEXT_AND_BUTTON} gap="small" alignItems="center" justifyItems="start">
            <s-paragraph>
              <s-box accessibilityVisibility="exclusive">{level.spoken}</s-box>
              {item.text}
            </s-paragraph>
            {go && <s-button href={go.href}>{go.label}</s-button>}
          </s-grid>
        </s-query-container>
      </s-grid>
    </s-box>
  );
}

/** One number tile: a small icon and grey label on top, the number large and bold below. Same height across a row. */
function Fact({ icon, label, value }: { icon: string; label: string; value: string }) {
  return (
    <s-box padding="base" border="base" borderRadius="large" blockSize="100%" data-fact={label}>
      <s-stack gap="small">
        <s-grid gridTemplateColumns="auto 1fr" gap="small-200" alignItems="center">
          <s-icon type={icon} size="small" tone="neutral" />
          <s-text color="subdued">{label}</s-text>
        </s-grid>
        <s-text fontSize="large-100" fontWeight="bold">
          {value}
        </s-text>
      </s-stack>
    </s-box>
  );
}

/** Four number tiles: 4 across when the card is wider than 600px, otherwise 2 across. */
function Facts({ children }: { children: ReactNode }) {
  return (
    <s-query-container>
      <s-grid gridTemplateColumns={FACT_COLUMNS} gap="base">
        {children}
      </s-grid>
    </s-query-container>
  );
}

/** The grey line under "RAM data": which file is live and when it was imported. */
const importLine = (imp: ImportInfo) =>
  `RAM's file from ${when(imp.fileGeneratedAt)}, imported ${when(imp.finishedAt ?? imp.startedAt)} (${ago(imp.finishedAt ?? imp.startedAt)}) by ${who(imp.startedBy)}.`;

function ImportNumbers({ imp }: { imp: ImportInfo }) {
  const c = imp.counts ?? {};
  return (
    <>
      <Facts>
        <Fact icon="product" label="Products" value={num(c.products ?? imp.productsTotal)} />
        <Fact icon="package" label="Complete kits" value={num(c.kits)} />
        <Fact icon="list-bulleted" label="Kits with parts listed" value={num(c.kitsWithParts)} />
        <Fact icon="mobile" label="Devices" value={num(c.devices)} />
      </Facts>
      <s-text color="subdued">
        Since the previous import: {num(imp.added)} added, {num(imp.changed)} changed, {num(imp.removed)} removed.
        {imp.warningsCount ? ` ${num(imp.warningsCount)} small data oddities noted.` : ""}
      </s-text>
    </>
  );
}

export function Overview() {
  const data = useApi<OverviewData>("/overview");
  const shop = useApi<ShopResponse>("/shop");
  const readProducts = useReadProducts(data.reload);

  return (
    <s-page heading="Overview">
      {data.status === "outside" && <OutsideAdmin />}
      {data.status === "loading" && <Loading what="Loading the Builder's status…" />}
      {data.status === "error" && <ErrorState message={data.message} onRetry={data.reload} />}

      {data.status === "ready" &&
        (() => {
          const { attention, liveImport, lastImport, matching, lastProductRead } = data.data;
          const liveStatus = liveImport ? (IMPORT_STATUS[liveImport.status] ?? { label: liveImport.status, tone: "neutral" as const }) : null;
          return (
            <>
              {data.data.setup && (
                <SetupCard setup={data.data.setup} readButton={<ReadProductsButton rp={readProducts} />} readMessages={<ReadProductsMessages rp={readProducts} />} />
              )}

              {attention.length > 0 && (
                <s-section heading="Needs attention" subheading={thingsToLookAt(attention.length)}>
                  <s-stack gap="small">
                    {mostUrgentFirst(attention).map((a) => (
                      <AttentionRow key={a.text} item={a} />
                    ))}
                  </s-stack>
                </s-section>
              )}

              <s-section heading="RAM data" subheading={liveImport ? importLine(liveImport) : undefined}>
                {liveStatus && (
                  <s-badge slot="accessory" size="base" color="base" tone={liveStatus.tone}>
                    {liveStatus.label}
                  </s-badge>
                )}
                <s-stack gap="base">
                  {liveImport ? (
                    <ImportNumbers imp={liveImport} />
                  ) : (
                    <s-paragraph>No RAM data is live yet. Run an import below to load RAM's products.</s-paragraph>
                  )}
                  {lastImport && lastImport.id !== liveImport?.id && (
                    <s-banner
                      tone={lastImport.status === "rejected" || lastImport.status === "failed" ? "critical" : "info"}
                      heading={`Last import attempt: ${IMPORT_STATUS[lastImport.status]?.label ?? lastImport.status}, ${when(lastImport.startedAt)}`}
                    >
                      {lastImport.problems.slice(0, 5).map((p) => (
                        <s-paragraph key={p}>{p}</s-paragraph>
                      ))}
                    </s-banner>
                  )}
                  <s-divider />
                  <RunImport onDone={data.reload} />
                </s-stack>
              </s-section>

              <s-section
                heading="Product matching"
                subheading={
                  lastProductRead
                    ? `Products last read from Shopify ${when(lastProductRead.startedAt)} (${ago(lastProductRead.startedAt)}) by ${who(lastProductRead.startedBy)}: ${lastProductRead.status === "completed" ? `${num(lastProductRead.variantsSaved)} products` : lastProductRead.status}.`
                    : "Your store's products haven't been read from Shopify yet."
                }
              >
                <ReadProductsButton rp={readProducts} slot="accessory" />
                <s-stack gap="base">
                  {matching ? (
                    <Facts>
                      <Fact icon="store" label="RAM products in your store" value={num(matching.gpsRamProducts)} />
                      <Fact icon="link" label="Matched to RAM" value={num(matching.matched)} />
                      <Fact icon="product-unavailable" label="No RAM match" value={num(matching.unmatched)} />
                      <Fact icon="check-circle" label="RAM products you sell" value={num(matching.ramSkusCarried)} />
                    </Facts>
                  ) : (
                    <s-paragraph>No products have been matched yet. Read your store's products from Shopify, and make sure RAM data is live.</s-paragraph>
                  )}
                  {!data.data.setup && <ReadProductsMessages rp={readProducts} />}
                </s-stack>
              </s-section>
            </>
          );
        })()}

      {/* A quiet, centred footer line, outside any card (Polaris has no footer component). */}
      {(shop.status === "ready" || shop.status === "error") && (
        <s-box paddingBlock="large" data-store-connection>
          <s-stack alignItems="center">
            {shop.status === "ready" ? (
              <s-text color="subdued">
                Connected to {shop.data.shop.name ?? shop.data.shop.domain} ({shop.data.shop.domain}). Store access {shop.data.token.fresh ? "is working" : "needs renewing"}
                {shop.data.token.refreshable ? " and renews automatically" : ""}.
              </s-text>
            ) : (
              <s-text color="subdued">Store connection: {shop.message}</s-text>
            )}
          </s-stack>
        </s-box>
      )}
    </s-page>
  );
}
