import type { ReactNode } from "react";
import { Checkbox } from "../../components/Checkbox";
import { ChoiceList } from "../../components/ChoiceList";
import { Select } from "../../components/Select";
import { ErrorState, Loading } from "../../components/states";
import { TextField } from "../../components/TextField";
import Modal from "../../components/ui/modal";
import { KIT_DETAILS, LIMITS, ruleOf, type FlowPath, type FlowQuestion, type KitDetail, type OwnAnswer, type QuestionFlow } from "../../../engine/questions/flow";
import { answerKits, type DetailList } from "../../../engine/questions/kit-details";
import type { useApi } from "../../lib/useApi";
import { FieldBox } from "../product/ChipField";
import type { KitDetailsResponse } from "./types";
import { smallPicture, usePicture } from "./usePicture";
import {
  MAX_ANSWERS, MAX_NAME, MIN_ANSWERS, addAnswer, applyOwn, detailOf, fillAnswers, isKept, missing, moveAnswer, noAnswersYet, notes, placesFor, setAfter,
  removeAnswer, removeOwn, setDetail, setHelp, setKeep, setLabel, setName, setPicture, setSteers, setTitle, steerNotes, type OwnForm,
} from "./own-question";

// Question flow: "Add question" and its Edit (approved mock-up, 1 Jan 2027). A
// question staff write themselves; each answer keeps the kits with certain RAM
// values. Changes stay in the pop-up until its button, and on the page until
// Save draft.

export const OWN_ID = "own-question";
export const REMOVE_ID = "remove-question";
export type KitDetails = ReturnType<typeof useApi<KitDetailsResponse>>;

const fmt = (n: number) => n.toLocaleString("en-US");
const kits = (n: number) => `${fmt(n)} kit${n === 1 ? "" : "s"}`;
const SHOWN_KITS = 12;

export function OwnQuestion({
  flow,
  path,
  form,
  details,
  busy,
  onForm,
  onBusy,
  onDone,
  onClose,
  onHide,
}: {
  flow: QuestionFlow;
  path: FlowPath | undefined;
  form: OwnForm | null;
  details: KitDetails;
  /** A picture is being added */
  busy: boolean;
  onForm: (change: (f: OwnForm) => OwnForm) => void;
  onBusy: (busy: boolean) => void;
  /** The page's list with this question */
  onDone: (f: QuestionFlow) => void;
  onClose: () => void;
  onHide: () => void;
}) {
  const todo = form && missing(form);
  const result = form && path && !todo ? applyOwn(flow, path.id, form) : null;
  const ok = !!result && !result.why && !busy;
  const reach = path && details.status === "ready" ? details.data.paths[path.id] : undefined;
  const list = (form && !form.steers && reach?.details[detailOf(form)]) || null;
  return (
    <Modal id={OWN_ID} size="large" heading={!form || !path ? "Question" : `${form.isNew ? "Add a question to" : "Edit your question on"} the ${path.label.en} path`} onHide={onHide} data-dialog="Own question">
      {form && path && (
        <s-stack gap="base" data-own={form.isNew ? "new" : form.q.id}>
          <FormBody key={form.q.id} path={path} form={form} details={details} reach={reach} list={list} onForm={onForm} onBusy={onBusy} />
          {(list || form.steers) && !todo && (
            <FieldBox name="notes">
              <s-heading>Good to know</s-heading>
              <s-unordered-list>
                {(form.steers ? steerNotes(form, result!.flow.paths.find((p) => p.id === path.id)!, flow.settings.stopAtKits) : notes(form, list!, flow.settings.stopAtKits)).map((n) => (
                  <s-list-item key={n}>{n}</s-list-item>
                ))}
              </s-unordered-list>
            </FieldBox>
          )}
          {result?.why ? (
            <s-banner tone="critical" heading="This can't be used" data-own-problem>
              <s-paragraph>{result.why}</s-paragraph>
            </s-banner>
          ) : (
            <s-banner tone="info" data-own-text>
              <s-paragraph>{todo ?? (form.steers ? "Ready." : `Ready. "${form.q.notSureLabel?.en ?? "Not sure / show all"}" is always added as the last answer.`)}</s-paragraph>
            </s-banner>
          )}
          <s-text color="subdued">Changes stay on this page until you click Save draft. Shoppers only see them after they're published.</s-text>
        </s-stack>
      )}
      <s-button slot="primary-action" variant="primary" onClick={() => ok && onDone(result!.flow)} disabled={!ok || undefined} data-action="own-done">
        {form?.isNew === false ? "Done" : "Add question"}
      </s-button>
      <s-button slot="secondary-actions" onClick={onClose} data-action="own-cancel">
        Cancel
      </s-button>
    </Modal>
  );
}

