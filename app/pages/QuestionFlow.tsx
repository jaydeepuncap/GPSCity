import { useCallback, useEffect, useId, useRef, useState } from "react";
import { checkFlow, lockedQuestions, ruleOf, type FlowPath, type FlowQuestion, type QuestionFlow } from "../../engine/questions/flow";
import { DragHandle, markStyle, useDragSort } from "../components/DragSort";
import { Switch } from "../components/Switch";
import { FieldBox } from "./product/ChipField";
import { ErrorState, Loading, OutsideAdmin } from "../components/states";
import { TextField } from "../components/TextField";
import { UnderlineTabs } from "../components/UnderlineTabs";
import { ApiError, apiSend, showSaveBar } from "../lib/api";
import { when } from "../lib/format";
import { useApi } from "../lib/useApi";
import { ComponentMap } from "./question-flow/ComponentMap";
import { EditQuestion } from "./question-flow/EditQuestion";
import Modal from "../components/ui/modal";
import { hideModal, showModal } from "../lib/modal";
import { History } from "./question-flow/History";
import { person } from "./question-flow/people";
import { OWN_ID, OwnQuestion, OwnStatus, REMOVE_ID, RemoveQuestion, type KitDetails } from "./question-flow/OwnQuestion";
import { MAX_OWN, canHaveOwn, formOf, newForm, ownQuestions, withPlace, type OwnForm } from "./question-flow/own-question";
import { VEHICLE_NAME, timingChosen, timingOf, vehicleRow, type Timing } from "./question-flow/make-model";
import { TIMING_ID, TimingPopup } from "./question-flow/TimingPopup";
import { PublishPanel } from "./question-flow/PublishPanel";
import type { KitDetailsResponse, QuestionFlowResponse } from "./question-flow/types";
import { GoneAnswers, WHEN_ID, WhenToAsk } from "./question-flow/WhenToAsk";
import { askStatus, formFor, vehicleStatus, type AskForm } from "./question-flow/when-to-ask";

// Admin screen 9 "Question flow" (R14), steps 2b and 2c: the questions shoppers
// are asked, in order, with what is locked and why; move, hide, reword and the
// flow settings, saved as a DRAFT (shoppers see no change until it's
// published, step 5). Every change is checked on the page with the same
// checker the server uses: a button is only on when its change is allowed.

const SAVE_BAR_ID = "question-flow-save-bar";
const EDIT_ID = "edit-question";

type Tab = "device" | "vehicle" | "component" | "settings" | "history";
const TABS: Array<{ id: Tab; label: string }> = [
  { id: "device", label: "Device" },
  { id: "vehicle", label: "Vehicle" },
  // Component (and Push-to-Talk) kits are out of scope for now: shown to staff as "Other".
  { id: "component", label: "Other (Component, not available yet)" },
  { id: "settings", label: "Flow settings" },
  { id: "history", label: "History" },
];


/** The list with one question changed, if the checker allows it; else the first problem. */
type Attempt = { ok: true; flow: QuestionFlow } | { ok: false; why: string };
function attempt(flow: QuestionFlow, pathId: string, change: (questions: FlowQuestion[]) => FlowQuestion[]): Attempt {
  const next: QuestionFlow = { ...flow, paths: flow.paths.map((p) => (p.id === pathId ? { ...p, questions: change([...p.questions]) } : p)) };
  const checked = checkFlow(next);
  return checked.ok ? { ok: true, flow: next } : { ok: false, why: checked.problems[0] };
}

/**
 * A question's number and name on one line, with a plain "Locked" badge and
 * one ⓘ whose tooltip holds the lock's reason and the question's notes
 * (approved fix after step 3). Tooltips open with a mouse only (App Home v2.0
 * s-tooltip), so the same text is the ⓘ button's accessibility label.
 */
