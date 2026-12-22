import type { DeadEndFinding, DeadEndReport } from "../../../engine/questions/dead-ends";

/** The dead-end check's findings: what blocks publishing first, then what only needs a look. */
export function CheckResults({ report, onGoTo }: { report: DeadEndReport; onGoTo: (path: string, question: string) => void }) {
  const blockers = report.findings.filter((f) => f.level === "blocker");
  const warnings = report.findings.filter((f) => f.level === "warning");
  const screens = report.walks.reduce((n, w) => n + w.screens + w.results, 0);
  const item = (f: DeadEndFinding, i: number) => (
    <s-list-item key={i}>
      <s-stack gap="small-300">
        <s-text>{f.text}</s-text>
        {f.path && f.question && (
          <s-button variant="tertiary" onClick={() => onGoTo(f.path!, f.question!)} data-action="go-to" accessibilityLabel={`Go to it: ${f.text}`}>
            Go to it
          </s-button>
        )}
      </s-stack>
    </s-list-item>
  );
  return (
    <s-stack gap="small" data-check-results>
      {blockers.length > 0 && (
        <s-banner tone="critical" heading={`${blockers.length} problem${blockers.length === 1 ? "" : "s"} must be fixed before publishing`} data-blockers>
          <s-unordered-list>{blockers.slice(0, 20).map(item)}</s-unordered-list>
          {blockers.length > 20 && <s-paragraph>…and {blockers.length - 20} more.</s-paragraph>}
        </s-banner>
      )}
      {warnings.length > 0 && (
        <s-banner tone="warning" heading={`${warnings.length} thing${warnings.length === 1 ? "" : "s"} to look at (publishing isn't blocked)`} data-warnings>
          <s-unordered-list>{warnings.slice(0, 20).map(item)}</s-unordered-list>
          {warnings.length > 20 && <s-paragraph>…and {warnings.length - 20} more.</s-paragraph>}
        </s-banner>
      )}
      {report.findings.length === 0 && (
        <s-banner tone="success" heading="No dead ends found" data-no-findings>
          <s-paragraph>Every answer on every path was tried ({screens.toLocaleString("en-US")} screens and results).</s-paragraph>
        </s-banner>
      )}
    </s-stack>
  );
}
