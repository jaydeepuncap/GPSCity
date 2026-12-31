import { useState } from "react";
import { useSearchParams } from "react-router";
import { ErrorState, Loading, OutsideAdmin } from "../components/states";
import { UnderlineTabs } from "../components/UnderlineTabs";
import { apiSend } from "../lib/api";
import { useApi } from "../lib/useApi";
import { QuestionByQuestion } from "./tester/QuestionByQuestion";
import { TesterForm } from "./tester/TesterForm";
import { TesterResults } from "./tester/TesterResults";
import type { Answers, Choices, RunResult } from "./tester/types";

/** Kit tester (R11): enter a shopper's answers, see the options, reasons and rejections. */
export function Tester() {
  const choices = useApi<Choices>("/tester/choices");
  // "Preview in Kit tester" on the Question flow screen opens ?view=questions&compare=1.
  const [params] = useSearchParams();
  const [view, setView] = useState<"form" | "questions">(params.get("view") === "questions" ? "questions" : "form");
  const [run, setRun] = useState<{ kind: "idle" } | { kind: "running" } | { kind: "done"; result: RunResult } | { kind: "error"; message: string }>({ kind: "idle" });

  const onRun = (answers: Answers) => {
    setRun({ kind: "running" });
    apiSend<RunResult>("POST", "/tester/run", answers, 60_000)
      .then((result) => setRun({ kind: "done", result }))
      .catch((e: Error) => setRun({ kind: "error", message: e.message }));
  };

  return (
    <s-page inlineSize="large" heading="Kit tester">
      {choices.status === "outside" && <OutsideAdmin />}
      {choices.status === "loading" && <Loading what="Loading RAM's devices, vehicles and locations…" />}
      {choices.status === "error" && <ErrorState message={choices.message} onRetry={choices.reload} />}
      {choices.status === "ready" && !choices.data.liveImportId && (
        <s-section>
          <s-paragraph>RAM's product data hasn't been imported yet, so there's nothing to test. Run an import from the Overview page first.</s-paragraph>
          <s-button href="/">Open Overview</s-button>
        </s-section>
      )}
      {choices.status === "ready" && choices.data.liveImportId && (
        <>
          {/* "How to test" as underline tabs in one card, like Products and Question flow (approved, Kit tester step 1). */}
          <s-section padding="none" accessibilityLabel="How to test">
            <UnderlineTabs
              tabs={[
                { id: "form" as const, label: "All answers at once" },
                { id: "questions" as const, label: "Question by question (as a shopper)" },
              ]}
              selected={view}
              onSelect={setView}
            />
            {view === "form" && (
              <s-box padding="base">
                <s-text color="subdued">
                  Try any set of shopper answers against today's RAM data and your store's products. Assembled kits are shown here even while they're switched off for shoppers.
                </s-text>
              </s-box>
            )}
          </s-section>
          {view === "questions" ? (
            <QuestionByQuestion startCompare={params.get("compare") === "1"} />
          ) : (
            <>
              <TesterForm choices={choices.data} running={run.kind === "running"} onRun={onRun} />
              {run.kind === "running" && <Loading what="Testing these answers…" />}
              {run.kind === "error" && <ErrorState message={run.message} />}
              {run.kind === "done" && <TesterResults r={run.result} />}
            </>
          )}
        </>
      )}
    </s-page>
  );
}
