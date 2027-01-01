import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { sortAnswers, type AdminAnswer } from "../../../engine/questions/answers";
import { FACTS, type AnswerPicture, type FlowQuestion, type SortMode } from "../../../engine/questions/flow";
import { DragHandle, markStyle, useDragSort } from "../../components/DragSort";
import { Select } from "../../components/Select";
import { TextField } from "../../components/TextField";
import { apiGet, pickPictureId, toast } from "../../lib/api";
import { useApi } from "../../lib/useApi";
import { PageBar } from "../products/ListControls";
import { hideImpact } from "./hide-impact";
import { MakeModel } from "./MakeModel";
import type { AnswersResponse } from "./types";

// Admin screen 9, step 3b: a question's answers, inside its Edit panel.
// Short lists (Device type, Where, Exact spot…): rename, pin, hide, sort, picture.
// Long lists (Make, Model, Year): sort, search, hide. Kit counts and "only
// here" come from the server for the last SAVED draft; wording, pins and
// hides show the changes on this page straight away.

const PAGE = 50;
const canon = (s: string) => s.trim().toLowerCase();
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

const SORTS: Record<"short" | "long", Array<{ value: SortMode; label: string }>> = {
  short: [
    { value: "pinned_then_count", label: "Pinned first, then most kits" },
    { value: "pinned_then_az", label: "Pinned first, then A–Z" },
  ],
  long: [
    { value: "az", label: "A–Z" },
    { value: "count", label: "Most kits first" },
  ],
};
const sortsFor = (q: FlowQuestion) => {
  const rule = FACTS[q.uses];
  return q.uses === "vehicle.year" ? [...SORTS.long, { value: "newest_year" as SortMode, label: "Newest year first" }] : SORTS[rule.list];
};

type Settings = FlowQuestion["answers"];

