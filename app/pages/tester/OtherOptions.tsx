import { useEffect, useState } from "react";
import { Select } from "../../components/Select";
import { ErrorState } from "../../components/states";
import { apiSend } from "../../lib/api";
import { num } from "../../lib/format";
import { roleText, type OptionsResponse, type StepResponse } from "./types";

// Kit tester: preview "See other options" (P9) for one part of a result kit.
// Same rules as the storefront (engine/swap.ts). Staff can always preview;
// shoppers see them only while Settings → "See other options" is on.

const SWAPPABLE = ["holder", "plate", "arm", "base"];
const stock = (v: boolean | null) => (v === true ? "In stock" : v === false ? "Out of stock" : "Not known");

type State = { kind: "idle" } | { kind: "loading" } | { kind: "error"; message: string } | { kind: "done"; data: OptionsResponse };

export function OtherOptions({ r }: { r: StepResponse }) {
  const kits = r.results?.ranked ?? [];
  const [kitSku, setKitSku] = useState(kits[0]?.sku ?? "");
  const kit = kits.find((k) => k.sku === kitSku) ?? kits[0];
  const parts = (kit?.parts ?? []).filter((p) => p.roles.some((x) => SWAPPABLE.includes(x)));
  const [partSku, setPartSku] = useState(parts[0]?.sku ?? "");
  const [state, setState] = useState<State>({ kind: "idle" });

  // A new result list or kit: start again.
  useEffect(() => setKitSku(kits[0]?.sku ?? ""), [r]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    setPartSku(parts[0]?.sku ?? "");
    setState({ kind: "idle" });
  }, [kit?.sku]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!kit) return null;
  const show = () => {
    setState({ kind: "loading" });
    const { path, market } = r.request;
    apiSend<OptionsResponse>("POST", "/tester/options", { path, market, chosen: r.chosen ?? r.request.chosen, kit: kit.sku, part: partSku })
      .then((data) => setState({ kind: "done", data }))
      .catch((e: Error) => setState({ kind: "error", message: e.message }));
  };

  return (
    <s-section heading="See other options (preview)">
      <s-stack gap="base">
        <s-paragraph>
          Swap one part of a kit for another part GPS City sells that still connects. Every join must be proven by a connection rule; pole kits can't be changed.
        </s-paragraph>
        <s-stack direction="inline" gap="base">
          <Select label="Kit" value={kit.sku} options={kits.map((k, i) => ({ value: k.sku, label: `${i + 1}. ${k.sku}` }))} onChange={setKitSku} />
          {parts.length > 0 && (
            <Select
              label="Part to swap"
              value={partSku}
              options={parts.map((p) => ({ value: p.sku, label: `${roleText(p.roles, kit.facts.isPoleKit)}: ${p.sku}` }))}
              onChange={(v) => {
                setPartSku(v);
                setState({ kind: "idle" });
              }}
            />
          )}
        </s-stack>
        {parts.length === 0 ? (
          <s-text color="subdued">This kit has no part that can be swapped.</s-text>
        ) : (
          <s-button onClick={show} loading={state.kind === "loading" || undefined} data-action="other-options">
            Show other options
          </s-button>
        )}
        {state.kind === "error" && <ErrorState message={state.message} onRetry={show} />}
        {state.kind === "done" && <OptionsResult data={state.data} />}
      </s-stack>
    </s-section>
  );
}

function OptionsResult({ data }: { data: OptionsResponse }) {
  if (!data.available) {
    return (
      <s-banner tone="info" heading="Other options aren't available" data-options-result="off">
        <s-paragraph>{data.message}</s-paragraph>
      </s-banner>
    );
  }
  return (
    <s-stack gap="base" data-options-result="on">
      {!data.shoppersSeeThem && (
        <s-banner tone="info">
          <s-paragraph>Preview only: shoppers don't see other options until “Let shoppers swap a part” is switched on in Settings.</s-paragraph>
        </s-banner>
      )}
      {data.refused ? (
        <s-banner tone="warning" heading="No other options for this part">
          <s-paragraph>{data.refused.text}</s-paragraph>
        </s-banner>
      ) : data.options.length === 0 ? (
        <s-text color="subdued">No other part GPS City sells is proven to fit in place of {data.replaces}.</s-text>
      ) : (
        <>
          <s-text>
            {num(data.found)} part{data.found === 1 ? "" : "s"} fit in place of {data.replaces}
            {data.found > data.options.length ? `; the first ${num(data.options.length)} are shown, as shoppers would see them` : ", in the order shoppers would see them"}.
          </s-text>
          <s-table>
            <s-table-header-row>
              <s-table-header listSlot="primary">Part</s-table-header>
              <s-table-header>Stock</s-table-header>
              <s-table-header listSlot="inline">Why it fits</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {data.options.map((o) => (
                <s-table-row key={o.sku}>
                  <s-table-cell>
                    {o.sku}, {o.title}
                    {o.labels.length ? ` · ${o.labels.join(", ")}` : ""}
                  </s-table-cell>
                  <s-table-cell>{stock(o.facts.inStock)}</s-table-cell>
                  <s-table-cell>
                    <s-unordered-list>
                      {o.reasons.map((x, i) => (
                        <s-list-item key={`${x.rule}-${i}`}>{x.text}</s-list-item>
                      ))}
                    </s-unordered-list>
                  </s-table-cell>
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
        </>
      )}
    </s-stack>
  );
}
