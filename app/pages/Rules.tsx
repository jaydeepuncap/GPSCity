import { useEffect, useRef, useState } from "react";
import { Switch } from "../components/Switch";
import { ErrorState, Loading, OutsideAdmin } from "../components/states";
import Modal from "../components/ui/modal";
import { apiSend, showSaveBar } from "../lib/api";
import { num } from "../lib/format";
import { hideModal, showModal } from "../lib/modal";
import { useApi } from "../lib/useApi";
import { PinsSection } from "./rules/PinsSection";
import { PreviewTable } from "./rules/PreviewResult";
import { RankingCard } from "./rules/RankingCard";
import type { PreviewResponse, RulesResponse } from "./rules/types";
import { TesterForm } from "./tester/TesterForm";
import type { Answers, Choices } from "./tester/types";

type RuleState = Record<RulesResponse["rules"][number]["id"], boolean>;

const SAVE_BAR_ID = "rules-save-bar";
const QUESTION_ID = "check-one-question";

/** What each ranking step does, in plain words (the step ids come from engine/types.ts RankCriterion). */
const STEP_HELP: Record<string, string> = {
  pinned: "Kits staff pinned (in \u201cPins and hides\u201d below) come first, in their pinned position.",
  source: "A boxed RAM kit beats the same kit bought as separate parts, which beats a kit the Builder puts together.",
  in_stock: "Options your store can ship now come first, then unknown stock, then out of stock. For parts, every part must be in stock.",
  ram_best_fit: "Kits RAM marks as the best fit for the shopper's device come first.",
  lower_price: "Cheaper first, using your store's price in the shopper's market (US or Canada). For parts, their prices are added up.",
};

/**
 * Rules and ranking (R10): connection rules, ranking order, pins/hides; preview before saving.
 * Layout (approved, step 1): a grey line instead of the "How this page works" box, no section
 * numbers, one bordered box with a switch per rule, and the Ranking order card (rules/RankingCard).
 */
export function Rules() {
  const data = useApi<RulesResponse>("/rules");
  const choices = useApi<Choices>("/tester/choices");
  const [rules, setRules] = useState<RuleState | null>(null);
  const [ranking, setRanking] = useState<string[] | null>(null);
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
        {/* One grey line instead of the old "How this page works" box (approved). */}
        <s-paragraph color="subdued" data-how>
          Changes to rules and ranking reach the Builder only when you save. Pins and hides save straight away.
        </s-paragraph>
        {message && (
          <s-banner tone="success">
            <s-paragraph>{message}</s-paragraph>
          </s-banner>
        )}
        {!hasBar && dirty && (
          <s-banner tone="warning" heading="Unsaved changes" data-unsaved>
            <s-paragraph>Check them in "Check before saving", then save. Discard goes back to the saved rules and order.</s-paragraph>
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

      <s-section heading="How parts connect">
        <s-stack gap="base">
          <s-paragraph color="subdued">RAM's data doesn't say which parts connect, so the Builder uses these rules. Switching one off never hides RAM's own kits; it only changes which kits the Builder can assemble and how joins are explained.</s-paragraph>
          {/* One bordered box per rule: its switch, then what it does (approved). */}
          {d.rules.map((r) => (
            <s-box key={r.id} padding="base" border="base" borderRadius="large" data-rule={r.id}>
              <s-stack gap="small-200">
                <Switch label={r.label} checked={rules[r.id]} onChange={(on) => setRules({ ...rules, [r.id]: on })} />
                {r.description && <s-text color="subdued">{r.description}</s-text>}
              </s-stack>
            </s-box>
          ))}
        </s-stack>
      </s-section>

      <RankingCard ranking={ranking} steps={d.rankingSteps} help={STEP_HELP} note={d.rankingNote} onChange={setRanking} />

      <s-section heading="Check before saving">
        <s-stack gap="base">
          <s-paragraph>
            {dirty
              ? "You have unsaved changes. Check what they would change: the Builder's top 3 is worked out with the saved settings and with your changes, and compared."
              : "No unsaved changes. Change a rule or the ranking order first, then check it here."}
          </s-paragraph>
          {/* Two ways to check (approved, step 3); the latest result shows under them, in this card. */}
          <s-stack direction="inline" gap="base">
            <s-button onClick={() => runPreview("quick")} disabled={running || undefined} loading={(running && !!result("quick")) || undefined} data-action="preview-20">
              Quick check: the 20 devices with the most kits
            </s-button>
            {choices.status !== "ready" || choices.data.liveImportId ? (
              <s-button
                onClick={() => showModal(QUESTION_ID)}
                disabled={running || choices.status !== "ready" || undefined}
                loading={choices.status === "loading" || (running && !!result("single")) || undefined}
                data-action="open-question"
              >
                Check one shopper's question
              </s-button>
            ) : null}
          </s-stack>
          {choices.status === "error" && <s-text color="subdued">The shopper's questions couldn't load: {choices.message}</s-text>}
          <CheckResult result={result("quick") ?? result("single")} current={current} />
        </s-stack>
      </s-section>

      {choices.status === "ready" && choices.data.liveImportId && (
        <Modal id={QUESTION_ID} heading="Check one shopper's question" data-dialog="Check one shopper's question">
          <TesterForm
            choices={choices.data}
            running={running}
            inModal
            onRun={(a) => {
              hideModal(QUESTION_ID);
              runPreview("single", a);
            }}
            buttonLabel="Check these answers"
          />
          <s-button slot="secondary-actions" onClick={() => hideModal(QUESTION_ID)}>
            Cancel
          </s-button>
        </Modal>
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
