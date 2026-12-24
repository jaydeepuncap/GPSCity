import { useEffect, useRef, useState } from "react";
import { ErrorState, Loading } from "../../components/states";
import { apiSend } from "../../lib/api";
import { num } from "../../lib/format";
import { Breadcrumb, Question, plural } from "./QuestionByQuestion";
import type { Screen, StepResponse } from "./types";

// Kit tester, Question by question, "Compare with the draft" (admin screen 9,
// step 5d): the same answers on the published questions and on the saved
// draft, side by side. Each list takes an answer when it asks that question,
// in its own order.

const OPTION_LABELS = ["Best Option", "Option 2", "Option 3"];

interface Given {
  question: string;
  title: string;
  option: string;
  label: string;
}

const screenOf = (r: StepResponse): Screen | null => (r.step.status === "error" ? r.step.screen : r.step);

/** One plain line about how the two lists differ at this point. */
export function difference(live: StepResponse, draft: StepResponse): string {
  const l = live.step;
  const d = draft.step;
  if (l.status === "error" || d.status === "error") return "";
  const unit = (s: Screen) => (s.path === "component" ? "part" : "kit");
  if (l.status === "question" && d.status === "question") {
    if (l.question.id !== d.question.id) return `The draft asks "${d.question.title}" here; the live list asks "${l.question.title}".`;
    const opts = (s: typeof l) => JSON.stringify(s.question.options.map((o) => [o.id, o.label, o.kits]));
    if (opts(l) !== opts(d) || l.question.title !== d.question.title) return `Both ask the same question here, but the wording or answers differ.`;
    return "Both lists ask the same question here, with the same answers.";
  }
  if (l.status === "results" && d.status === "question") return `The live list has finished with ${plural(l.kitsLeft, unit(l))}; the draft still asks "${d.question.title}".`;
  if (l.status === "question" && d.status === "results") return `The draft has finished with ${plural(d.kitsLeft, unit(d))}; the live list still asks "${l.question.title}".`;
  if (l.status === "results" && d.status === "results") {
    const a = new Set(l.kitSkus);
    const b = new Set(d.kitSkus);
    const onlyLive = [...a].filter((x) => !b.has(x));
    const onlyDraft = [...b].filter((x) => !a.has(x));
    if (!onlyLive.length && !onlyDraft.length) return `Both lists end with the same ${plural(a.size, unit(l))}.`;
    const part = (xs: string[]) => xs.slice(0, 5).join(", ") + (xs.length > 5 ? ` and ${xs.length - 5} more` : "");
    return [
      `The live list ends with ${plural(a.size, unit(l))}, the draft with ${plural(b.size, unit(d))}.`,
      onlyDraft.length ? `Only in the draft: ${part(onlyDraft)}.` : "",
      onlyLive.length ? `Only in the live list: ${part(onlyLive)}.` : "",
    ]
      .filter(Boolean)
      .join(" ");
  }
  return "";
}