function FormBody({ path, form, details, reach, list, onForm, onBusy }: { path: FlowPath; form: OwnForm; details: KitDetails; reach: KitDetailsResponse["paths"][string]; list: DetailList | null; onForm: (change: (f: OwnForm) => OwnForm) => void; onBusy: (busy: boolean) => void }) {
  const own = form.q.own!;
  const picture = usePicture<string>((id, p) => onForm((f) => setPicture(f, id, p)), onBusy);
  const by = detailOf(form);
  const counts = list && answerKits(list, own.answers);
  const have = (d: KitDetail) => {
    if (!reach?.items) return "";
    const silent = reach.details[d].groups.find((g) => !g.values.length)?.kits.length ?? 0;
    return `RAM gives it for ${Math.round((100 * (reach.items - silent)) / reach.items)}% of the ${fmt(reach.items)} kits shoppers can reach on this path. `;
  };
  return (
    <>
      <FieldBox name="own-title">
        <TextField label="Question shoppers read" value={form.q.title.en} onChange={(v) => onForm((f) => setTitle(f, v))} placeholder="How should it attach?" details={`Up to ${LIMITS.title} characters.`} />
        <TextField label="Help line (optional)" value={form.q.help?.en ?? ""} onChange={(v) => onForm((f) => setHelp(f, v))} details="A short hint under the question. Leave empty for none." />
      </FieldBox>
      <FieldBox name="own-name">
        <TextField
          label="Short name for the step bar"
          value={own.name.en}
          onChange={(v) => onForm((f) => setName(f, v))}
          placeholder="Attachment"
          details={`Up to ${MAX_NAME} letters. Shoppers see it in the bar at the top.`}
          error={own.name.en.trim().length > MAX_NAME ? `That is ${own.name.en.trim().length} letters. Use ${MAX_NAME} at most.` : undefined}
        />
      </FieldBox>
      <FieldBox name="own-kind">
        <ChoiceList
          label="What its answers do"
          name="own-kind"
          choices={[
            { value: "kits", label: "Narrow the kits", details: "Each answer keeps only certain kits." },
            { value: "steer", label: "Only decide later questions", details: 'Every answer keeps all kits. You use the answers in "When to ask".' },
          ]}
          values={[form.steers ? "steer" : "kits"]}
          onChange={([v]) => v && onForm((f) => setSteers(f, path, v === "steer"))}
        />
      </FieldBox>
      <FieldBox name="own-after">
        <Select label="Ask it after" value={form.after} options={placesFor(path, form.q.id).map((q) => ({ value: q.id, label: ruleOf(q).name }))} onChange={(after) => after && onForm((f) => setAfter(f, after))} />
        <s-text color="subdued">{form.steers ? "Ask it before the questions it decides about. " : ""}It can't come before the locked questions: those decide which kits fit.</s-text>
      </FieldBox>
      {!form.steers && <FieldBox name="own-detail">
        <Select
          label="The answers choose kits by"
          value={by}
          options={(Object.keys(KIT_DETAILS) as KitDetail[]).map((d) => ({ value: d, label: KIT_DETAILS[d] }))}
          onChange={(d) => d && onForm((f) => setDetail(f, d as KitDetail))}
        />
        <s-text color="subdued">{have(by)}If you change this, choose again which kits each answer keeps.</s-text>
        {list && noAnswersYet(form) && (
          <s-stack direction="inline">
            <s-button onClick={() => onForm((f) => fillAnswers(f, list))} data-action="own-fill">
              Fill in the answers from RAM's list
            </s-button>
          </s-stack>
        )}
      </FieldBox>}
      {!form.steers && details.status === "loading" && <Loading what="Counting the kits…" />}
      {!form.steers && details.status === "error" && <ErrorState message={details.message} onRetry={details.reload} />}
      <s-heading>Answers, in the order shoppers see them</s-heading>
      <s-text color="subdued">Pictures come from Shopify's Files. Best size: square, 400 × 400 or larger. Without any, shoppers see cards with only words.</s-text>
      {own.answers.map((a, i) => (
        <AnswerBox
          key={a.id}
          n={i + 1}
          answer={a}
          last={i === own.answers.length - 1}
          canRemove={own.answers.length > MIN_ANSWERS}
          list={list}
          keeps={counts?.byAnswer[i] ?? null}
          onForm={onForm}
          picture={
            <s-stack gap="small-300">
              <s-stack direction="inline" gap="small-300" alignItems="center">
                <s-thumbnail src={form.q.answers.pictures?.[a.id] ? smallPicture(form.q.answers.pictures[a.id].url) : undefined} alt="" size="small" />
                <s-button
                  variant="tertiary"
                  onClick={() => void picture.choose(a.id, a.id, form.q.answers.pictures?.[a.id]?.id)}
                  loading={picture.picking === a.id || undefined}
                  disabled={(!!picture.picking && picture.picking !== a.id) || undefined}
                  accessibilityLabel={`${form.q.answers.pictures?.[a.id] ? "Change" : "Choose"} picture: answer ${i + 1}`}
                  data-action="picture"
                >
                  {form.q.answers.pictures?.[a.id] ? "Change picture" : "Choose picture"}
                </s-button>
                {form.q.answers.pictures?.[a.id] && (
                  <s-button variant="tertiary" onClick={() => onForm((f) => setPicture(f, a.id, null))} disabled={!!picture.picking || undefined} accessibilityLabel={`Remove picture: answer ${i + 1}`} data-action="picture-remove">
                    Remove picture
                  </s-button>
                )}
              </s-stack>
              {picture.error?.key === a.id && <s-text tone="critical">{picture.error.message}</s-text>}
            </s-stack>
          }
        />
      ))}
      <s-stack direction="inline" gap="small" alignItems="center">
        <s-button onClick={() => onForm(addAnswer)} disabled={own.answers.length >= MAX_ANSWERS || undefined} data-action="own-add-answer">
          Add another answer
        </s-button>
        <s-text color="subdued">{`${own.answers.length} of ${MAX_ANSWERS} answers`}</s-text>
      </s-stack>
      <Preview q={form.q} steers={form.steers} counts={counts?.byAnswer.map((k) => k.length) ?? null} />
    </>
  );
}

