import { ChoiceList } from "../../components/ChoiceList";
import { Select } from "../../components/Select";
import { ErrorState, Loading } from "../../components/states";
import Modal from "../../components/ui/modal";
import { ruleOf, type ConditionPart, type FlowPath, type FlowQuestion, type QuestionFlow } from "../../../engine/questions/flow";
import { useApi } from "../../lib/useApi";
import { FieldBox } from "../product/ChipField";
import type { AnswersResponse } from "./types";
import { MAX_LINES, MAX_PARTS, answerChoices, applyForm, blankPart, formText, isChosen, isComplete, sourcesFor, withTicks, type AskForm, type Mode } from "./when-to-ask";

// Question flow: the "When to ask" pop-up of one question (approved mock-up,
// 1 Jan 2027). Always ask / Skip when… / Ask only when… / Hidden. Choices stay
// in the pop-up until Done, and on the page until Save draft.

export const WHEN_ID = "when-to-ask";

/** The revision makes the answers load again after every save. */
const answersPath = (pathId: string, questionId: string, revision: number) => `/question-flow/answers?path=${encodeURIComponent(pathId)}&question=${encodeURIComponent(questionId)}&market=US&r=${revision}`;

export function WhenToAsk({
  flow,
  path,
  q,
  form,
  revision,
  onForm,
  onDone,
  onClose,
  onHide,
}: {
  flow: QuestionFlow;
  path: FlowPath | undefined;
  q: FlowQuestion | undefined;
  form: AskForm | null;
  /** The saved draft's revision */
  revision: number;
  onForm: (f: AskForm) => void;
  /** The page's list with this choice */
  onDone: (f: QuestionFlow) => void;
  onClose: () => void;
  onHide: () => void;
}) {
  const ready = path && q && form ? { path, q, form } : null;
  const complete = ready ? isComplete(ready.form) : false;
  const result = ready && complete ? applyForm(flow, ready.path.id, ready.q.id, ready.form) : null;
  const ok = !!result && !result.why;
  return (
    <Modal id={WHEN_ID} size="large" heading={q ? `When to ask: ${ruleOf(q).name}` : "When to ask"} onHide={onHide} data-dialog="When to ask">
      {ready && (
        <s-stack gap="base" data-when={ready.q.id}>
          <FormBody flow={flow} path={ready.path} q={ready.q} form={ready.form} revision={revision} onForm={onForm} />
          {ready.q.uses === "drilling" && ready.form.mode !== "always" && (
            <s-banner tone="warning" data-drilling-note>
              <s-paragraph>Shoppers who aren't asked may be shown kits that need drilling.</s-paragraph>
            </s-banner>
          )}
          {result?.why ? (
            <s-banner tone="critical" heading="This can't be used" data-when-problem>
              <s-paragraph>{result.why}</s-paragraph>
            </s-banner>
          ) : (
            <s-banner tone="info" data-when-text>
              <s-paragraph>{complete ? formText(flow, ready.path, ready.q, ready.form) : "Choose at least one answer in every case."}</s-paragraph>
            </s-banner>
          )}
          <s-text color="subdued">Changes stay on this page until you click Save draft. Shoppers only see them after they're published.</s-text>
        </s-stack>
      )}
      <s-button slot="primary-action" variant="primary" onClick={() => ok && onDone(result!.flow)} disabled={!ok || undefined} data-action="when-done">
        Done
      </s-button>
      <s-button slot="secondary-actions" onClick={onClose} data-action="when-cancel">
        Cancel
      </s-button>
    </Modal>
  );
}

