import { useEffect, useRef, useState } from "react";
import { Select } from "../../components/Select";
import { ErrorState, Loading } from "../../components/states";
import { apiSend } from "../../lib/api";
import { num } from "../../lib/format";
import { Switch } from "../../components/Switch";
import { useApi } from "../../lib/useApi";
import { Compare } from "./Compare";
import { OtherOptions } from "./OtherOptions";
import { SOURCE_LABEL, type ChosenAnswer, type Screen, type StepResponse, type TrailStep } from "./types";

// Kit tester "Question by question" (R11): the shopper's questions one at a
// time, from the published question list, with the counts and the reason for
// every question that was skipped or answered automatically.

const PATHS = [
  { value: "device", label: "Device" },
  { value: "vehicle", label: "Vehicle" },
  { value: "component", label: "Component" },
];
/** Longer answer lists are shown as a drop-down instead of buttons. */
const MAX_BUTTONS = 12;
const OPTION_LABELS = ["Best Option", "Option 2", "Option 3"];

const OUTCOME: Record<TrailStep["outcome"], string> = {
  asked: "Asked",
  automatic: "Answered automatically",
  skipped: "Skipped",
  hidden: "Hidden by staff",
  not_reached: "Not reached",
};

export const plural = (n: number, one: string) => `${num(n)} ${one}${n === 1 ? "" : "s"}`;

/** The shopper's own answers that lead to a screen (automatic answers aren't sent). */
const chosenFor = (s: Screen): ChosenAnswer[] => s.breadcrumb.filter((c) => !c.automatic).map((c) => ({ question: c.question, option: c.option }));

export function Breadcrumb({ s }: { s: Screen }) {
  if (!s.breadcrumb.length) return <s-text color="subdued">No answers yet.</s-text>;
  return (
    <s-stack direction="inline" gap="small-200" alignItems="center">
      {s.breadcrumb.map((c, i) => (
        <s-badge key={`${c.question}-${i}`} tone={c.automatic ? "info" : undefined}>
          {c.questionTitle}: {c.label}
          {c.automatic ? " (automatic)" : ""}
        </s-badge>
      ))}
    </s-stack>
  );
}

function Trail({ s }: { s: Screen }) {
  return (
    <s-section heading="Why each question was asked, skipped or answered automatically">
      <s-table>
        <s-table-header-row>
          <s-table-header listSlot="primary">Question</s-table-header>
          <s-table-header>What happened</s-table-header>
          <s-table-header>Answer</s-table-header>
          <s-table-header>Why</s-table-header>
        </s-table-header-row>
        <s-table-body>
          {s.trail.map((t) => (
            <s-table-row key={t.question}>
              <s-table-cell>{t.title}</s-table-cell>
              <s-table-cell>
                <s-badge tone={t.outcome === "asked" ? "success" : t.outcome === "automatic" ? "info" : undefined}>{OUTCOME[t.outcome]}</s-badge>
              </s-table-cell>
              <s-table-cell>{t.answer ?? "—"}</s-table-cell>
              <s-table-cell>{t.reason ?? (t.kitsBefore !== undefined ? `${plural(t.kitsBefore, "kit")} before this question.` : "—")}</s-table-cell>
            </s-table-row>
          ))}
        </s-table-body>
      </s-table>
    </s-section>
  );
}

