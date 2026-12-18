import { useEffect, useRef, useState } from "react";
import { ErrorState, Loading } from "../../components/states";
import { apiSend } from "../../lib/api";
import { when, who } from "../../lib/format";
import { useApi } from "../../lib/useApi";
import { LinkForm } from "../matching/LinkForm";
import { FieldEditor } from "../parts/FieldEditor";
import { FIELD_LABEL, roleText, show, SOURCE_LABEL, type FieldName } from "../parts/types";
import { HideForm } from "./HideForm";
import { HistoryList } from "./HistoryList";
import { AVAILABILITY, HOW_LINKED, linkWarnings } from "./labels";
import type { GpsProductDetail, LinkedDetail, RamProductDetail } from "./types";

export type Selection = { kind: "ram"; sku: string } | { kind: "gps"; variantId: string };
type Message = { tone: "success" | "critical"; text: string } | null;

/** How many "used in" kits to list by name (the rest are counted). */
const LIST_USED_IN = 20;

/**
 * The details panel of the Products screen (P.5, approved design): opens below
 * the table when staff press View. Left: the values the Builder uses (RAM's
 * value, the value in use, where it comes from, Edit / Undo with a reason),
 * the kit's parts or the kits that use it. Right: the linked GPS City
 * product(s) with Open in Shopify and Change link, then the history.
 * Hide / Unhide sit at the top. Every change refreshes the panel and the table.
 */
export function ProductPanel({ selection, onClose, onChanged, onOpen }: { selection: Selection; onClose: () => void; onChanged: () => void; onOpen: (s: Selection) => void }) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    ref.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [selection]);
  return (
    <s-box ref={ref}>
      {selection.kind === "ram" ? (
        <RamPanel key={selection.sku} sku={selection.sku} onClose={onClose} onChanged={onChanged} onOpen={onOpen} />
      ) : (
        <GpsPanel key={selection.variantId} variantId={selection.variantId} onClose={onClose} onChanged={onChanged} />
      )}
    </s-box>
  );
}