function QuestionName({ n, name, lock, notes, own }: { n: number; name: string; lock: string | undefined; notes: string[]; own: boolean }) {
  const tip = `q-${useId().replace(/:/g, "")}`;
  const text = [lock ? `Locked: ${lock} Can't be moved or hidden.` : null, ...notes].filter(Boolean).join(" ");
  return (
    <s-stack direction="inline" gap="small-200" alignItems="center">
      <s-text color="subdued">{n}</s-text>
      <s-text type="strong">{name}</s-text>
      {lock && <s-badge data-locked>Locked</s-badge>}
      {own && (
        <s-badge tone="info" data-yours>
          Your question
        </s-badge>
      )}
      {text && (
        <>
          <s-button variant="tertiary" icon="info" interestFor={tip} accessibilityLabel={`Notes: ${text}`} data-action="notes" />
          <s-tooltip id={tip} data-tip="notes">
            {text}
          </s-tooltip>
        </>
      )}
    </s-stack>
  );
}

/** Table cells don't wrap by themselves: a long condition would push the buttons off the screen. */
const StatusLines = ({ lines }: { lines: string[] }) =>
  lines.map((l) => (
    <div key={l} style={{ whiteSpace: "normal", inlineSize: "min(320px, 60vw)" }}>
      <s-text color="subdued">{l}</s-text>
    </div>
  ));

/** The vehicle's questions, which laptops get on the Device path instead of make and model. Not one of the path's own, so it has no number and can't be moved. */
function VehicleRow({ flow, path, title, onWhen }: { flow: QuestionFlow; path: FlowPath; title: string; onWhen: () => void }) {
  const status = vehicleStatus(flow, path)!;
  return (
    <s-table-row data-question="vehicle-instead">
      <s-table-cell>
        <s-stack direction="inline" gap="small-200" alignItems="center">
          <span style={{ display: "inline-block", width: 20, flex: "none" }} />
          <s-text color="subdued">–</s-text>
          <s-text type="strong">{VEHICLE_NAME}</s-text>
          <s-badge data-locked>Locked</s-badge>
        </s-stack>
      </s-table-cell>
      <s-table-cell>
        <s-stack gap="small-300">
          <s-text>“{title}”</s-text>
          <s-text color="subdued">Change the wording on the Vehicle tab</s-text>
        </s-stack>
      </s-table-cell>
      <s-table-cell>
        <s-stack gap="small-300" data-asked="vehicle-instead">
          <s-stack direction="inline">
            <s-badge tone="info">{status.badge}</s-badge>
          </s-stack>
          <StatusLines lines={status.lines} />
        </s-stack>
      </s-table-cell>
      <s-table-cell>
        <s-button onClick={onWhen} accessibilityLabel={`When to ask: ${VEHICLE_NAME}`} data-action="when">
          When to ask
        </s-button>
      </s-table-cell>
    </s-table-row>
  );
}

