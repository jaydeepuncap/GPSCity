import { useEffect, useState } from "react";
import { Checkbox } from "../components/Checkbox";
import { Select } from "../components/Select";
import { ErrorState, Loading, OutsideAdmin } from "../components/states";
import { apiSend, showSaveBar } from "../lib/api";
import { num } from "../lib/format";
import { useApi } from "../lib/useApi";
import { PinsSection } from "./rules/PinsSection";
import type { PreviewResponse, RulesResponse } from "./rules/types";
import { TesterForm } from "./tester/TesterForm";
import type { Answers, Choices } from "./tester/types";

type RuleState = Record<RulesResponse["rules"][number]["id"], boolean>;

const SAVE_BAR_ID = "rules-save-bar";

/** What each ranking step does, in plain words (the step ids come from engine/types.ts RankCriterion). */
const STEP_HELP: Record<string, string> = {
  pinned: "Kits staff pinned (in \u201cPin or hide a kit\u201d below) come first, in their pinned position.",
  source: "A boxed RAM kit beats the same kit bought as separate parts, which beats a kit the Builder puts together.",
  in_stock: "Options GPS City can ship now come first, then unknown stock, then out of stock. For parts, every part must be in stock.",
  ram_best_fit: "Kits RAM marks as the best fit for the shopper's device come first.",
  lower_price: "Cheaper first, using GPS City's price in the shopper's market (US or Canada). For parts, their prices are added up.",
};