function RamPanel({ sku, onClose, onChanged, onOpen }: { sku: string; onClose: () => void; onChanged: () => void; onOpen: (s: Selection) => void }) {
  const detail = useApi<{ product: RamProductDetail }>(`/products/ram/${encodeURIComponent(sku)}`);
  const [editing, setEditing] = useState<FieldName | null>(null);
  const [hiding, setHiding] = useState(false);
  const [message, setMessage] = useState<Message>(null);

  if (detail.status === "loading") return <Loading what={`Loading ${sku}…`} />;
  if (detail.status === "error") return <PanelError message={detail.message} onRetry={detail.reload} onClose={onClose} />;
  if (detail.status !== "ready") return null;
  const p = detail.data.product;
  const hides = p.pinsHides.filter((x) => x.action === "hide");
  const pins = p.pinsHides.filter((x) => x.action === "pin");

  const changed = (m: Message) => {
    setMessage(m);
    setEditing(null);
    setHiding(false);
    detail.reload();
    onChanged();
  };
  const fail = (e: Error) => setMessage({ tone: "critical", text: e.message });
  const save = async (field: FieldName, value: unknown, reason: string) => {
    await apiSend("POST", `/parts/${encodeURIComponent(sku)}/corrections`, { field, value, reason });
    changed({ tone: "success", text: `${FIELD_LABEL[field]} corrected. The Builder uses it from now on.` });
  };
  const undo = (field: FieldName, id: string) =>
    apiSend("DELETE", `/parts/${encodeURIComponent(sku)}/corrections/${id}`)
      .then(() => changed({ tone: "success", text: `${FIELD_LABEL[field]}: the correction was undone. RAM's value is used again.` }))
      .catch(fail);
  const unhide = (id: string, device: { make: string; model: string } | null) =>
    apiSend("DELETE", `/rules/pins/${encodeURIComponent(id)}`)
      .then(() => changed({ tone: "success", text: `${sku} is no longer hidden${device ? ` for the ${device.make} ${device.model}` : ""}.` }))
      .catch(fail);

  const typeText = p.isKit ? "Complete kit" : roleText(p.roles);
  return (
    <s-section heading={`${p.title} (${p.sku})`}>
      <s-stack gap="base">
        <s-stack direction="inline" gap="small" alignItems="center">
          <s-badge>{typeText}</s-badge>
          {p.isLegacy && <s-badge tone="warning">Legacy</s-badge>}
          <s-badge tone={p.soldByGpsCity ? "success" : "neutral"}>{p.soldByGpsCity ? "Sold by GPS City" : "Not sold by GPS City"}</s-badge>
          {hides.length > 0 && <s-badge tone="neutral">Hidden from Builder</s-badge>}
          <s-button
            onClick={() => {
              setMessage(null);
              setHiding((h) => !h);
            }}
          >
            {hiding ? "Cancel hiding" : hides.length ? "Hide for another device" : "Hide from Builder"}
          </s-button>
          <s-button variant="tertiary" onClick={onClose}>
            Close
          </s-button>
        </s-stack>

        {message && (
          <s-banner tone={message.tone}>
            <s-paragraph>{message.text}</s-paragraph>
          </s-banner>
        )}
        {hides.map((h) => (
          <s-banner key={h.id} tone="info" heading={h.device ? `Hidden from the Builder for the ${h.device.make} ${h.device.model}` : "Hidden from the Builder everywhere"}>
            <s-paragraph>
              {p.isKit ? "Shoppers and the Kit tester won't see this kit." : "Shoppers and the Kit tester won't see this part, or any kit or combination that uses it."} RAM's nightly update won't bring it back.
              {h.reason ? ` Reason: ${h.reason}.` : ""} {who(h.by)}, {when(h.at)}.
            </s-paragraph>
            <s-button slot="secondary-actions" onClick={() => unhide(h.id, h.device)}>
              Unhide{h.device ? ` for the ${h.device.make} ${h.device.model}` : ""}
            </s-button>
          </s-banner>
        ))}
        {pins.length > 0 && (
          <s-text color="subdued">
            Pinned:{" "}
            {pins.map((x) => `position ${x.position ?? 1}${x.device ? ` for the ${x.device.make} ${x.device.model}` : " everywhere"}`).join("; ")}. Pins are changed on Rules and ranking.
          </s-text>
        )}
        {hiding && <HideForm sku={sku} onDone={(text) => changed({ tone: "success", text })} onCancel={() => setHiding(false)} />}

        <s-query-container>
          <s-grid gridTemplateColumns="@container (inline-size > 860px) 3fr 2fr, 1fr" gap="large">
            {/* Left half */}
            <s-stack gap="base">
              <s-heading>Values the Builder uses</s-heading>
              <s-text color="subdued">
                RAM's mounting method: {p.mountMethods.join(", ") || "not given"}
                {p.armLength ? ` · Arm length: ${p.armLength}` : ""}
              </s-text>
              {p.ignoredCorrections.length > 0 && (
                <s-banner tone="warning" heading="Some corrections couldn't be applied">
                  {p.ignoredCorrections.map((x) => (
                    <s-paragraph key={x.id}>{x.reason}</s-paragraph>
                  ))}
                </s-banner>
              )}
              <s-table>
                <s-table-header-row>
                  <s-table-header listSlot="primary">What</s-table-header>
                  <s-table-header listSlot="labeled">RAM says</s-table-header>
                  <s-table-header listSlot="labeled">In use</s-table-header>
                  <s-table-header listSlot="inline">Comes from</s-table-header>
                  <s-table-header />
                </s-table-header-row>
                <s-table-body>
                  {p.fields.map((f) => (
                    <s-table-row key={f.field}>
                      <s-table-cell>{FIELD_LABEL[f.field as FieldName]}</s-table-cell>
                      <s-table-cell>{show(f.field as FieldName, f.ram)}</s-table-cell>
                      <s-table-cell>{show(f.field as FieldName, f.inUse)}</s-table-cell>
                      <s-table-cell>
                        <s-badge tone={f.source === "correction" ? "info" : "neutral"}>{SOURCE_LABEL[f.source as keyof typeof SOURCE_LABEL] ?? f.source}</s-badge>
                      </s-table-cell>
                      <s-table-cell>
                        <s-stack direction="inline" gap="small-300">
                          <s-button
                            variant="tertiary"
                            accessibilityLabel={`Edit ${FIELD_LABEL[f.field as FieldName].toLowerCase()}`}
                            onClick={() => {
                              setMessage(null);
                              setEditing(f.field as FieldName);
                            }}
                          >
                            Edit
                          </s-button>
                          {f.correctionId && (
                            <s-button
                              variant="tertiary"
                              tone="critical"
                              accessibilityLabel={`Undo ${FIELD_LABEL[f.field as FieldName].toLowerCase()} correction`}
                              onClick={() => undo(f.field as FieldName, f.correctionId!)}
                            >
                              Undo
                            </s-button>
                          )}
                        </s-stack>
                      </s-table-cell>
                    </s-table-row>
                  ))}
                </s-table-body>
              </s-table>
              {editing && (
                <FieldEditor
                  key={editing}
                  field={editing}
                  current={p.fields.find((f) => f.field === editing)!.inUse}
                  onSave={(value, reason) => save(editing, value, reason)}
                  onCancel={() => setEditing(null)}
                />
              )}

              {p.parts.length > 0 && (
                <>
                  <s-heading>Parts in this kit</s-heading>
                  <s-unordered-list>
                    {p.parts.map((x) => (
                      <s-list-item key={x.sku}>
                        {roleText(x.roles)}: {x.sku}
                        {x.title ? `, ${x.title}` : ""}{" "}
                        {x.inRamData ? (
                          <s-button variant="tertiary" onClick={() => onOpen({ kind: "ram", sku: x.sku })}>
                            View {x.sku}
                          </s-button>
                        ) : (
                          "(not in RAM's data)"
                        )}
                      </s-list-item>
                    ))}
                  </s-unordered-list>
                </>
              )}
              {!p.isKit && (
                <>
                  <s-heading>
                    Listed as a part of {p.usedInCount.toLocaleString("en-US")} RAM product{p.usedInCount === 1 ? "" : "s"}
                  </s-heading>
                  {p.usedIn.length > 0 && (
                    <s-unordered-list>
                      {p.usedIn.slice(0, LIST_USED_IN).map((k) => (
                        <s-list-item key={k.sku}>
                          {k.sku}, {k.title}{" "}
                          <s-button variant="tertiary" onClick={() => onOpen({ kind: "ram", sku: k.sku })}>
                            View {k.sku}
                          </s-button>
                        </s-list-item>
                      ))}
                      {p.usedInCount > LIST_USED_IN && <s-list-item>…and {(p.usedInCount - LIST_USED_IN).toLocaleString("en-US")} more</s-list-item>}
                    </s-unordered-list>
                  )}
                </>
              )}
            </s-stack>

            {/* Right half */}
            <s-stack gap="base">
              <s-heading>GPS City product (Shopify)</s-heading>
              {p.gpsCity.length === 0 ? (
                <s-paragraph color="subdued">
                  Not sold by GPS City. To link a GPS City product to {p.sku}, find it under the filter "GPS City, no RAM match" and use Change link there.
                </s-paragraph>
              ) : (
                p.gpsCity.map((g) => <GpsCard key={g.variantId} g={g} ramSku={p.sku} onChanged={(text) => changed({ tone: "success", text })} />)
              )}
              <s-heading>History</s-heading>
              <HistoryList key={`${p.history.lines[0]?.id ?? "none"}`} initial={p.history} query={{ ramSku: p.sku }} />
            </s-stack>
          </s-grid>
        </s-query-container>
      </s-stack>
    </s-section>
  );
}