function PathView({
  path,
  flow,
  on,
  onFlow,
  openEdit,
  openWhen,
  openTiming,
  openAdd,
  openRemove,
  details,
  revision,
}: {
  path: FlowPath;
  flow: QuestionFlow;
  on: boolean | null;
  onFlow: (f: QuestionFlow) => void;
  /** Opens a question's Edit pop-up */
  openEdit: (id: string) => void;
  /** Opens a question's When to ask pop-up */
  openWhen: (pathId: string, id: string) => void;
  /** Opens When to ask for make and model, or for the vehicle after a laptop */
  openTiming: (pathId: string, kind: Timing) => void;
  /** Opens Add question */
  openAdd: (pathId: string) => void;
  /** Asks before removing a question of staff's own */
  openRemove: (pathId: string, id: string) => void;
  details: KitDetails;
  /** The saved draft's revision: answer counts reload when it changes */
  revision: number;
}) {
  const locks = lockedQuestions(path);
  const mine = ownQuestions(path).length;
  const vehicle = vehicleRow(flow, path);
  const swap = (i: number, j: number) => (qs: FlowQuestion[]) => {
    [qs[i], qs[j]] = [qs[j], qs[i]];
    return qs;
  };
  const toggle = (i: number) => (qs: FlowQuestion[]) => {
    qs[i] = { ...qs[i], shown: !qs[i].shown };
    return qs;
  };
  // Drag to change the order (approved): only questions that aren't locked have a handle, and a drop
  // that would break a question-order rule changes nothing and says why (the same reasons as the arrows).
  const moveTo = (from: number, to: number) => (qs: FlowQuestion[]) => {
    const [moved] = qs.splice(from, 1);
    qs.splice(to, 0, moved);
    return qs;
  };
  const [dragProblem, setDragProblem] = useState<string | null>(null);
  const sort = useDragSort({
    group: `questions-${path.id}`,
    canDrop: (from, to) => attempt(flow, path.id, moveTo(from, to)).ok,
    onMove: (from, to) => {
      const a = attempt(flow, path.id, moveTo(from, to));
      if (!a.ok) return;
      setDragProblem(null);
      onFlow(a.flow);
    },
    onBlocked: (from, to) => {
      const a = attempt(flow, path.id, moveTo(from, to));
      setDragProblem(a.ok ? null : `Can't move it there: ${a.why}`);
    },
  });
  return (
    <s-section heading={`Questions on the ${path.label.en} path, in the order shoppers see them`}>
      <s-stack gap="base">
        <s-stack direction="inline" gap="small" alignItems="center">
          <s-text>{path.label.en} path:</s-text>
          {on === null ? <s-badge>Not known</s-badge> : <s-badge tone={on ? "success" : undefined}>{on ? "On" : "Off"}</s-badge>}
          <s-link href="/settings">Change this in Settings</s-link>
        </s-stack>
        {on === false &&
          (path.id === "component" ? (
            <s-paragraph>
              Not available yet: Component kits are out of scope for now, so shoppers can't use this path. In Settings it is under "Other". You can still prepare its questions here.
            </s-paragraph>
          ) : (
            <s-paragraph>Shoppers can't use this path until it's switched on in Settings. You can still prepare its questions here.</s-paragraph>
          ))}
        {canHaveOwn(path) && (
          <s-stack direction="inline" gap="small" alignItems="center">
            <s-button icon="plus" onClick={() => openAdd(path.id)} disabled={mine >= MAX_OWN || undefined} title={mine >= MAX_OWN ? `A path can have ${MAX_OWN} questions of your own. Remove one first.` : undefined} data-action="add-question">
              Add question
            </s-button>
            <s-text color="subdued">{`${mine} of ${MAX_OWN} questions of your own${mine >= MAX_OWN ? ". Remove one to add another." : ""}`}</s-text>
          </s-stack>
        )}
        {dragProblem && (
          <s-banner tone="warning" data-drag-problem>
            <s-paragraph>{dragProblem}</s-paragraph>
          </s-banner>
        )}
        <s-table>
          <s-table-header-row>
            <s-table-header listSlot="primary">Question</s-table-header>
            <s-table-header>What shoppers read</s-table-header>
            <s-table-header>When it's asked</s-table-header>
            <s-table-header>Change</s-table-header>
          </s-table-header-row>
          <s-table-body>
            {path.questions.flatMap((q, i) => {
              const lock = locks.get(q.id);
              const notes = [
                q.uses === "vehicle.model" ? "Always asked." : q.autoSelect ? "Selected automatically when only one answer is possible." : null,
                q.notSure ? `Offers "${q.notSureLabel?.en ?? "Not sure / show all"}".` : null,
                ruleOf(q).list === "long" ? "Long list (sorted, searchable)." : null,
              ].filter(Boolean) as string[];
              const up = i > 0 ? attempt(flow, path.id, swap(i, i - 1)) : null;
              const down = i < path.questions.length - 1 ? attempt(flow, path.id, swap(i, i + 1)) : null;
              const hide = attempt(flow, path.id, toggle(i));
              const why = (a: Attempt | null, what: string) => (lock ? `Locked: ${lock}` : !a ? `It's already ${what}.` : a.ok ? undefined : a.why);
              const name = ruleOf(q).name;
              const status = askStatus(flow, path, q);
              const timing = timingOf(path, q);
              const row = (
                <s-table-row key={q.id} data-question={q.id} {...sort.rowProps(i)}>
                  <s-table-cell>
                    <s-stack direction="inline" gap="small-200" alignItems="center">
                      {/* Locked questions can't move, so they have no handle (an empty space keeps the names lined up). */}
                      {lock ? <span style={{ display: "inline-block", width: 20, flex: "none" }} /> : <DragHandle name={name} onPointerDown={sort.start(i)} />}
                      <div data-drop-mark={sort.mark(i) ?? undefined} style={markStyle(sort.mark(i))}>
                        <QuestionName n={i + 1} name={name} lock={lock} notes={notes} own={!!q.own} />
                      </div>
                    </s-stack>
                  </s-table-cell>
                  <s-table-cell>
                    <s-stack gap="small-300">
                      <s-text>“{q.title.en}”</s-text>
                      {q.help && <s-text color="subdued">{q.help.en}</s-text>}
                      {q.own && <OwnStatus q={q} pathId={path.id} details={details} />}
                    </s-stack>
                  </s-table-cell>
                  <s-table-cell>
                    <s-stack gap="small-300" data-asked={q.id}>
                      <s-stack direction="inline">
                        <s-badge tone={status.badge === "Always asked" ? "success" : status.badge === "Hidden" ? undefined : status.badge === "Not asked yet" ? "warning" : "info"}>{status.badge}</s-badge>
                      </s-stack>
                      <StatusLines lines={status.lines} />
                      {q.when && <GoneAnswers flow={flow} path={path} q={q} revision={revision} />}
                    </s-stack>
                  </s-table-cell>
                  <s-table-cell>
                    <s-stack direction="inline" gap="small-200" alignItems="center">
                      <s-button
                        variant="tertiary"
                        icon="arrow-up"
                        onClick={() => up?.ok && onFlow(up.flow)}
                        disabled={!up?.ok || undefined}
                        accessibilityLabel={`Move up: ${name}`}
                        data-action="up"
                        title={why(up, "first")}
                      />
                      <s-button
                        variant="tertiary"
                        icon="arrow-down"
                        onClick={() => down?.ok && onFlow(down.flow)}
                        disabled={!down?.ok || undefined}
                        accessibilityLabel={`Move down: ${name}`}
                        data-action="down"
                        title={why(down, "last")}
                      />
                      <s-button
                        variant="tertiary"
                        icon={q.shown ? "hide" : "view"}
                        onClick={() => hide.ok && onFlow(hide.flow)}
                        disabled={!hide.ok || undefined}
                        accessibilityLabel={`${q.shown ? "Hide" : "Show"}: ${name}`}
                        data-action="hide"
                        title={hide.ok ? undefined : lock ? `Locked: ${lock}` : hide.why}
                      />
                      {(!lock || timing) && (
                        <s-button onClick={() => (timing ? openTiming(path.id, timing) : openWhen(path.id, q.id))} accessibilityLabel={`When to ask: ${name}`} data-action="when">
                          When to ask
                        </s-button>
                      )}
                      <s-button onClick={() => openEdit(q.id)} accessibilityLabel={`Edit: ${name}`} data-action="edit">
                        Edit
                      </s-button>
                      {q.own && <s-button variant="tertiary" tone="critical" icon="delete" onClick={() => openRemove(path.id, q.id)} accessibilityLabel={`Remove: ${name}`} title="Remove" data-action="remove" />}
                    </s-stack>
                  </s-table-cell>
                </s-table-row>
              );
              return vehicle?.after === q.id ? [row, <VehicleRow key="vehicle-instead" flow={flow} path={path} title={vehicle.title} onWhen={() => openTiming(path.id, "vehicle")} />] : [row];
            })}
          </s-table-body>
        </s-table>
      </s-stack>
      {path.id === "component" && <ComponentMap flow={flow} onFlow={onFlow} revision={revision} />}
    </s-section>
  );
}

