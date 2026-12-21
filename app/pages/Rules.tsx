import { useEffect, useRef, useState } from "react";
import { Checkbox } from "../components/Checkbox";
import { Select } from "../components/Select";
import { ErrorState, Loading, OutsideAdmin } from "../components/states";
import { apiSend, showSaveBar } from "../lib/api";
import { num } from "../lib/format";
import { useApi } from "../lib/useApi";
import { PinsSection } from "./rules/PinsSection";
import { PreviewTable } from "./rules/PreviewResult";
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
  // A check's result, kept with what it checked: "quick" (20 devices) shows in section 3,
  // "single" (one shopper's answers) under section 3b. `checked` = the settings it compared.
  const [preview, setPreview] = useState<
    | { kind: "idle" }
    | { kind: "running"; source: CheckSource }
    | { kind: "done"; source: CheckSource; r: PreviewResponse; checked: string; asked: string }
    | { kind: "error"; source: CheckSource; message: string }
  >({ kind: "idle" });
  // Reset the form to the saved values on the next load (first load, after Save).
  // Not after a pin or hide: unsaved rule/ranking changes are kept then.
  const resetOnLoad = useRef(true);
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

  // Start from the saved values on the first load and after Save.
  useEffect(() => {
    if (data.status !== "ready" || !resetOnLoad.current) return;
    resetOnLoad.current = false;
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
  const current = JSON.stringify({ rules, ranking });
  const runPreview = (source: CheckSource, answers?: Answers) => {
    setPreview({ kind: "running", source });
    const body = { rules, ranking, ...(answers ? { answers, sample: false } : {}) };
    apiSend<PreviewResponse>("POST", "/rules/preview", body, 120_000)
      .then((r) => setPreview({ kind: "done", source, r, checked: current, asked: answers ? describeAnswers(answers) : "" }))
      .catch((e: Error) => setPreview({ kind: "error", source, message: e.message }));
  };
  const running = preview.kind === "running";
  const result = (source: CheckSource) => (preview.kind !== "idle" && preview.source === source ? preview : null);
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
        resetOnLoad.current = true;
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
            <s-button onClick={() => runPreview("quick")} disabled={running || undefined} loading={(running && !!result("quick")) || undefined} data-action="preview-20">
              Quick check: the 20 devices with the most kits
            </s-button>
          </s-stack>
          <CheckResult result={result("quick")} current={current} />
        </s-stack>
      </s-section>

      {choices.status === "ready" && choices.data.liveImportId && (
        <TesterForm choices={choices.data} running={running} onRun={(a) => runPreview("single", a)} buttonLabel="Check these answers" heading="3b. Check one shopper's question" />
      )}
      {result("single") && (
        <s-section heading="Result for these answers" data-single-result>
          <CheckResult result={result("single")} current={current} />
        </s-section>
      )}

      <PinsSection
        pins={d.pins}
        onChanged={(m) => {
          // A pin or hide is saved straight away. Reload it, but keep any unsaved rule or
          // ranking changes (resetOnLoad stays false); earlier check results are now out of date.
          setMessage(m);
          setPreview({ kind: "idle" });
          data.reload();
        }}
      />
    </s-page>
  );
}

type CheckSource = "quick" | "single";
type CheckState =
  | { kind: "running"; source: CheckSource }
  | { kind: "done"; source: CheckSource; r: PreviewResponse; checked: string; asked: string }
  | { kind: "error"; source: CheckSource; message: string };

/** The shopper's answers in words, for the one-question check's table. */
function describeAnswers(a: Answers): string {
  const what = a.device
    ? `${a.device.make} ${a.device.model}`
    : a.vehicle
      ? `${a.vehicle.year} ${a.vehicle.make} ${a.vehicle.model}${a.deviceType ? `, ${a.deviceType}` : ""}`
      : (a.deviceType ?? "Any device");
  const parts = [what, a.market === "CA" ? "Canada" : "US"];
  if (a.location) parts.push(a.location.spot ? `${a.location.area} › ${a.location.spot}` : a.location.area);
  if (a.drillingOk !== undefined) parts.push(a.drillingOk ? "drilling OK" : "no drilling");
  return parts.join(" · ");
}

/** A check's result, right under the button that ran it. */
function CheckResult({ result, current }: { result: CheckState | null; current: string }) {
  if (!result) return null;
  if (result.kind === "running") return <s-paragraph>Comparing results… this takes a few seconds.</s-paragraph>;
  if (result.kind === "error") return <ErrorState message={result.message} />;
  const stale = result.checked !== current && (
    <s-banner tone="warning" heading="Out of date" data-stale>
      <s-paragraph>You changed something after this check. Run it again to see the effect of your latest changes.</s-paragraph>
    </s-banner>
  );
  const { single, sample } = result.r;
  if (single) {
    return (
      <s-stack gap="base" data-result="single">
        {stale}
        <s-banner tone={single.changed ? "warning" : "success"} heading={single.changed ? "The top 3 would change" : "The top 3 stays the same"}>
          <s-paragraph>{single.changed ? "Badges show what moves. Nothing is saved until you press Save." : "Your changes don't affect this question."}</s-paragraph>
        </s-banner>
        <PreviewTable nameHeading="Shopper's question" rows={[{ name: result.asked, before: single.before, after: single.after }]} />
      </s-stack>
    );
  }
  if (!sample) return null;
  return (
    <s-stack gap="base" data-result="quick">
      {stale}
      <s-banner
        tone={sample.changed ? "warning" : "success"}
        heading={sample.changed ? `${num(sample.changed)} of ${num(sample.devicesChecked)} devices would get a different top 3` : `None of the ${num(sample.devicesChecked)} devices would change`}
      >
        <s-paragraph>
          {sample.changed
            ? "Only the devices that change are listed. Badges show what moves. Nothing is saved until you press Save."
            : "Your changes don't affect the top 3 for the devices with the most kits."}
        </s-paragraph>
      </s-banner>
      {sample.changed > 0 && <PreviewTable nameHeading="Device" rows={sample.changes.map((c) => ({ name: c.device, before: c.beforeTop, after: c.afterTop }))} />}
    </s-stack>
  );
}