export function Answers({
  pathId,
  q,
  onChange,
  revision,
  onBusy,
}: {
  pathId: string;
  q: FlowQuestion;
  onChange: (q: FlowQuestion) => void;
  revision: number;
  /** True while a picture is being chosen: the page holds Done and Save draft until it's in. */
  onBusy: (busy: boolean) => void;
}) {
  const rule = FACTS[q.uses];
  const long = rule.list === "long";
  const [market, setMarket] = useState<"US" | "CA">("US");
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [offset, setOffset] = useState(0);
  const [confirm, setConfirm] = useState<AdminAnswer | null>(null);
  const [renaming, setRenaming] = useState<AdminAnswer | null>(null);

  // Search after a short pause in typing, from the first page.
  useEffect(() => {
    const t = setTimeout(() => {
      setQuery(search.trim());
      setOffset(0);
    }, 300);
    return () => clearTimeout(t);
  }, [search]);

  const base = `/question-flow/answers?path=${encodeURIComponent(pathId)}&question=${encodeURIComponent(q.id)}&market=${market}&r=${revision}`;
  const data = useApi<AnswersResponse>(long ? `${base}&search=${encodeURIComponent(query)}&offset=${offset}&limit=${PAGE}` : base);

  const s = q.answers;
  const set = useCallback((patch: Partial<Settings>) => onChange({ ...q, answers: { ...q.answers, ...patch } }), [q, onChange]);
  const labelKey = (v: string) => Object.keys(s.labels).find((k) => canon(k) === canon(v));
  const pictureKey = (v: string) => Object.keys(s.pictures ?? {}).find((k) => canon(k) === canon(v));
  const pictureOf = (a: AdminAnswer): AnswerPicture | undefined => (a.noValue ? s.noValuePicture : s.pictures?.[pictureKey(a.ramValue) ?? ""]);
  const pinIdx = (v: string) => {
    const i = s.pinned.findIndex((p) => canon(p) === canon(v));
    return i === -1 ? null : i + 1;
  };
  const isHidden = (v: string) => s.hidden.some((h) => canon(h) === canon(v));
  const without = (list: string[], v: string) => list.filter((x) => canon(x) !== canon(v));
  // Drag to change the pinned order (approved): only pinned answers have a handle and take a drop;
  // positions are the pin numbers (Pinned 1 = 0). The up / down buttons stay.
  const pinSort = useDragSort({
    group: `pins-${q.id}`,
    onMove: (from, to) => {
      const list = [...s.pinned];
      const [moved] = list.splice(from, 1);
      list.splice(to, 0, moved);
      set({ pinned: list });
    },
  });

  // The server's counts, with this page's unsaved wording, pins and hides.
  const rows = useMemo(() => {
    if (data.status !== "ready") return [];
    const out = data.data.answers.map((a): AdminAnswer => {
      if (a.noValue) return { ...a, label: s.noValueOption?.en?.trim() || a.label, hasPicture: !!s.noValuePicture };
      const k = labelKey(a.ramValue);
      const wording = k ? s.labels[k].en.trim() : "";
      return { ...a, label: wording || a.ramValue, renamed: !!wording, hasPicture: !!pictureKey(a.ramValue), pinned: pinIdx(a.ramValue), hidden: isHidden(a.ramValue) };
    });
    return long ? out : sortAnswers(out, s.sort);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, s, long]);

  /** One row's identity (the same answer can show twice in a long list, with different context). */
  const keyOf = (a: AdminAnswer) => (a.noValue ? "\u0000no-type" : canon(a.ramValue) + "|" + a.context.join());
  const togglePin = (a: AdminAnswer) => set({ pinned: a.pinned ? without(s.pinned, a.ramValue) : [...s.pinned, a.ramValue] });
  const movePin = (a: AdminAnswer, by: -1 | 1) => {
    const list = [...s.pinned];
    const i = list.findIndex((p) => canon(p) === canon(a.ramValue));
    const j = i + by;
    if (i < 0 || j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    set({ pinned: list });
  };
  const hide = (a: AdminAnswer) => {
    set({ hidden: [...without(s.hidden, a.ramValue), a.ramValue], pinned: without(s.pinned, a.ramValue) });
    setConfirm(null);
  };
  const show = (v: string) => set({ hidden: without(s.hidden, v) });
  /** The settings with this answer's picture set (or removed); "pictures" is left out when there are none. */
  const withPicture = (a: AdminAnswer, picture: AnswerPicture | null): Partial<Settings> => {
    if (a.noValue) return { noValuePicture: picture ?? undefined };
    const pictures = { ...(s.pictures ?? {}) };
    const k = pictureKey(a.ramValue);
    // Same spelling: changed in place, so changing it back isn't seen as an unsaved change.
    if (k && (!picture || k !== a.ramValue)) delete pictures[k];
    if (picture) pictures[a.ramValue] = picture;
    return { pictures: Object.keys(pictures).length ? pictures : undefined };
  };
  // The picker and Shopify's answer take a moment: apply the picture to the settings as they are THEN, not as they were at the click.
  const applyPicture = useRef<(a: AdminAnswer, p: AnswerPicture | null) => void>(() => {});
  applyPicture.current = (a, p) => set(withPicture(a, p));
  // Closed meanwhile (Esc, Discard): the picture must not bring back this pop-up's old copy of the questions.
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const [picking, setPicking] = useState<string | null>(null);
  const [pictureError, setPictureError] = useState<{ key: string; message: string } | null>(null);
  const choosePicture = async (a: AdminAnswer) => {
    if (picking) return;
    const key = keyOf(a);
    setPicking(key);
    onBusy(true);
    setPictureError(null);
    try {
      const id = await pickPictureId(pictureOf(a)?.id);
      if (!id) return;
      const { picture } = await apiGet<{ picture: AnswerPicture }>(`/question-flow/picture?id=${encodeURIComponent(id)}`);
      if (mounted.current) applyPicture.current(a, picture);
      else toast("The picture wasn't added, because the question was closed first.", true);
    } catch (e) {
      if (!mounted.current) toast((e as Error).message, true);
      setPictureError({ key, message: (e as Error).message });
    } finally {
      setPicking(null);
      onBusy(false);
    }
  };
  const clear = (a: AdminAnswer) => {
    const labels = { ...s.labels };
    const k = labelKey(a.ramValue);
    if (k) delete labels[k];
    set({ pinned: without(s.pinned, a.ramValue), hidden: without(s.hidden, a.ramValue), labels, ...withPicture(a, null) });
  };
  const rename = (a: AdminAnswer, text: string) => {
    if (a.noValue) {
      set({ noValueOption: { ...(s.noValueOption ?? {}), en: text } as Settings["noValueOption"] });
      return;
    }
    const labels = { ...s.labels };
    const k = labelKey(a.ramValue);
    if (k) delete labels[k];
    if (text.trim()) labels[a.ramValue] = { en: text } as Settings["labels"][string];
    set({ labels });
  };
  const onSort = useCallback((v: string) => set({ sort: v as SortMode }), [set]);
  const onMarket = useCallback((v: string) => setMarket(v === "CA" ? "CA" : "US"), []);
  const renameText = renaming ? (renaming.noValue ? (s.noValueOption?.en ?? "") : (s.labels[labelKey(renaming.ramValue) ?? ""]?.en ?? "")) : "";
  const onRenameText = useCallback((v: string) => renaming && rename(renaming, v), [renaming, rename]);

  return (
    <s-section heading="Answers" data-answers={q.id}>
      <s-stack gap="base">
        <s-paragraph>
          {long
            ? `${rule.name} is a long list that changes with every RAM import: it can be sorted, searched and entries hidden, but not renamed or pinned.`
            : "Rename, pin or hide answers, and choose the picture on each answer's card. Answers come from RAM's data; staff wording goes on top of RAM's own."}
        </s-paragraph>
        <s-stack direction="inline" gap="base">
          <Select label="Answer order" value={s.sort} options={sortsFor(q)} onChange={onSort} />
          <Select
            label="Count kits for"
            value={market}
            options={[
              { value: "US", label: "United States" },
              { value: "CA", label: "Canada" },
            ]}
            onChange={onMarket}
          />
        </s-stack>
        {!long && (
          <s-text color="subdued" data-pictures-note>
            Pictures come from Shopify's Files. Best size: square, 400 × 400 or larger. Without one, shoppers see the Builder's own drawing, or a grey placeholder.{q.uses === "device.type" && pathId === "device" ? " The homepage buttons use these pictures too." : ""}
          </s-text>
        )}
        <s-text color="subdued" data-counts-note>
          Kit counts are for the last saved draft. After you change a hide, the counts update when you click Save draft.
        </s-text>

        {long && <TextField label={`Search ${rule.name.toLowerCase()}s`} value={search} onChange={setSearch} placeholder={q.uses === "vehicle.year" ? "e.g. 2024" : "e.g. iPhone"} />}

        {data.status === "loading" && <s-text>Loading answers…</s-text>}
        {data.status === "error" && (
          <s-banner tone="critical" heading="The answers couldn't be loaded">
            <s-stack gap="small">
              <s-paragraph>{data.message}</s-paragraph>
              <s-button onClick={data.reload}>Try again</s-button>
            </s-stack>
          </s-banner>
        )}

        {data.status === "ready" && (
          <>
            <s-text data-answers-summary>
              {long
                ? `${plural(data.data.total, "answer")}${data.data.search ? ` match "${data.data.search}"` : ""}. ${plural(data.data.items, "kit")} on this path.`
                : `${plural(rows.filter((r) => !r.noKits).length, "answer")} with kits${rows.some((r) => r.noKits) ? `, ${rows.filter((r) => r.noKits).length} with none right now` : ""}. ${plural(data.data.items, "kit")} on this path.`}
            </s-text>
            <s-table>
              <s-table-header-row>
                <s-table-header listSlot="primary">What shoppers read</s-table-header>
                {!long && <s-table-header>Picture</s-table-header>}
                <s-table-header format="numeric">Kits now</s-table-header>
                <s-table-header>Status</s-table-header>
                <s-table-header>Actions</s-table-header>
              </s-table-header-row>
              <s-table-body>
                {rows.map((a) => {
                  const rowKey = keyOf(a);
                  const isRenaming = !long && !!renaming && keyOf(renaming) === rowKey;
                  const isConfirming = !!confirm && keyOf(confirm) === rowKey;
                  const pinnedRows = rows.filter((r) => r.pinned);
                  return (
                    <s-table-row key={rowKey} data-answer={a.noValue ? "(no type)" : a.ramValue} data-no-kits={a.noKits || undefined} {...(a.pinned ? pinSort.rowProps(a.pinned - 1) : {})}>
                      <s-table-cell>
                        <s-stack gap="small-300">
                          {a.pinned ? (
                            <s-stack direction="inline" gap="small-200" alignItems="center">
                              <DragHandle name={a.label} onPointerDown={pinSort.start(a.pinned - 1)} />
                              <div data-drop-mark={pinSort.mark(a.pinned - 1) ?? undefined} style={markStyle(pinSort.mark(a.pinned - 1))}>
                                <s-text color={a.noKits ? "subdued" : undefined}>{a.label}</s-text>
                              </div>
                            </s-stack>
                          ) : (
                            <s-text color={a.noKits ? "subdued" : undefined}>{a.label}</s-text>
                          )}
                          {/* RAM's own value, in grey under the wording when they differ (it was its own column). */}
                          {!long && (a.noValue || a.label !== a.ramValue) && (
                            <s-text color="subdued" data-ram-value>
                              RAM's value: {a.noValue ? "(no type given)" : a.ramValue}
                            </s-text>
                          )}
                          {a.context.length > 0 && <s-text color="subdued">{a.context.join(", ")}</s-text>}
                          {/* The wording box and "Hide this answer?" open inside the row that was clicked (approved fix),
                              so they're where staff are looking and the rows above don't move. */}
                          {isRenaming && renaming && (
                            <s-box padding="base" border="base" borderRadius="large" data-renaming={renaming.noValue ? "(no type)" : renaming.ramValue}>
                              <s-stack gap="small">
                                <TextField
                                  label={renaming.noValue ? "Wording for devices RAM gives no type for" : `What shoppers read for "${renaming.ramValue}"`}
                                  value={renameText}
                                  onChange={onRenameText}
                                  details={renaming.noValue ? "Up to 80 characters." : `Up to 80 characters. Leave empty to use RAM's wording ("${renaming.ramValue}").`}
                                />
                                <s-stack direction="inline" gap="small">
                                  <s-button onClick={() => setRenaming(null)} data-action="rename-done">
                                    Done
                                  </s-button>
                                </s-stack>
                              </s-stack>
                            </s-box>
                          )}
                          {isConfirming && confirm && (
                            <s-box padding="base" border="base" borderRadius="large" background="subdued" data-confirm-hide>
                              <s-stack gap="small">
                                <s-text type="strong">Hide this answer?</s-text>
                                <s-paragraph>{hideImpact(q, confirm)}</s-paragraph>
                                <s-stack direction="inline" gap="small">
                                  <s-button variant="primary" onClick={() => hide(confirm)} data-action="confirm-hide">
                                    Hide it
                                  </s-button>
                                  <s-button onClick={() => setConfirm(null)} data-action="cancel-hide">
                                    Cancel
                                  </s-button>
                                </s-stack>
                              </s-stack>
                            </s-box>
                          )}
                        </s-stack>
                      </s-table-cell>
                      {!long && (
                        <s-table-cell>
                          <s-stack gap="small-300">
                            <s-stack direction="inline" gap="small-300" alignItems="center">
                              {/* The answer's name is beside it, so the picture itself has no text of its own. */}
                              <s-thumbnail src={pictureOf(a) ? smallPicture(pictureOf(a)!.url) : undefined} alt="" size="small" data-picture={pictureOf(a) ? "image" : "placeholder"} />
                              <s-button
                                variant="tertiary"
                                onClick={() => void choosePicture(a)}
                                loading={picking === rowKey || undefined}
                                disabled={(!!picking && picking !== rowKey) || undefined}
                                data-action="picture"
                                accessibilityLabel={`${a.hasPicture ? "Change" : "Choose"} picture: ${a.label}`}
                              >
                                {a.hasPicture ? "Change" : "Choose picture"}
                              </s-button>
                              {a.hasPicture && <IconAction icon="delete" tip="Remove picture" onClick={() => set(withPicture(a, null))} disabled={!!picking} action="picture-remove" label={`Remove picture: ${a.label}`} />}
                            </s-stack>
                            {pictureError?.key === rowKey && (
                              <s-text tone="critical" data-picture-error>
                                {pictureError.message}
                              </s-text>
                            )}
                          </s-stack>
                        </s-table-cell>
                      )}
                      <s-table-cell>{a.kits.toLocaleString("en-US")}</s-table-cell>
                      <s-table-cell>
                        <s-stack direction="inline" gap="small-300">
                          {a.noKits && <s-badge>No kits right now. Shoppers don't see this.</s-badge>}
                          {a.pinned && <s-badge tone="info">Pinned {a.pinned}</s-badge>}
                          {a.hidden && <s-badge tone="warning">Hidden</s-badge>}
                          {a.renamed && <s-badge>Renamed</s-badge>}
                          {a.noValue && <s-badge>Always last</s-badge>}
                        </s-stack>
                      </s-table-cell>
                      <s-table-cell>
                        {/* One line (approved fix): Rename, Pin and Show as plain-text buttons; icons, each with a tooltip, for order and hide. */}
                        <s-stack direction="inline" gap="small-300" alignItems="center">
                          {a.noKits ? (
                            (a.pinned || a.hidden || a.renamed || a.hasPicture) && (
                              <s-button variant="tertiary" onClick={() => clear(a)} data-action="clear" accessibilityLabel={`Remove settings: ${a.label}`}>
                                Remove its settings
                              </s-button>
                            )
                          ) : (
                            <>
                              {!long && (
                                <s-button variant="tertiary" onClick={() => setRenaming(isRenaming ? null : a)} data-action="rename" accessibilityLabel={`Rename: ${a.label}`}>
                                  Rename
                                </s-button>
                              )}
                              {!long && !a.noValue && (
                                <s-button
                                  variant="tertiary"
                                  onClick={() => togglePin(a)}
                                  disabled={(a.hidden && !a.pinned) || undefined}
                                  title={a.hidden && !a.pinned ? "Show it first: a hidden answer can't be pinned." : undefined}
                                  data-action="pin"
                                  accessibilityLabel={`${a.pinned ? "Unpin" : "Pin"}: ${a.label}`}
                                >
                                  {a.pinned ? "Unpin" : "Pin"}
                                </s-button>
                              )}
                              {a.pinned && (
                                <>
                                  <IconAction icon="arrow-up" tip="Move up" onClick={() => movePin(a, -1)} disabled={a.pinned === 1} action="pin-up" label={`Move up: ${a.label}`} />
                                  <IconAction icon="arrow-down" tip="Move down" onClick={() => movePin(a, 1)} disabled={a.pinned === pinnedRows.length} action="pin-down" label={`Move down: ${a.label}`} />
                                </>
                              )}
                              {!a.noValue &&
                                (a.hidden ? (
                                  <s-button variant="tertiary" onClick={() => show(a.ramValue)} data-action="show" accessibilityLabel={`Show: ${a.label}`}>
                                    Show
                                  </s-button>
                                ) : (
                                  <IconAction icon="hide" tip="Hide" onClick={() => setConfirm(isConfirming ? null : a)} action="hide" label={`Hide: ${a.label}`} />
                                ))}
                            </>
                          )}
                        </s-stack>
                      </s-table-cell>
                    </s-table-row>
                  );
                })}
              </s-table-body>
            </s-table>
            {rows.length === 0 && <s-paragraph>{long && data.data.search ? `Nothing matches "${data.data.search}".` : "This question has no answers in RAM's data right now."}</s-paragraph>}

            {long && data.data.total > PAGE && (
              <PageBar page={Math.floor(offset / PAGE) + 1} pageSize={PAGE} total={data.data.total} disabled={false} onPrevious={() => setOffset(Math.max(0, offset - PAGE))} onNext={() => setOffset(offset + PAGE)} />
            )}

          </>
        )}

        {data.status === "ready" && data.data.makeModel && <MakeModel rows={data.data.makeModel} labelOf={(v) => s.labels[labelKey(v) ?? ""]?.en.trim() || v} chosen={s.modelWhenNeeded ?? []} onChange={(list) => set({ modelWhenNeeded: list.length ? list : undefined })} />}

        {long && s.hidden.length > 0 && (
          <s-stack gap="small" data-hidden-list>
            <s-text>Hidden {rule.name.toLowerCase()}s ({s.hidden.length}):</s-text>
            <s-stack direction="inline" gap="small">
              {s.hidden.map((v) => (
                <s-button key={v} onClick={() => show(v)} data-action="show-hidden" accessibilityLabel={`Show: ${v}`}>
                  Show "{v}"
                </s-button>
              ))}
            </s-stack>
          </s-stack>
        )}
      </s-stack>
    </s-section>
  );
}

/** A small copy for the list (Shopify's picture servers resize by "width"). */
const smallPicture = (url: string) => `${url}${url.includes("?") ? "&" : "?"}width=80`;

/** A small icon button with its name in a tooltip (App Home v2.0: s-tooltip + interestFor; mouse only, so the name is also its accessibility label). */
function IconAction({ icon, tip, label, action, disabled, onClick }: { icon: string; tip: string; label: string; action: string; disabled?: boolean; onClick: () => void }) {
  const id = `tip-${useId().replace(/:/g, "")}`;
  return (
    <>
      <s-button variant="tertiary" icon={icon} onClick={onClick} disabled={disabled || undefined} interestFor={id} accessibilityLabel={label} data-action={action} />
      <s-tooltip id={id}>{tip}</s-tooltip>
    </>
  );
}