function FormBody({ flow, path, q, form, revision, onForm }: { flow: QuestionFlow; path: FlowPath; q: FlowQuestion; form: AskForm; revision: number; onForm: (f: AskForm) => void }) {
  const sources = sourcesFor(path, q);
  const none = !sources.length;
  const setLine = (i: number, line: ConditionPart[]) => onForm({ ...form, lines: form.lines.map((l, x) => (x === i ? line : l)) });
  return (
    <>
      <ChoiceList
        key={q.id}
        label="When to ask"
        hideLabel
        name={`when-mode-${q.id}`}
        values={[form.mode]}
        onChange={([mode]) => mode && onForm({ ...form, mode: mode as Mode })}
        choices={[
          { value: "always", label: "Always ask", details: "Every shopper gets this question, unless it changes nothing for them." },
          { value: "skip", label: "Skip when…", details: "Not asked when the shopper gave certain answers.", disabled: none },
          { value: "only", label: "Ask only when…", details: "Asked for certain answers, skipped for the rest.", disabled: none },
          { value: "hidden", label: "Hidden", details: "Never asked." },
        ]}
      />
      {none && <s-text color="subdued">No question with answer cards comes before this one, so there's nothing to set a condition on.</s-text>}
      {(form.mode === "skip" || form.mode === "only") && !none && (
        <s-stack gap="base">
          <s-heading>{form.mode === "skip" ? "Skip this question when" : "Ask this question when"}</s-heading>
          {form.lines.map((line, i) => (
            <s-stack key={i} gap="small" data-case={i + 1}>
              {i > 0 && <s-text type="strong">or when</s-text>}
              <FieldBox name={`case-${i + 1}`}>
                {line.map((part, j) => (
                  <PartEditor
                    key={j}
                    revision={revision}
                    flow={flow}
                    path={path}
                    sources={sources.filter((s) => s.id === part.question || !line.some((p) => p.question === s.id))}
                    part={part}
                    name={`case-${i + 1}-${j + 1}`}
                    and={j > 0}
                    onPart={(p) => setLine(i, line.map((x, y) => (y === j ? p : x)))}
                    onRemove={line.length > 1 ? () => setLine(i, line.filter((_, y) => y !== j)) : undefined}
                  />
                ))}
                <s-stack direction="inline" gap="small-200">
                  {line.length < MAX_PARTS && blankPart(sources, line.map((p) => p.question)) && (
                    <s-button onClick={() => setLine(i, [...line, blankPart(sources, line.map((p) => p.question))!])} data-action="add-and">
                      And another question
                    </s-button>
                  )}
                  {form.lines.length > 1 && (
                    <s-button variant="tertiary" tone="critical" onClick={() => onForm({ ...form, lines: form.lines.filter((_, x) => x !== i) })} accessibilityLabel={`Remove case ${i + 1}`} data-action="remove-case">
                      Remove this case
                    </s-button>
                  )}
                </s-stack>
              </FieldBox>
            </s-stack>
          ))}
          {form.lines.length < MAX_LINES && (
            <s-stack direction="inline">
              <s-button onClick={() => onForm({ ...form, lines: [...form.lines, [blankPart(sources)!]] })} data-action="add-case">
                Or another case
              </s-button>
            </s-stack>
          )}
        </s-stack>
      )}
    </>
  );
}

/** One earlier question and the answers that count. */
function PartEditor({
  flow,
  path,
  sources,
  part,
  name,
  and,
  revision,
  onPart,
  onRemove,
}: {
  flow: QuestionFlow;
  path: FlowPath;
  sources: FlowQuestion[];
  part: ConditionPart;
  name: string;
  and: boolean;
  revision: number;
  onPart: (p: ConditionPart) => void;
  onRemove?: () => void;
}) {
  const source = path.questions.find((x) => x.id === part.question)!;
  return (
    <s-stack gap="small" data-part={name}>
      {and && <s-text type="strong">and</s-text>}
      <s-stack direction="inline" gap="small" alignItems="end">
        <Select label="The answer to" value={part.question} options={sources.map((s) => ({ value: s.id, label: ruleOf(s).name }))} onChange={(v) => v && v !== part.question && onPart({ question: v, answers: [] })} />
        {onRemove && (
          <s-button variant="tertiary" onClick={onRemove} accessibilityLabel={`Remove: ${ruleOf(source).name}`} data-action="remove-part">
            Remove
          </s-button>
        )}
      </s-stack>
      {/* Its own key: another question never shows the last one's answers, and the list above keeps the keyboard's place. */}
      <PartAnswers key={part.question} flow={flow} path={path} source={source} part={part} name={name} revision={revision} onPart={onPart} />
    </s-stack>
  );
}

function PartAnswers({ flow, path, source, part, name, revision, onPart }: { flow: QuestionFlow; path: FlowPath; source: FlowQuestion; part: ConditionPart; name: string; revision: number; onPart: (p: ConditionPart) => void }) {
  // Answers the app or staff define themselves need nothing from the server, which doesn't know a question that isn't saved yet.
  const fixed = !!ruleOf(source).fixedValues;
  const data = useApi<AnswersResponse>(fixed ? null : answersPath(path.id, part.question, revision));
  const ready = fixed || data.status === "ready";
  const choices = ready ? answerChoices(flow, path, source, data.status === "ready" ? data.data.answers : [], part.answers) : [];
  const groups = [...new Set(choices.map((c) => c.group))];
  return (
    <s-stack gap="small">
      {!ready && data.status === "loading" && <Loading what="Loading the answers…" />}
      {data.status === "error" && <ErrorState message={data.message} onRetry={data.reload} />}
      {ready && (
        <>
          <s-text color="subdued">is any of these:</s-text>
          <s-grid gridTemplateColumns="repeat(auto-fit, minmax(200px, 1fr))" gap="base">
            {groups.map((g) => {
              const here = choices.filter((c) => c.group === g);
              return (
                <ChoiceList
                  key={g}
                  multiple
                  label={g || (groups.length > 1 ? "Other" : ruleOf(source).name)}
                  hideLabel={groups.length === 1}
                  name={`${name}-${g || "answers"}`}
                  choices={here.map((c) => ({ value: c.value, label: c.label, details: c.gone ? "Shoppers can't choose this now" : undefined }))}
                  values={here.filter((c) => isChosen(path, source, part.answers, c.value)).map((c) => c.value)}
                  onChange={(ticked) => onPart({ ...part, answers: withTicks(path, source, part.answers, here, ticked) })}
                />
              );
            })}
          </s-grid>
        </>
      )}
    </s-stack>
  );
}

/** In the question's row: answers in its condition that shoppers can't give now. */
export function GoneAnswers({ flow, path, q, revision }: { flow: QuestionFlow; path: FlowPath; q: FlowQuestion; revision: number }) {
  const ids = [...new Set((q.when?.lines ?? []).flat().map((p) => p.question))];
  return (
    <>
      {ids.map((id) => (
        <GoneFrom key={id} flow={flow} path={path} q={q} sourceId={id} revision={revision} />
      ))}
    </>
  );
}

function GoneFrom({ flow, path, q, sourceId, revision }: { flow: QuestionFlow; path: FlowPath; q: FlowQuestion; sourceId: string; revision: number }) {
  const source = path.questions.find((x) => x.id === sourceId);
  // Answers the app or staff define themselves can't go by themselves.
  const data = useApi<AnswersResponse>(!source || ruleOf(source).fixedValues ? null : answersPath(path.id, sourceId, revision));
  if (data.status !== "ready" || !source) return null;
  const chosen = [...new Set(q.when!.lines.flat().filter((p) => p.question === sourceId).flatMap((p) => p.answers))];
  const gone = answerChoices(flow, path, source, data.data.answers, chosen).filter((c) => c.gone);
  if (!gone.length) return null;
  return (
    <s-badge tone="warning" data-gone>
      {`Not an answer now: ${gone.map((c) => c.label).join(", ")}`}
    </s-badge>
  );
}