function Column({ name, listName, r, given, onAnswer }: { name: string; listName: string; r: StepResponse; given: Given[]; onAnswer: (g: Given) => void }) {
  const step = r.step;
  const screen = screenOf(r);
  const labelOf = (question: string, option: string) => given.find((g) => g.question === question && g.option === option);
  const missed = r.notOffered ? labelOf(r.notOffered.question, r.notOffered.option) : null;
  const unused = (r.unused ?? []).map((q) => given.find((g) => g.question === q)?.title ?? q);
  return (
    <s-section heading={name} data-column={listName}>
      <s-stack gap="base">
        {step.status === "error" ? (
          <s-banner tone="info" heading="These answers can't be used here">
            <s-paragraph>{step.message}</s-paragraph>
          </s-banner>
        ) : (
          screen && <Breadcrumb s={screen} />
        )}
        {r.notOffered && (
          <s-banner tone="warning" data-not-offered>
            <s-paragraph>
              Not offered in the {listName}: "{r.notOffered.title}: {missed?.label ?? r.notOffered.option}".
            </s-paragraph>
          </s-banner>
        )}
        {unused.length > 0 && (
          <s-text color="subdued" data-unused>
            Not asked in the {listName}: {unused.map((t) => `"${t}"`).join(", ")}.
          </s-text>
        )}
        {step.status === "question" && !r.notOffered && (
          <Question
            s={step}
            onAnswer={(option) => {
              const o = step.question.options.find((x) => x.id === option);
              onAnswer({ question: step.question.id, title: step.question.title, option, label: o?.label ?? option });
            }}
          />
        )}
        {step.status === "question" && r.notOffered && <s-text color="subdued">Go Back to choose an answer this list offers.</s-text>}
        {step.status === "results" && (
          <s-stack gap="small">
            <s-banner tone="success" heading={`${plural(step.kitsLeft, step.path === "component" ? "part" : "kit")} left`}>
              <s-paragraph>{step.reason}</s-paragraph>
            </s-banner>
            {r.results && (
              <s-unordered-list>
                {r.results.ranked.slice(0, 10).map((k, i) => (
                  <s-list-item key={k.sku}>
                    {OPTION_LABELS[i] ? `${OPTION_LABELS[i]}: ` : ""}
                    {k.sku}, {k.title}
                  </s-list-item>
                ))}
              </s-unordered-list>
            )}
            {r.results && r.results.ranked.length > 10 && <s-text color="subdued">…and {num(r.results.ranked.length - 10)} more in the full list.</s-text>}
            {r.parts && <s-text>{plural(r.parts.length, "part")} would be shown.</s-text>}
          </s-stack>
        )}
      </s-stack>
    </s-section>
  );
}

export function Compare({ path, market }: { path: string; market: "US" | "CA" }) {
  const [given, setGiven] = useState<Given[]>([]);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{ kind: "loading" } | { kind: "ready"; live: StepResponse; draft: StepResponse } | { kind: "error"; message: string }>({ kind: "loading" });
  const latest = useRef(0);

  useEffect(() => {
    const id = ++latest.current;
    setState({ kind: "loading" });
    const byQuestion = Object.fromEntries(given.map((g) => [g.question, g.option]));
    Promise.all([
      apiSend<StepResponse>("POST", "/tester/step", { path, market, byQuestion }, 60_000),
      apiSend<StepResponse>("POST", "/tester/step", { path, market, byQuestion, flow: "draft" }, 60_000),
    ])
      .then(([live, draft]) => id === latest.current && setState({ kind: "ready", live, draft }))
      .catch((e: Error) => id === latest.current && setState({ kind: "error", message: e.message }));
  }, [path, market, given, attempt]);

  const answer = (g: Given) => setGiven((prev) => [...prev.filter((x) => x.question !== g.question), g]);
  return (
    <>
      {state.kind === "loading" && <Loading what="Trying the answers on both lists…" />}
      {state.kind === "error" && <ErrorState message={state.message} onRetry={() => setAttempt((n) => n + 1)} />}
      {state.kind === "ready" && (
        <>
          <s-section data-compare>
            {/* Back and Start over at the top right, like the question card (approved, Kit tester step 3). */}
            <s-grid gridTemplateColumns="1fr auto" gap="base" alignItems="center">
              <s-paragraph data-difference>{difference(state.live, state.draft)}</s-paragraph>
              <s-stack direction="inline" gap="small">
                <s-button onClick={() => setGiven((prev) => prev.slice(0, -1))} disabled={!given.length || undefined} data-action="compare-back">
                  Back
                </s-button>
                <s-button onClick={() => setGiven([])} disabled={!given.length || undefined} data-action="compare-restart">
                  Start over
                </s-button>
              </s-stack>
            </s-grid>
          </s-section>
          <s-grid gridTemplateColumns="1fr 1fr" gap="base">
            <Column name={`Live (version ${state.live.flow.version})`} listName="live list" r={state.live} given={given} onAnswer={answer} />
            <Column name={`Draft (revision ${state.draft.flow.revision})`} listName="draft" r={state.draft} given={given} onAnswer={answer} />
          </s-grid>
        </>
      )}
    </>
  );
}