function FlowSettings({ flow, onFlow }: { flow: QuestionFlow; onFlow: (f: QuestionFlow) => void }) {
  const [stop, setStop] = useState(String(flow.settings.stopAtKits));
  useEffect(() => setStop(String(flow.settings.stopAtKits)), [flow.settings.stopAtKits]);
  const n = Number(stop);
  const valid = /^\d{1,2}$/.test(stop.trim()) && n >= 0 && n <= 50;
  const onStop = useCallback(
    (v: string) => {
      setStop(v);
      const x = Number(v);
      if (/^\d{1,2}$/.test(v.trim()) && x >= 0 && x <= 50) onFlow({ ...flow, settings: { ...flow.settings, stopAtKits: x } });
    },
    [flow, onFlow],
  );
  const onCounts = useCallback((v: boolean) => onFlow({ ...flow, settings: { ...flow.settings, showCounts: v } }), [flow, onFlow]);
  return (
    <s-section heading="Flow settings">
      <s-stack gap="base">
        {/* One bordered box per setting, and a switch (approved, step 5). */}
        <FieldBox name="stopAtKits">
          <TextField
            label="Stop asking when this many kits or fewer are left"
            value={stop}
            onChange={onStop}
            error={valid ? undefined : "Enter a whole number from 0 to 50."}
            details="0 = never stop early: every question is asked. Default 3."
          />
        </FieldBox>
        <FieldBox name="showCounts">
          <Switch label="Show kit counts to shoppers" checked={flow.settings.showCounts} onChange={onCounts} />
          <s-text color="subdued">{'e.g. "Car & Truck (49)". Default off.'}</s-text>
        </FieldBox>
      </s-stack>
    </s-section>
  );
}