function GpsPanel({ variantId, onClose, onChanged }: { variantId: string; onClose: () => void; onChanged: () => void }) {
  const detail = useApi<GpsProductDetail>(`/products/gps/${encodeURIComponent(variantId)}`);
  const [message, setMessage] = useState<Message>(null);
  if (detail.status === "loading") return <Loading what="Loading the GPS City product…" />;
  if (detail.status === "error" && message?.tone === "success") {
    // After "Change link" to a RAM SKU it is no longer a GPS City-only product, so it isn't found here any more.
    return (
      <s-banner tone="success" heading="Link changed">
        <s-paragraph>{message.text} It now appears with its RAM product: search for it to see it there.</s-paragraph>
        <s-button slot="secondary-actions" onClick={onClose}>
          Close
        </s-button>
      </s-banner>
    );
  }
  if (detail.status === "error") return <PanelError message={detail.message} onRetry={detail.reload} onClose={onClose} />;
  if (detail.status !== "ready") return null;
  const { product: g, history } = detail.data;
  return (
    <s-section heading={`${g.title ?? g.handle} (GPS City only)`}>
      <s-stack gap="base">
        <s-stack direction="inline" gap="small" alignItems="center">
          <s-badge tone="info">No RAM match</s-badge>
          <s-button variant="tertiary" onClick={onClose}>
            Close
          </s-button>
        </s-stack>
        {message && (
          <s-banner tone={message.tone}>
            <s-paragraph>{message.text}</s-paragraph>
          </s-banner>
        )}
        <s-paragraph color="subdued">This GPS City product has no RAM data, so there are no values to correct. Use Change link if it is really a RAM product.</s-paragraph>
        <s-query-container>
          <s-grid gridTemplateColumns="@container (inline-size > 860px) 1fr 1fr, 1fr" gap="large">
            <s-stack gap="base">
              <s-heading>GPS City product (Shopify)</s-heading>
              <GpsCard
                g={g}
                ramSku={null}
                onChanged={(text) => {
                  setMessage({ tone: "success", text });
                  onChanged();
                  detail.reload();
                }}
              />
            </s-stack>
            <s-stack gap="base">
              <s-heading>History</s-heading>
              <HistoryList key={`${history.lines[0]?.id ?? "none"}`} initial={history} query={{ variantId }} />
            </s-stack>
          </s-grid>
        </s-query-container>
      </s-stack>
    </s-section>
  );
}