/** Rules and ranking (R10): connection rules, ranking order, pins/hides; preview before saving. */
export function Rules() {
  const data = useApi<RulesResponse>("/rules");
  const choices = useApi<Choices>("/tester/choices");
  const [rules, setRules] = useState<RuleState | null>(null);
  const [ranking, setRanking] = useState<string[] | null>(null);
  const [addStep, setAddStep] = useState("");
  const [preview, setPreview] = useState<{ kind: "idle" } | { kind: "running" } | { kind: "done"; r: PreviewResponse } | { kind: "error"; message: string }>({ kind: "idle" });
  const [saveState, setSaveState] = useState<{ kind: "idle" } | { kind: "saving" } | { kind: "error"; message: string }>({ kind: "idle" });
  const [message, setMessage] = useState<string | null>(null);

  // Unsaved changes? (worked out before the early returns, so the save-bar hooks always run)
  const saved = data.status === "ready" ? data.data : null;
  const dirty =
    !!saved &&
    !!rules &&
    !!ranking &&
    (JSON.stringify(rules) !== JSON.stringify(Object.fromEntries(saved.rules.map((r) => [r.id, r.on]))) ||
      JSON.stringify(ranking) !== JSON.stringify(saved.ranking.map((r) => r.id)));
  // Shopify's save bar while there are unsaved changes (Save Bar API, App Home v2.0).
  const [hasBar, setHasBar] = useState(true);
  useEffect(() => {
    setHasBar(showSaveBar(SAVE_BAR_ID, dirty));
  }, [dirty]);
  useEffect(() => () => void showSaveBar(SAVE_BAR_ID, false), []);

  // Start from the saved values whenever they (re)load.
  useEffect(() => {
    if (data.status !== "ready") return;
    setRules(Object.fromEntries(data.data.rules.map((r) => [r.id, r.on])) as RuleState);
    setRanking(data.data.ranking.map((r) => r.id));
  }, [data.status === "ready" ? data.data : null]); // eslint-disable-line react-hooks/exhaustive-deps

  if (data.status === "outside") return <s-page inlineSize="large" heading="Rules and ranking"><OutsideAdmin /></s-page>;
  if (data.status === "loading" || !rules || !ranking) {
    return (
      <s-page inlineSize="large" heading="Rules and ranking">
        {data.status === "error" ? <ErrorState message={data.message} onRetry={data.reload} /> : <Loading what="Loading rules and ranking…" />}
      </s-page>
    );
  }
  if (data.status === "error") return <s-page inlineSize="large" heading="Rules and ranking"><ErrorState message={data.message} onRetry={data.reload} /></s-page>;

  const d = data.data;
  const label = (id: string) => d.rankingSteps.find((s) => s.id === id)?.label ?? id;
  const missing = d.rankingSteps.filter((s) => !ranking.includes(s.id));

  const move = (i: number, by: -1 | 1) => {
    const next = [...ranking];
    [next[i], next[i + by]] = [next[i + by], next[i]];
    setRanking(next);
  };
  const runPreview = (answers?: Answers) => {
    setPreview({ kind: "running" });
    apiSend<PreviewResponse>("POST", "/rules/preview", { rules, ranking, ...(answers ? { answers } : {}) }, 120_000)
      .then((r) => setPreview({ kind: "done", r }))
      .catch((e: Error) => setPreview({ kind: "error", message: e.message }));
  };
  const discard = () => {
    setRules(Object.fromEntries(d.rules.map((r) => [r.id, r.on])) as RuleState);
    setRanking(d.ranking.map((r) => r.id));
    setAddStep("");
    setPreview({ kind: "idle" });
    setSaveState({ kind: "idle" });
  };
  const save = () => {
    if (!dirty || saveState.kind === "saving") return;
    setSaveState({ kind: "saving" });
    apiSend("PUT", "/rules", { rules, ranking })
      .then(() => {
        setSaveState({ kind: "idle" });
        setMessage("Saved. The Builder uses these rules and this ranking from now on.");
        setPreview({ kind: "idle" });
        data.reload();
      })
      .catch((e: Error) => setSaveState({ kind: "error", message: e.message }));
  };

  return (
    <s-page inlineSize="large" heading="Rules and ranking">
      <ui-save-bar id={SAVE_BAR_ID}>
        {/* "variant" is App Bridge's attribute on the save bar's button (Save Bar API docs). */}
        <button {...{ variant: "primary" }} onClick={save} disabled={saveState.kind === "saving"}>
          Save
        </button>
        <button onClick={discard}>Discard</button>
      </ui-save-bar>

      <s-stack gap="base">
        <s-banner tone="info" heading="How this page works" data-how>
          <s-paragraph>1. Change the rules (section 1) or the ranking order (section 2).</s-paragraph>
          <s-paragraph>2. Check the effect before saving (section 3).</s-paragraph>
          <s-paragraph>3. Save, or Discard to go back. Nothing reaches the Builder until you save.</s-paragraph>
          <s-paragraph>Pins and hides (at the bottom) are different: each one is saved straight away.</s-paragraph>
        </s-banner>
        {message && (
          <s-banner tone="success">
            <s-paragraph>{message}</s-paragraph>
          </s-banner>
        )}
        {!hasBar && dirty && (
          <s-banner tone="warning" heading="Unsaved changes" data-unsaved>
            <s-paragraph>Check them in section 3, then save. Discard goes back to the saved rules and order.</s-paragraph>
            <s-button slot="secondary-actions" variant="primary" onClick={save} loading={saveState.kind === "saving" || undefined} data-action="save">
              Save rules and ranking
            </s-button>
            <s-button slot="secondary-actions" onClick={discard} data-action="discard">
              Discard
            </s-button>
          </s-banner>
        )}
        {saveState.kind === "error" && <ErrorState message={saveState.message} />}
      </s-stack>

      <s-section heading="1. How parts connect">
        <s-stack gap="base">
          <s-paragraph>RAM's data doesn't say which parts connect, so the Builder uses these rules. Switching one off never hides RAM's own kits; it only changes which kits the Builder can assemble and how joins are explained.</s-paragraph>
          {d.rules.map((r) => (
            <Checkbox key={r.id} label={r.label} details={r.description} checked={rules[r.id]} onChange={(on) => setRules({ ...rules, [r.id]: on })} />
          ))}
        </s-stack>
      </s-section>

      <s-section heading="2. Ranking order">
        <s-stack gap="base">
          <s-paragraph>
            The Builder sorts every option that fits by step 1; when two options tie, step 2 decides, and so on. Shoppers see the top 3. {d.rankingNote}
          </s-paragraph>
          <s-table data-ranking>
            <s-table-header-row>
              <s-table-header listSlot="kicker">#</s-table-header>
              <s-table-header listSlot="primary">Step</s-table-header>
              <s-table-header listSlot="inline">What it does</s-table-header>
              <s-table-header listSlot="labeled">Change the order</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {ranking.map((id, i) => (
                <s-table-row key={id} data-step={id}>
                  <s-table-cell>{i + 1}</s-table-cell>
                  <s-table-cell>
                    <s-text type="strong">{label(id)}</s-text>
                  </s-table-cell>
                  <s-table-cell>
                    <div style={{ whiteSpace: "normal", minInlineSize: 220 }}>
                      <s-text color="subdued">{STEP_HELP[id] ?? ""}</s-text>
                    </div>
                  </s-table-cell>
                  <s-table-cell>
                    <s-stack direction="inline" gap="small-200">
                      <s-button variant="tertiary" accessibilityLabel={`Move up: ${label(id)}`} disabled={i === 0 || undefined} onClick={() => move(i, -1)}>
                        Move up
                      </s-button>
                      <s-button variant="tertiary" accessibilityLabel={`Move down: ${label(id)}`} disabled={i === ranking.length - 1 || undefined} onClick={() => move(i, 1)}>
                        Move down
                      </s-button>
                      <s-button
                        variant="tertiary"
                        tone="critical"
                        accessibilityLabel={`Remove: ${label(id)}`}
                        disabled={ranking.length === 1 || undefined}
                        onClick={() => setRanking(ranking.filter((x) => x !== id))}
                      >
                        Remove
                      </s-button>
                    </s-stack>
                  </s-table-cell>
                </s-table-row>
              ))}
              <s-table-row data-step="sku">
                <s-table-cell>{ranking.length + 1}</s-table-cell>
                <s-table-cell>
                  <s-text type="strong">RAM SKU, A to Z</s-text>
                </s-table-cell>
                <s-table-cell>
                  <div style={{ whiteSpace: "normal", minInlineSize: 220 }}>
                    <s-text color="subdued">If everything else is equal, the RAM SKU decides, so the same answers always give the same order.</s-text>
                  </div>
                </s-table-cell>
                <s-table-cell>
                  <s-text color="subdued">Always last</s-text>
                </s-table-cell>
              </s-table-row>
            </s-table-body>
          </s-table>
          {missing.length > 0 && (
            <s-stack direction="inline" gap="base" alignItems="end">
              <Select label="Add a removed step back (it goes in at the bottom)" value={addStep} onChange={setAddStep} options={[{ value: "", label: "Choose a step…" }, ...missing.map((m) => ({ value: m.id, label: m.label }))]} />
              <s-button
                disabled={!addStep || undefined}
                onClick={() => {
                  setRanking([...ranking, addStep]);
                  setAddStep("");
                }}
              >
                Add step
              </s-button>
            </s-stack>
          )}
        </s-stack>
      </s-section>

      <s-section heading="3. Check before saving">
        <s-stack gap="base">
          <s-paragraph>
            {dirty
              ? "You have unsaved changes. Check what they would change: the Builder's top 3 is worked out with the saved settings and with your changes, and compared."
              : "No unsaved changes. Change something in section 1 or 2 first, then check it here."}
          </s-paragraph>
          <s-stack direction="inline" gap="base">
            <s-button onClick={() => runPreview()} disabled={preview.kind === "running" || undefined} data-action="preview-20">
              Quick check: the 20 devices with the most kits
            </s-button>
          </s-stack>
          {preview.kind === "running" && <s-paragraph>Comparing results… this takes a few seconds.</s-paragraph>}
          {preview.kind === "error" && <ErrorState message={preview.message} />}
          {preview.kind === "done" && (
            <s-banner tone={preview.r.sample.changed || preview.r.single?.changed ? "warning" : "info"} heading="Check result">
              {preview.r.single && (
                <s-paragraph>
                  For your answers, the top 3 {preview.r.single.changed ? "would change" : "stay the same"}: {preview.r.single.before.map((x) => x.sku).join(", ") || "none"} →{" "}
                  {preview.r.single.after.map((x) => x.sku).join(", ") || "none"}.
                </s-paragraph>
              )}
              <s-paragraph>
                Of the {num(preview.r.sample.devicesChecked)} devices with the most kits, {num(preview.r.sample.changed)} would get a different top 3.
              </s-paragraph>
              {preview.r.sample.changes.map((ch) => (
                <s-paragraph key={ch.device}>
                  {ch.device}: {ch.before.join(", ") || "none"} → {ch.after.join(", ") || "none"}
                </s-paragraph>
              ))}
            </s-banner>
          )}
        </s-stack>
      </s-section>

      {choices.status === "ready" && choices.data.liveImportId && (
        <TesterForm choices={choices.data} running={preview.kind === "running"} onRun={runPreview} buttonLabel="Check these answers" heading="3b. Check one shopper's question (the result shows in section 3)" />
      )}

      <PinsSection
        pins={d.pins}
        onChanged={(m) => {
          setMessage(m);
          data.reload();
        }}
      />
    </s-page>
  );
}