function Results({ r }: { r: StepResponse }) {
  if (r.parts) {
    return (
      <s-section heading={`Parts the shopper would see (${num(r.parts.length)})`}>
        <s-table>
          <s-table-header-row>
            <s-table-header listSlot="primary">Part</s-table-header>
            <s-table-header>Type</s-table-header>
            <s-table-header>Size</s-table-header>
            <s-table-header>Length</s-table-header>
          </s-table-header-row>
          <s-table-body>
            {r.parts.map((p) => (
              <s-table-row key={p.sku}>
                <s-table-cell>
                  {p.sku}, {p.title}
                </s-table-cell>
                <s-table-cell>{p.partTypes.join(", ") || "—"}</s-table-cell>
                <s-table-cell>{p.ballSize ?? "—"}</s-table-cell>
                <s-table-cell>{p.armLength ?? "—"}</s-table-cell>
              </s-table-row>
            ))}
          </s-table-body>
        </s-table>
      </s-section>
    );
  }
  if (!r.results) return null;
  return (
    <>
      <s-section heading={`Kits the shopper would see, best first (${num(r.results.ranked.length)})`}>
        <s-table>
          <s-table-header-row>
            <s-table-header listSlot="primary">Kit</s-table-header>
            <s-table-header>Shown as</s-table-header>
            <s-table-header>How it's sold</s-table-header>
          </s-table-header-row>
          <s-table-body>
            {r.results.ranked.map((k, i) => (
              <s-table-row key={k.sku}>
                <s-table-cell>
                  <span style={{ whiteSpace: "nowrap" }}>
                    {k.sku}, {k.title}
                  </span>
                </s-table-cell>
                <s-table-cell>{OPTION_LABELS[i] ? <s-badge tone={i === 0 ? "success" : "info"}>{OPTION_LABELS[i]}</s-badge> : "In the full list"}</s-table-cell>
                <s-table-cell>
                  <span style={{ whiteSpace: "nowrap" }}>
                    {SOURCE_LABEL[k.source]}
                    {k.labels.length ? ` · ${k.labels.join(", ")}` : ""}
                  </span>
                </s-table-cell>
              </s-table-row>
            ))}
          </s-table-body>
        </s-table>
      </s-section>
      {r.results.duplicates.length > 0 && (
        <s-section heading={`Near-duplicates folded into another kit (${num(r.results.duplicates.length)})`}>
          <s-unordered-list>
            {r.results.duplicates.map((d) => (
              <s-list-item key={d.sku}>
                {d.sku}, {d.title}: {d.why}
              </s-list-item>
            ))}
          </s-unordered-list>
        </s-section>
      )}
    </>
  );
}

export function Question({ s, onAnswer }: { s: Extract<Screen, { status: "question" }>; onAnswer: (option: string) => void }) {
  const q = s.question;
  const [picked, setPicked] = useState("");
  useEffect(() => setPicked(""), [q.id]);
  const label = (o: { label: string; kits: number }) => `${o.label} (${plural(o.kits, s.path === "component" ? "part" : "kit")})`;
  return (
    <s-stack gap="base">
      <s-heading>{q.title}</s-heading>
      {q.help && <s-text color="subdued">{q.help}</s-text>}
      {q.options.length <= MAX_BUTTONS ? (
        <s-stack direction="inline" gap="small">
          {q.options.map((o) => (
            <s-button key={o.id} onClick={() => onAnswer(o.id)} data-option={o.id}>
              {label(o)}
            </s-button>
          ))}
        </s-stack>
      ) : (
        <s-stack direction="inline" gap="small" alignItems="end">
          <Select
            label={`${num(q.options.length)} answers`}
            value={picked}
            onChange={setPicked}
            options={[{ value: "", label: "Choose an answer" }, ...q.options.map((o) => ({ value: o.id, label: label(o) }))]}
          />
          <s-button variant="primary" onClick={() => picked && onAnswer(picked)} disabled={!picked || undefined}>
            Choose
          </s-button>
        </s-stack>
      )}
    </s-stack>
  );
}