export function QuestionFlow() {
  const data = useApi<QuestionFlowResponse>("/question-flow");
  const settings = useApi<{ builder: { enabledPaths: string[] } }>("/settings");
  const [tab, setTab] = useState<Tab>("device");
  const [edit, setEdit] = useState<QuestionFlow | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<{ kind: "idle" } | { kind: "saving" } | { kind: "conflict"; message: string } | { kind: "error"; message: string }>({ kind: "idle" });
  const [message, setMessage] = useState<string | null>(null);
  // A picture is being added: saving now would leave it out.
  const [adding, setAdding] = useState(false);

  // The saved list (draft if any, else live) and the revision a save must be based on.
  const saved = data.status === "ready" ? (data.data.draft?.flow ?? data.data.live.flow) : null;
  const revision = data.status === "ready" ? (data.data.draft?.revision ?? data.data.draftRevision) : 0;
  // Start from the saved list on every load (first load, after Save, after Reload).
  useEffect(() => {
    if (saved) setEdit(structuredClone(saved));
  }, [saved]);
  const dirty = !!saved && !!edit && JSON.stringify(edit) !== JSON.stringify(saved);
  const check = edit ? checkFlow(edit) : null;
  const problems = check && !check.ok ? check.problems : [];

  const [hasBar, setHasBar] = useState(true);
  useEffect(() => {
    setHasBar(showSaveBar(SAVE_BAR_ID, dirty));
  }, [dirty]);
  useEffect(() => () => void showSaveBar(SAVE_BAR_ID, false), []);

  // Edit opens in a large pop-up (approved, replacing the panel under the
  // list). Shown from the click itself, never from an effect (lib/modal.ts).
  const openEdit = (id: string, pathId: string = tab) => {
    const p = (edit ?? saved)?.paths.find((x) => x.id === pathId);
    const q = p?.questions.find((x) => x.id === id);
    if (p && q?.own) return openOwn(pathId, formOf(p, q));
    setEditing(id);
    showModal(EDIT_ID);
  };
  const closeEdit = useCallback(() => {
    hideModal(EDIT_ID);
    setEditing(null);
  }, []);
  const onEditHide = useCallback(() => setEditing(null), []);

  // When to ask: its choices stay in the pop-up until Done.
  const [asking, setAsking] = useState<{ path: string; id: string; form: AskForm } | null>(null);
  const openWhen = (pathId: string, id: string) => {
    const p = (edit ?? saved)?.paths.find((x) => x.id === pathId);
    const q = p?.questions.find((x) => x.id === id);
    if (!p || !q) return;
    setAsking({ path: pathId, id, form: formFor(p, q) });
    showModal(WHEN_ID);
  };
  const closeWhen = useCallback(() => {
    hideModal(WHEN_ID);
    setAsking(null);
  }, []);
  const onWhenHide = useCallback(() => setAsking(null), []);

  // The same for make and model, and for the vehicle: one choice per device type.
  const [timing, setTiming] = useState<{ path: string; kind: Timing; chosen: string[] } | null>(null);
  const openTiming = (pathId: string, kind: Timing) => {
    setTiming({ path: pathId, kind, chosen: timingChosen((edit ?? saved)?.paths.find((x) => x.id === pathId), kind) });
    showModal(TIMING_ID);
  };
  const closeTiming = useCallback(() => {
    hideModal(TIMING_ID);
    setTiming(null);
  }, []);
  const onTimingHide = useCallback(() => setTiming(null), []);

  // Staff's own questions: Add and Edit share one pop-up, whose choices stay in it until its button.
  const [making, setMaking] = useState<{ path: string; form: OwnForm } | null>(null);
  // New ones closed without Cancel (Esc, a click beside it), by path: what was written is still there next time.
  const kept = useRef<Record<string, OwnForm>>({});
  const openNow = useRef(making);
  openNow.current = making;
  const openOwn = (pathId: string, form: OwnForm) => {
    setMaking({ path: pathId, form });
    showModal(OWN_ID);
  };
  const openAdd = (pathId: string) => {
    const p = (edit ?? saved)?.paths.find((x) => x.id === pathId);
    if (p) openOwn(pathId, kept.current[pathId] ? withPlace(p, kept.current[pathId]) : newForm(p));
  };
  const closeOwn = useCallback(() => {
    const m = openNow.current;
    if (m?.form.isNew) delete kept.current[m.path];
    openNow.current = null;
    hideModal(OWN_ID);
    setMaking(null);
  }, []);
  const onOwnHide = useCallback(() => {
    const m = openNow.current;
    if (m?.form.isNew) kept.current[m.path] = m.form;
    setMaking(null);
  }, []);
  const [removing, setRemoving] = useState<{ path: string; id: string } | null>(null);
  const openRemove = (pathId: string, id: string) => {
    setRemoving({ path: pathId, id });
    showModal(REMOVE_ID);
  };
  const closeRemove = useCallback(() => {
    hideModal(REMOVE_ID);
    setRemoving(null);
  }, []);
  const onRemoveHide = useCallback(() => setRemoving(null), []);
  const needsDetails = !!making || !!(edit ?? saved)?.paths.some((p) => ownQuestions(p).length);
  const details = useApi<KitDetailsResponse>(needsDetails ? `/question-flow/kit-details?market=US&r=${revision}` : null);

  const onFlow = useCallback((f: QuestionFlow) => {
    setEdit(f);
    setMessage(null);
  }, []);
  const discard = () => {
    if (saved) setEdit(structuredClone(saved));
    closeEdit();
    closeWhen();
    closeTiming();
    closeOwn();
    closeRemove();
    kept.current = {};
    setMessage(null);
    setSaveState({ kind: "idle" });
  };
  const save = () => {
    if (!dirty || !edit || adding || problems.length || saveState.kind === "saving") return;
    setSaveState({ kind: "saving" });
    apiSend("PUT", "/question-flow/draft", { flow: edit, expectedRevision: revision })
      .then(() => {
        setSaveState({ kind: "idle" });
        closeEdit();
        setMessage("Draft saved. Shoppers still see the published version until this draft is published.");
        data.reload();
      })
      .catch((e: Error) =>
        setSaveState(e instanceof ApiError && e.status === 409 ? { kind: "conflict", message: e.message } : { kind: "error", message: e.message }),
      );
  };

  return (
    <s-page inlineSize="large" heading="Question flow">
      {data.status === "outside" && <OutsideAdmin />}
      {data.status === "loading" && <Loading what="Loading the questions…" />}
      {data.status === "error" && <ErrorState message={data.message} onRetry={data.reload} />}
      {data.status === "ready" &&
        (() => {
          const { live, draft, draftProblems, you } = data.data;
          const flow = edit ?? draft?.flow ?? live.flow;
          const enabled = settings.status === "ready" ? settings.data.builder.enabledPaths : null;
          const path = flow.paths.find((p) => p.id === tab);
          return (
            <>
              <ui-save-bar id={SAVE_BAR_ID}>
                {/* "variant" is App Bridge's attribute on the save bar's button (Save Bar API docs). */}
                <button {...{ variant: "primary" }} onClick={save} disabled={saveState.kind === "saving" || adding || problems.length > 0}>
                  Save draft
                </button>
                <button onClick={discard}>Discard</button>
              </ui-save-bar>
              {/* Status badge in Shopify's title bar (App Home v2.0 s-page "accessory" slot: one status badge
                  next to the heading). Approved fix after step 3; the sentence and intro are at the top of the card below. */}
              {draft ? (
                <s-badge slot="accessory" tone="info" data-status-badge>
                  Draft
                </s-badge>
              ) : (
                <s-badge slot="accessory" tone="success" data-status-badge>
                  {`Live v${live.version}`}
                </s-badge>
              )}
              {message && (
                <s-banner tone="success" data-saved>
                  <s-paragraph>{message}</s-paragraph>
                </s-banner>
              )}
              {problems.length > 0 && (
                <s-banner tone="critical" heading="These changes can't be saved yet" data-problems>
                  <s-unordered-list>
                    {problems.slice(0, 10).map((p) => (
                      <s-list-item key={p}>{p}</s-list-item>
                    ))}
                  </s-unordered-list>
                </s-banner>
              )}
              {saveState.kind === "conflict" && (
                <s-banner tone="warning" heading="Not saved" data-conflict>
                  <s-paragraph>{saveState.message}</s-paragraph>
                  <s-button
                    slot="secondary-actions"
                    onClick={() => {
                      setSaveState({ kind: "idle" });
                      setMessage(null);
                      data.reload();
                    }}
                  >
                    Reload the newer draft
                  </s-button>
                </s-banner>
              )}
              {saveState.kind === "error" && <ErrorState message={saveState.message} />}
              {!hasBar && dirty && (
                <s-banner tone="warning" heading="Unsaved changes" data-unsaved>
                  <s-paragraph>Save them as a draft, or Discard to go back. Shoppers see no change until a draft is published.</s-paragraph>
                  <s-button slot="secondary-actions" variant="primary" onClick={save} disabled={problems.length > 0 || adding || undefined} loading={saveState.kind === "saving" || undefined} data-action="save">
                    Save draft
                  </s-button>
                  <s-button slot="secondary-actions" onClick={discard} data-action="discard">
                    Discard
                  </s-button>
                </s-banner>
              )}
              {live.source === "fallback" && (
                <s-banner tone="critical" heading="The saved question list couldn't be read">
                  <s-paragraph>Shoppers are getting the built-in default questions until it can be read again. The details are in the server log.</s-paragraph>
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
              <PublishPanel
                live={live}
                draft={draft}
                revision={revision}
                dirty={dirty}
                onDone={(m) => {
                  closeEdit();
                  setMessage(m);
                  data.reload();
                }}
                onGoTo={(p, q, condition) => {
                  setTab(p as Tab);
                  if (condition) openWhen(p, q);
                  else openEdit(q, p);
                }}
              />
              {/* One card: underline tabs like the Products list (approved, step 1), the tab's content inside. */}
              <s-section padding="none" accessibilityLabel="Questions">
                <s-box padding="base" data-status>
                  <s-stack gap="small-200">
                    <s-text color="subdued">
                      {draft
                        ? `Shoppers see version ${live.version} (published ${when(live.publishedAt)} by ${person(live.publishedBy, you)}). This draft was saved ${when(draft.updatedAt)} by ${person(draft.updatedBy, you)}.`
                        : `Shoppers see version ${live.version}, published ${when(live.publishedAt)} by ${person(live.publishedBy, you)}. There's no draft: changes are saved as a draft first.`}
                    </s-text>
                    {draft && (
                      <s-link href="/tester?view=questions&compare=1" data-preview>
                        Preview in Kit tester: the draft and the live list side by side
                      </s-link>
                    )}
                    <s-text color="subdued">The questions the Builder asks shoppers, in order. Answers with no kits are never offered, and questions that wouldn't change anything are skipped.</s-text>
                  </s-stack>
                </s-box>
                <UnderlineTabs
                  tabs={TABS}
                  selected={tab}
                  onSelect={(t) => {
                    setTab(t);
                    closeEdit();
                  }}
                />
                <s-box padding="base">
              {tab === "history" ? (
                <History
                  revision={revision}
                  hasDraft={!!draft}
                  dirty={dirty}
                  onRestored={(m) => {
                    setMessage(m);
                    data.reload();
                  }}
                />
              ) : tab === "settings" ? (
                <FlowSettings flow={flow} onFlow={onFlow} />
              ) : path ? (
                <PathView path={path} flow={flow} on={enabled ? enabled.includes(path.id) : null} onFlow={onFlow} openEdit={openEdit} openWhen={openWhen} openTiming={openTiming} openAdd={openAdd} openRemove={openRemove} details={details} revision={data.status === "ready" ? data.data.draftRevision : 0} />
              ) : null}
                </s-box>
              </s-section>
              {(() => {
                const p = flow.paths.find((x) => x.id === asking?.path);
                return (
                  <WhenToAsk
                    flow={flow}
                    path={p}
                    q={p?.questions.find((x) => x.id === asking?.id)}
                    form={asking?.form ?? null}
                    revision={data.data.draftRevision}
                    onForm={(form) => setAsking((a) => a && { ...a, form })}
                    onDone={(f) => {
                      onFlow(f);
                      closeWhen();
                    }}
                    onClose={closeWhen}
                    onHide={onWhenHide}
                  />
                );
              })()}
              <TimingPopup
                flow={flow}
                path={flow.paths.find((x) => x.id === timing?.path)}
                kind={timing?.kind ?? null}
                chosen={timing?.chosen ?? []}
                revision={data.data.draftRevision}
                onChosen={(chosen) => setTiming((t) => t && { ...t, chosen })}
                onDone={(f) => {
                  onFlow(f);
                  closeTiming();
                }}
                onClose={closeTiming}
                onHide={onTimingHide}
              />
              <OwnQuestion
                flow={flow}
                path={flow.paths.find((x) => x.id === making?.path)}
                form={making?.form ?? null}
                details={details}
                busy={adding}
                onForm={(change) => setMaking((m) => m && { ...m, form: change(m.form) })}
                onBusy={setAdding}
                onDone={(f) => {
                  const added = making?.form.isNew ? making.form.q.own!.name.en.trim() : null;
                  onFlow(f);
                  if (added)
                    setMessage(
                      making?.form.steers
                        ? `"${added}" is added to this page. Shoppers aren't asked it until a later question uses its answers, with "When to ask".`
                        : `"${added}" is added to this page. Click Save draft, then try it in the Kit tester before you publish.`,
                    );
                  closeOwn();
                }}
                onClose={closeOwn}
                onHide={onOwnHide}
              />
              <RemoveQuestion
                flow={flow}
                pathId={removing?.path}
                q={flow.paths.find((x) => x.id === removing?.path)?.questions.find((x) => x.id === removing?.id)}
                onDone={(f) => {
                  onFlow(f);
                  closeRemove();
                }}
                onClose={closeRemove}
                onHide={onRemoveHide}
              />
              {(() => {
                const editPath = flow.paths.find((p) => p.id === tab);
                const editQ = editPath?.questions.find((q) => q.id === editing);
                const onQuestion = (q: FlowQuestion) =>
                  onFlow({ ...flow, paths: flow.paths.map((p) => (p.id === editPath?.id ? { ...p, questions: p.questions.map((x) => (x.id === q.id ? q : x)) } : p)) });
                return (
                  <Modal id={EDIT_ID} size="large" heading={editQ ? `Edit: ${ruleOf(editQ).name}` : "Edit"} onHide={onEditHide} data-dialog="Edit question">
                    {editQ && editPath && (
                      <s-stack gap="base">
                        {problems.length > 0 && (
                          <s-banner tone="critical" heading="These changes can't be saved yet" data-edit-problems>
                            <s-unordered-list>
                              {problems.slice(0, 10).map((p) => (
                                <s-list-item key={p}>{p}</s-list-item>
                              ))}
                            </s-unordered-list>
                          </s-banner>
                        )}
                        <EditQuestion key={editQ.id} q={editQ} pathId={editPath.id} revision={data.data.draftRevision} onChange={onQuestion} onBusy={setAdding} />
                      </s-stack>
                    )}
                    <s-button slot="primary-action" variant="primary" onClick={closeEdit} disabled={adding || undefined} data-action="close-edit">
                      Done
                    </s-button>
                  </Modal>
                );
              })()}
            </>
          );
        })()}
    </s-page>
  );
}