function AnswerBox({ n, answer, last, canRemove, list, keeps, picture, onForm }: { n: number; answer: OwnAnswer; last: boolean; canRemove: boolean; list: DetailList | null; keeps: string[] | null; picture: ReactNode; onForm: (change: (f: OwnForm) => OwnForm) => void }) {
  // Ticked, but RAM has no kit with it now: still listed, so it can be unticked.
  const gone = list ? answer.keeps.filter((v) => !list.values.some((x) => x.value.trim().toLowerCase() === v.trim().toLowerCase())) : [];
  return (
    <FieldBox name={`own-answer-${n}`}>
      <s-grid gridTemplateColumns="1fr auto" gap="small" alignItems="center">
        <s-heading>{`Answer ${n}`}</s-heading>
        <s-stack direction="inline" gap="small-300">
          <s-button variant="tertiary" icon="arrow-up" onClick={() => onForm((f) => moveAnswer(f, answer.id, -1))} disabled={n === 1 || undefined} accessibilityLabel={`Move up: answer ${n}`} data-action="answer-up" />
          <s-button variant="tertiary" icon="arrow-down" onClick={() => onForm((f) => moveAnswer(f, answer.id, 1))} disabled={last || undefined} accessibilityLabel={`Move down: answer ${n}`} data-action="answer-down" />
          <s-button variant="tertiary" icon="delete" onClick={() => onForm((f) => removeAnswer(f, answer.id))} disabled={!canRemove || undefined} accessibilityLabel={`Remove answer ${n}`} title={canRemove ? undefined : `A question needs at least ${MIN_ANSWERS} answers.`} data-action="answer-remove" />
        </s-stack>
      </s-grid>
      <TextField
        label={`Wording of answer ${n}`}
        value={answer.label.en}
        onChange={(v) => onForm((f) => setLabel(f, answer.id, v))}
        error={answer.label.en.trim().length > LIMITS.label ? `Use ${LIMITS.label} characters at most.` : undefined}
      />
      {picture}
      {list && (
        <>
          <s-text type="strong">Keeps kits with any of these:</s-text>
          <div role="group" aria-label={`Kits answer ${n} keeps`} data-keeps={n}>
          <s-grid gridTemplateColumns="repeat(auto-fill, minmax(200px, 1fr))" gap="small-200">
            {list.values.map((v) => (
              <Checkbox key={v.value} label={`${v.value} (${fmt(v.kits)})`} checked={isKept(answer, v.value)} onChange={(on) => onForm((f) => setKeep(f, answer.id, v.value, on))} />
            ))}
            {gone.map((v) => (
              <Checkbox key={v} label={v} details="No kit on this path has this now" checked onChange={(on) => onForm((f) => setKeep(f, answer.id, v, on))} />
            ))}
          </s-grid>
          </div>
          {!answer.keeps.length ? (
            <s-text color="subdued">Tick the kits this answer keeps.</s-text>
          ) : keeps?.length ? (
            <details data-answer-kits={keeps.length}>
              <summary>
                <s-text type="strong">{`Keeps ${kits(keeps.length)}`}</s-text>
              </summary>
              <s-text color="subdued">{keeps.slice(0, SHOWN_KITS).join(", ") + (keeps.length > SHOWN_KITS ? ` and ${fmt(keeps.length - SHOWN_KITS)} more` : "")}</s-text>
            </details>
          ) : (
            <s-stack direction="inline">
              <s-badge tone="warning">Keeps 0 kits: shoppers won't get this answer</s-badge>
            </s-stack>
          )}
        </>
      )}
    </FieldBox>
  );
}

