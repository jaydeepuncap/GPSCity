import { useEffect, useState } from "react";
import { Checkbox } from "../components/Checkbox";
import { Select } from "../components/Select";
import { ErrorState, Loading, OutsideAdmin } from "../components/states";
import { apiSend } from "../lib/api";
import { num } from "../lib/format";
import { useApi } from "../lib/useApi";
import { PinsSection } from "./rules/PinsSection";
import type { PreviewResponse, RulesResponse } from "./rules/types";
import { TesterForm } from "./tester/TesterForm";
import type { Answers, Choices } from "./tester/types";

type RuleState = Record<RulesResponse["rules"][number]["id"], boolean>;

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
  const savedRules = Object.fromEntries(d.rules.map((r) => [r.id, r.on]));
  const savedRanking = d.ranking.map((r) => r.id);
  const dirty = JSON.stringify(rules) !== JSON.stringify(savedRules) || JSON.stringify(ranking) !== JSON.stringify(savedRanking);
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
  const save = () => {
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
      {message && (
        <s-banner tone="success">
          <s-paragraph>{message}</s-paragraph>
        </s-banner>
      )}

      <s-section heading="How parts connect">
        <s-stack gap="base">
          <s-paragraph>RAM's data doesn't say which parts connect, so the Builder uses these rules. Switching one off never hides RAM's own kits; it only changes which kits the Builder can assemble and how joins are explained.</s-paragraph>
          {d.rules.map((r) => (
            <Checkbox key={r.id} label={r.label} details={r.description} checked={rules[r.id]} onChange={(on) => setRules({ ...rules, [r.id]: on })} />
          ))}
        </s-stack>
      </s-section>

      <s-section heading="Ranking order">
        <s-stack gap="base">
          <s-paragraph>{d.rankingNote}</s-paragraph>
          <s-unordered-list>
            {ranking.map((id, i) => (
              <s-list-item key={id}>
                {i + 1}. {label(id)}{" "}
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
              </s-list-item>
            ))}
            <s-list-item>{ranking.length + 1}. RAM SKU, alphabetically (always last, so results never shuffle)</s-list-item>
          </s-unordered-list>
          {missing.length > 0 && (
            <s-stack direction="inline" gap="base" alignItems="end">
              <Select label="Add a step" value={addStep} onChange={setAddStep} options={[{ value: "", label: "Choose a step…" }, ...missing.map((m) => ({ value: m.id, label: m.label }))]} />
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

      <s-section heading="Preview, then save">
        <s-stack gap="base">
          <s-paragraph>
            {dirty ? "You have unsaved changes. Preview them first: the Builder's results are compared before and after, and nothing is saved until you press Save." : "No unsaved changes."}
          </s-paragraph>
          <s-stack direction="inline" gap="base">
            <s-button onClick={() => runPreview()} disabled={preview.kind === "running" || undefined}>
              Preview on the 20 devices with the most kits
            </s-button>
            <s-button variant="primary" onClick={save} disabled={!dirty || saveState.kind === "saving" || undefined}>
              Save rules and ranking
            </s-button>
          </s-stack>
          {saveState.kind === "error" && <ErrorState message={saveState.message} />}
          {preview.kind === "running" && <s-paragraph>Comparing results… this takes a few seconds.</s-paragraph>}
          {preview.kind === "error" && <ErrorState message={preview.message} />}
          {preview.kind === "done" && (
            <s-banner tone={preview.r.sample.changed || preview.r.single?.changed ? "warning" : "info"} heading="Preview">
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
        <TesterForm choices={choices.data} running={preview.kind === "running"} onRun={runPreview} buttonLabel="Preview for these answers" heading="Preview for one shopper's answers" />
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