/** A product that couldn't be loaded (e.g. an old link to a product no longer in RAM's data): the reason, Try again and Close. */
function PanelError({ message, onRetry, onClose }: { message: string; onRetry: () => void; onClose: () => void }) {
  return (
    <s-stack gap="small">
      <ErrorState message={message} onRetry={onRetry} />
      <s-stack direction="inline">
        <s-button onClick={onClose}>Close</s-button>
      </s-stack>
    </s-stack>
  );
}

/** One linked GPS City product: what it is, how it was linked, Open in Shopify and Change link. */
function GpsCard({ g, ramSku, onChanged }: { g: LinkedDetail; ramSku: string | null; onChanged: (message: string) => void }) {
  const [changing, setChanging] = useState(false);
  const warnings = linkWarnings([g]);
  const avail = g.availability ? AVAILABILITY[g.availability.trim().toLowerCase() as keyof typeof AVAILABILITY] : null;
  const how = g.manual ? `chosen by staff (${who(g.manual.by)}, ${when(g.manual.at)}${g.manual.reason ? `: ${g.manual.reason}` : ""})` : g.method ? HOW_LINKED[g.method] ?? g.method : null;
  return (
    <s-box padding="base" border="base" borderRadius="base">
      <s-stack gap="small">
        <s-text type="strong">{g.title ?? g.handle}</s-text>
        <s-text color="subdued">{[g.gpsSku ? `GPS City SKU ${g.gpsSku}` : null, g.mpn ? `MPN ${g.mpn}` : null, g.barcode ? `Barcode ${g.barcode}` : null].filter(Boolean).join(" · ") || "No SKU, MPN or barcode"}</s-text>
        <s-stack direction="inline" gap="small-300">
          {g.status && <s-badge tone={g.status.toUpperCase() === "ACTIVE" ? "success" : "neutral"}>{g.status.charAt(0).toUpperCase() + g.status.slice(1).toLowerCase()}</s-badge>}
          {avail && <s-badge tone={avail.tone}>{avail.label}</s-badge>}
          {g.availableForSale === false && <s-badge tone="warning">Out of stock</s-badge>}
        </s-stack>
        {how && <s-text color="subdued">Linked {how}.</s-text>}
        {warnings.map((w) => (
          <s-badge key={w} tone="warning">
            {w}
          </s-badge>
        ))}
        <s-text color="subdued">Read from Shopify {when(g.readAt)}.</s-text>
        <s-stack direction="inline" gap="small">
          {g.numericId ? (
            // Shopify App Home v2.0 Navigation docs: shopify://admin/products/<id>, target _top.
            <s-button href={`shopify://admin/products/${g.numericId}`} target="_top">
              Open in Shopify
            </s-button>
          ) : (
            <s-text color="subdued">Can't open in Shopify: this test product came from the spreadsheet file and has no Shopify number.</s-text>
          )}
          <s-button onClick={() => setChanging((c) => !c)}>{changing ? "Cancel" : "Change link"}</s-button>
        </s-stack>
        {changing && (
          <LinkForm
            row={{ ...g, ramSku }}
            onDone={(text) => {
              setChanging(false);
              onChanged(text);
            }}
            onCancel={() => setChanging(false)}
          />
        )}
      </s-stack>
    </s-box>
  );
}