/** The question as shoppers read it. Answers without kits are left out, as on the store. */
function Preview({ q, steers, counts }: { q: FlowQuestion; steers: boolean; counts: number[] | null }) {
  const answers = q.own!.answers.filter((a, i) => a.label.en.trim() && (!counts || !a.keeps.length || counts[i] > 0));
  if (!q.title.en.trim() && !answers.length) return null;
  return (
    <FieldBox name="own-preview">
      <s-text color="subdued">What shoppers get</s-text>
      <s-heading>{q.title.en.trim() || "Your question"}</s-heading>
      {q.help?.en.trim() && <s-text color="subdued">{q.help.en}</s-text>}
      <s-stack direction="inline" gap="small-200">
        {answers.map((a) => (
          <s-badge key={a.id}>{a.label.en.trim()}</s-badge>
        ))}
        {!steers && <s-badge>{q.notSureLabel?.en ?? "Not sure / show all"}</s-badge>}
      </s-stack>
    </FieldBox>
  );
}

/** In the question's row: what it goes by, and whether an answer has lost its kits. */
export function OwnStatus({ q, pathId, details }: { q: FlowQuestion; pathId: string; details: KitDetails }) {
  const own = q.own!;
  const reach = details.status === "ready" ? details.data.paths[pathId] : undefined;
  const empty = reach && own.detail ? answerKits(reach.details[own.detail], own.answers).byAnswer.filter((k) => !k.length).length : 0;
  return (
    <s-stack gap="small-300" data-own-status={q.id}>
      <s-text color="subdued">{`${own.answers.length} answers, ${own.detail ? `by ${KIT_DETAILS[own.detail].toLowerCase()}` : "only to decide later questions"}`}</s-text>
      {empty > 0 && (
        <s-stack direction="inline">
          <s-badge tone="warning">{empty === 1 ? "1 answer has no kits now" : `${empty} answers have no kits now`}</s-badge>
        </s-stack>
      )}
    </s-stack>
  );
}

/** "Remove this question?", or why it can't be removed. */
export function RemoveQuestion({ flow, pathId, q, onDone, onClose, onHide }: { flow: QuestionFlow; pathId: string | undefined; q: FlowQuestion | undefined; onDone: (f: QuestionFlow) => void; onClose: () => void; onHide: () => void }) {
  const result = q && pathId ? removeOwn(flow, pathId, q.id) : null;
  return (
    <Modal id={REMOVE_ID} heading={result?.why ? "It can't be removed yet" : `Remove "${q ? ruleOf(q).name : ""}"?`} onHide={onHide} data-dialog="Remove question">
      {result && <s-paragraph>{result.why ?? "Its answers and pictures go with it. Shoppers keep getting it until you save the draft and publish. Links shoppers already have still open."}</s-paragraph>}
      {!result?.why && (
        <s-button slot="primary-action" variant="primary" tone="critical" onClick={() => result && onDone(result.flow)} data-action="confirm-remove">
          Remove question
        </s-button>
      )}
      <s-button slot="secondary-actions" onClick={onClose} data-action="cancel">
        {result?.why ? "Close" : "Cancel"}
      </s-button>
    </Modal>
  );
}
