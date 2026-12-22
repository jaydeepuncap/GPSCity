import { useState } from "react";
import { FACTS, lockedQuestions, type FlowPath, type QuestionFlow } from "../../engine/questions/flow";
import { ErrorState, Loading, OutsideAdmin } from "../components/states";
import { when, who } from "../lib/format";
import { useApi } from "../lib/useApi";
import type { QuestionFlowResponse } from "./question-flow/types";

// Admin screen 9 "Question flow" (R14), step 2b: VIEW ONLY. Shows the
// questions shoppers are asked, in order, with what is locked and why.
// Editing comes in step 2c; publishing and history in step 5.

type Tab = "device" | "vehicle" | "component" | "settings";
const TABS: Array<{ id: Tab; label: string }> = [
  { id: "device", label: "Device" },
  { id: "vehicle", label: "Vehicle" },
  { id: "component", label: "Component" },
  { id: "settings", label: "Flow settings" },
];

/** Staff by ID only (decision Q5), with "You" for the viewer. */
const person = (id: string, you: string) => (id === you ? "You" : id === "system" ? "The app (default steps)" : who(id));

function PathView({ path, flow, on }: { path: FlowPath; flow: QuestionFlow; on: boolean | null }) {
  const locks = lockedQuestions(path);
  return (
    <s-section heading={`Questions on the ${path.label.en} path, in the order shoppers see them`}>
      <s-stack gap="base">
        <s-stack direction="inline" gap="small" alignItems="center">
          <s-text>{path.label.en} path:</s-text>
          {on === null ? <s-badge>Not known</s-badge> : <s-badge tone={on ? "success" : undefined}>{on ? "On" : "Off"}</s-badge>}
          <s-link href="/settings">Change this in Settings</s-link>
        </s-stack>
        {on === false && <s-paragraph>Shoppers can't use this path until it's switched on in Settings. You can still prepare its questions here.</s-paragraph>}
        <s-table>
          <s-table-header-row>
            <s-table-header listSlot="kicker">#</s-table-header>
            <s-table-header listSlot="primary">Question</s-table-header>
            <s-table-header>What shoppers read</s-table-header>
            <s-table-header>Shown</s-table-header>
            <s-table-header>Notes</s-table-header>
          </s-table-header-row>
          <s-table-body>
            {path.questions.map((q, i) => {
              const lock = locks.get(q.id);
              const notes = [
                lock ? `Locked: ${lock}` : null,
                q.autoSelect ? "Selected automatically when only one answer is possible." : null,
                q.notSure ? `Offers "${q.notSureLabel?.en ?? "Not sure / show all"}".` : null,
                FACTS[q.uses].list === "long" ? "Long list (sorted, searchable)." : null,
              ].filter(Boolean);
              return (
                <s-table-row key={q.id} data-question={q.id}>
                  <s-table-cell>{i + 1}</s-table-cell>
                  <s-table-cell>
                    {lock ? "🔒 " : ""}
                    {FACTS[q.uses].name}
                  </s-table-cell>
                  <s-table-cell>
                    “{q.title.en}”{q.help ? ` · ${q.help.en}` : ""}
                  </s-table-cell>
                  <s-table-cell>
                    <s-badge tone={q.shown ? "success" : undefined}>{q.shown ? "Shown" : "Hidden"}</s-badge>
                  </s-table-cell>
                  <s-table-cell>{notes.join(" ")}</s-table-cell>
                </s-table-row>
              );
            })}
          </s-table-body>
        </s-table>
      </s-stack>
      {path.id === "component" && (
        <s-section heading="Component types">
          <s-table>
            <s-table-header-row>
              <s-table-header listSlot="primary">Shoppers see</s-table-header>
              <s-table-header>RAM's part types in it</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {flow.componentGroups.map((g) => (
                <s-table-row key={g.id}>
                  <s-table-cell>{g.name.en}</s-table-cell>
                  <s-table-cell>{g.ramLabels.join(", ")}</s-table-cell>
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
        </s-section>
      )}
    </s-section>
  );
}

function FlowSettings({ flow }: { flow: QuestionFlow }) {
  return (
    <s-section heading="Flow settings">
      <s-unordered-list>
        <s-list-item>
          Stop asking when this many kits or fewer are left: <s-text type="strong">{flow.settings.stopAtKits === 0 ? "never stop early" : flow.settings.stopAtKits}</s-text>
        </s-list-item>
        <s-list-item>
          Show kit counts to shoppers: <s-text type="strong">{flow.settings.showCounts ? "On" : "Off"}</s-text>
        </s-list-item>
      </s-unordered-list>
    </s-section>
  );
}

export function QuestionFlow() {
  const data = useApi<QuestionFlowResponse>("/question-flow");
  const settings = useApi<{ builder: { enabledPaths: string[] } }>("/settings");
  const [tab, setTab] = useState<Tab>("device");

  return (
    <s-page inlineSize="large" heading="Question flow">
      {data.status === "outside" && <OutsideAdmin />}
      {data.status === "loading" && <Loading what="Loading the questions…" />}
      {data.status === "error" && <ErrorState message={data.message} onRetry={data.reload} />}
      {data.status === "ready" &&
        (() => {
          const { live, draft, draftProblems, you } = data.data;
          const flow = draft?.flow ?? live.flow;
          const enabled = settings.status === "ready" ? settings.data.builder.enabledPaths : null;
          const path = flow.paths.find((p) => p.id === tab);
          return (
            <>
              <s-paragraph>The questions the Builder asks shoppers, in order. Answers with no kits are never offered, and questions that wouldn't change anything are skipped.</s-paragraph>
              {live.source === "fallback" && (
                <s-banner tone="critical" heading="The saved question list couldn't be read">
                  <s-paragraph>Shoppers are getting the built-in default questions until it can be read again. The details are in the server log.</s-paragraph>
                </s-banner>
              )}
              {draft ? (
                <s-banner tone="info" heading="You're looking at a draft">
                  <s-paragraph>
                    Shoppers still see version {live.version} (published {when(live.publishedAt)} by {person(live.publishedBy, you)}). This draft was last saved {when(draft.updatedAt)} by{" "}
                    {person(draft.updatedBy, you)}.
                  </s-paragraph>
                </s-banner>
              ) : (
                <s-banner tone="success" heading={`Shoppers see version ${live.version}`}>
                  <s-paragraph>
                    Published {when(live.publishedAt)} by {person(live.publishedBy, you)}. There's no draft. Editing comes in the next step; changes will be saved as a draft first, and shoppers only
                    see them after they're published.
                  </s-paragraph>
                </s-banner>
              )}
              {draftProblems.length > 0 && (
                <s-banner tone="warning" heading="A saved draft couldn't be used">
                  <s-paragraph>It breaks these rules, so it's ignored and you're seeing the live list:</s-paragraph>
                  <s-unordered-list>
                    {draftProblems.slice(0, 10).map((p) => (
                      <s-list-item key={p}>{p}</s-list-item>
                    ))}
                  </s-unordered-list>
                </s-banner>
              )}
              <s-stack direction="inline" gap="small">
                {TABS.map((t) => (
                  <s-button key={t.id} variant={t.id === tab ? "primary" : "secondary"} onClick={() => setTab(t.id)} data-tab={t.id}>
                    {t.label}
                  </s-button>
                ))}
              </s-stack>
              {tab === "settings" ? <FlowSettings flow={flow} /> : path ? <PathView path={path} flow={flow} on={enabled ? enabled.includes(path.id) : null} /> : null}
            </>
          );
        })()}
    </s-page>
  );
}