export function QuestionByQuestion({ startCompare = false }: { startCompare?: boolean }) {
  const [path, setPath] = useState("device");
  // Draft vs live (admin screen 9): only when a draft is saved.
  const flows = useApi<{ draft: { revision: number } | null }>("/question-flow");
  const hasDraft = flows.status === "ready" && !!flows.data.draft;
  const [compareOn, setCompare] = useState(startCompare);
  const compare = compareOn && hasDraft;
  const [market, setMarket] = useState<"US" | "CA">("US");
  const [chosen, setChosen] = useState<ChosenAnswer[]>([]);
  const [state, setState] = useState<{ kind: "loading" } | { kind: "ready"; r: StepResponse } | { kind: "error"; message: string }>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const latest = useRef(0);

  useEffect(() => {
    if (compare) return; // the comparison asks for itself
    const id = ++latest.current;
    setState({ kind: "loading" });
    apiSend<StepResponse>("POST", "/tester/step", { path, market, chosen }, 60_000)
      .then((r) => id === latest.current && setState({ kind: "ready", r }))
      .catch((e: Error) => id === latest.current && setState({ kind: "error", message: e.message }));
  }, [path, market, chosen, attempt, compare]);

  const restart = () => setChosen([]);
  const r = state.kind === "ready" ? state.r : null;
  const step = r?.step;
  const screen: Screen | null = step ? (step.status === "error" ? step.screen : step) : null;

  return (
    <>
      <s-section heading="Question by question">
        <s-stack gap="base">
          {/* Approved, Kit tester step 3: grey intro, path and market in one box, the comparison as a switch. */}
          <s-text color="subdued">
            Answer the questions the way a shopper would. Each answer shows how many kits it leads to. Answers with no kits are never offered, and questions that wouldn't change
            anything are skipped.
          </s-text>
          <s-box padding="base" border="base" borderRadius="large" data-form-box="path">
          <s-grid gridTemplateColumns="1fr 1fr" gap="base">
            <Select
              label="Path"
              value={path}
              options={PATHS}
              onChange={(v) => {
                setPath(v);
                setChosen([]);
              }}
            />
            <Select
              label="Shopper's market"
              value={market}
              options={[
                { value: "US", label: "United States" },
                { value: "CA", label: "Canada" },
              ]}
              onChange={(v) => {
                setMarket(v === "CA" ? "CA" : "US");
                setChosen([]);
              }}
            />
          </s-grid>
          </s-box>
          {hasDraft && (
            <s-box padding="base" border="base" borderRadius="large" data-form-box="compare">
              <s-stack gap="small-200">
                <Switch label="Compare with the draft" checked={compareOn} onChange={setCompare} />
                <s-text color="subdued">Try the same answers on the published questions and on the saved draft, side by side. Shoppers only see the published questions.</s-text>
              </s-stack>
            </s-box>
          )}
          {compareOn && flows.status === "ready" && !hasDraft && <s-text color="subdued">There's no saved draft to compare with, so only the published questions are shown.</s-text>}
          {r && !compare && (
            <s-text color="subdued">
              Question list version {r.flow.version}
              {r.flow.source === "fallback" ? " (the saved list couldn't be read, so the built-in list is used)" : ""} · took {num(r.tookMs)} ms
            </s-text>
          )}
          {r?.factsNotes.map((n) => (
            <s-banner key={n} tone="info">
              <s-paragraph>{n}</s-paragraph>
            </s-banner>
          ))}
        </s-stack>
      </s-section>

      {compare && <Compare key={`${path}|${market}`} path={path} market={market} />}
      {!compare && state.kind === "loading" && <Loading what="Working out the next question…" />}
      {!compare && state.kind === "error" && <ErrorState message={state.message} onRetry={() => setAttempt((n) => n + 1)} />}

      {!compare && step?.status === "error" && (
        <s-section>
          {step.code === "path_not_available" ? (
            <s-banner tone="info" heading={`The ${PATHS.find((p) => p.value === path)?.label ?? path} path is switched off`}>
              <s-paragraph>Shoppers can't use it until it's switched on in Settings, so the tester shows what they would get: "{step.message}"</s-paragraph>
            </s-banner>
          ) : (
            <s-banner tone="warning" heading="These answers no longer work">
              <s-paragraph>{step.message}</s-paragraph>
              {step.screen && (
                <s-button slot="secondary-actions" onClick={() => setChosen(chosenFor(step.screen!))}>
                  Go to the last screen that works
                </s-button>
              )}
              <s-button slot="secondary-actions" onClick={restart}>
                Start over
              </s-button>
            </s-banner>
          )}
        </s-section>
      )}

      {!compare && step && step.status !== "error" && screen && (
        <s-section data-step-card>
          <s-stack gap="base">
            <s-grid gridTemplateColumns="1fr auto" gap="base" alignItems="center">
              <s-heading>{step.status === "question" ? `${plural(screen.kitsLeft, screen.path === "component" ? "part" : "kit")} left` : "Finished"}</s-heading>
              <s-stack direction="inline" gap="small">
                <s-button onClick={() => step.back && setChosen(step.back)} disabled={!step.back || undefined} data-action="back">
                  Back
                </s-button>
                <s-button onClick={restart} disabled={!chosen.length || undefined} data-action="restart">
                  Start over
                </s-button>
              </s-stack>
            </s-grid>
            <Breadcrumb s={screen} />
            {step.status === "question" ? (
              <Question s={step} onAnswer={(option) => setChosen([...chosen, { question: step.question.id, option }])} />
            ) : (
              <s-banner tone="success" heading={`${plural(step.kitsLeft, step.path === "component" ? "part" : "kit")} left`}>
                <s-paragraph>{step.reason}</s-paragraph>
              </s-banner>
            )}
          </s-stack>
        </s-section>
      )}

      {!compare && r && step?.status === "results" && <Results r={r} />}
      {!compare && r && step?.status === "results" && r.results && r.results.ranked.length > 0 && <OtherOptions r={r} />}
      {!compare && screen && step?.status !== "error" && <Trail s={screen} />}
    </>
  );
}
