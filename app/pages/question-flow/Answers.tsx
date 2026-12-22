import { useCallback, useEffect, useMemo, useState } from "react";
import { sortAnswers, type AdminAnswer } from "../../../engine/questions/answers";
import { FACTS, type FlowQuestion, type SortMode } from "../../../engine/questions/flow";
import { Select } from "../../components/Select";
import { TextField } from "../../components/TextField";
import { useApi } from "../../lib/useApi";
import { hideImpact } from "./hide-impact";
import type { AnswersResponse } from "./types";

// Admin screen 9, step 3b: a question's answers, inside its Edit panel.
// Short lists (Device type, Where, Exact spot…): rename, pin, hide, sort.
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

export function Answers({ pathId, q, onChange, revision }: { pathId: string; q: FlowQuestion; onChange: (q: FlowQuestion) => void; revision: number }) {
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
  const pinIdx = (v: string) => {
    const i = s.pinned.findIndex((p) => canon(p) === canon(v));
    return i === -1 ? null : i + 1;
  };
  const isHidden = (v: string) => s.hidden.some((h) => canon(h) === canon(v));
  const without = (list: string[], v: string) => list.filter((x) => canon(x) !== canon(v));

  // The server's counts, with this page's unsaved wording, pins and hides.
  const rows = useMemo(() => {
    if (data.status !== "ready") return [];
    const out = data.data.answers.map((a): AdminAnswer => {
      if (a.noValue) return { ...a, label: s.noValueOption?.en?.trim() || a.label };
      const k = labelKey(a.ramValue);
      const wording = k ? s.labels[k].en.trim() : "";
      return { ...a, label: wording || a.ramValue, renamed: !!wording, pinned: pinIdx(a.ramValue), hidden: isHidden(a.ramValue) };
    });
    return long ? out : sortAnswers(out, s.sort);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, s, long]);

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
  const clear = (a: AdminAnswer) => {
    const labels = { ...s.labels };
    const k = labelKey(a.ramValue);
    if (k) delete labels[k];
    set({ pinned: without(s.pinned, a.ramValue), hidden: without(s.hidden, a.ramValue), labels });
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
            : "Rename, pin or hide answers. Answers come from RAM's data; staff wording goes on top of RAM's own."}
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
        <s-text color="subdued" data-counts-note>
          Kit counts are for the last saved draft. After you change a hide, the counts update when you click Save draft.
        </s-text>

        {long && <TextField label={`Search ${rule.name.toLowerCase()}s`} value={search} onChange={setSearch} placeholder={q.uses === "vehicle.year" ? "e.g. 2024" : "e.g. iPhone"} />}

        {confirm && (
          <s-banner tone="warning" heading="Hide this answer?" data-confirm-hide>
            <s-stack gap="small">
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
          </s-banner>
        )}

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
                {!long && <s-table-header>RAM's value</s-table-header>}
                <s-table-header format="numeric">Kits now</s-table-header>
                <s-table-header>Status</s-table-header>
                <s-table-header>Actions</s-table-header>
              </s-table-header-row>
              <s-table-body>
                {rows.map((a) => {
                  const rowKey = a.noValue ? "\u0000no-type" : canon(a.ramValue) + "|" + a.context.join();
                  const pinnedRows = rows.filter((r) => r.pinned);
                  return (
                    <s-table-row key={rowKey} data-answer={a.noValue ? "(no type)" : a.ramValue} data-no-kits={a.noKits || undefined}>
                      <s-table-cell>
                        <s-stack gap="small-300">
                          <s-text color={a.noKits ? "subdued" : undefined}>{a.label}</s-text>
                          {a.context.length > 0 && <s-text color="subdued">{a.context.join(", ")}</s-text>}
                        </s-stack>
                      </s-table-cell>
                      {!long && (
                        <s-table-cell>
                          <s-text color="subdued">{a.noValue ? "(no type given)" : a.ramValue}</s-text>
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
                        <s-stack direction="inline" gap="small-300">
                          {a.noKits ? (
                            (a.pinned || a.hidden || a.renamed) && (
                              <s-button onClick={() => clear(a)} data-action="clear" accessibilityLabel={`Remove settings: ${a.label}`}>
                                Remove its settings
                              </s-button>
                            )
                          ) : (
                            <>
                              {!long && (
                                <s-button onClick={() => setRenaming(renaming && canon(renaming.ramValue) === canon(a.ramValue) && renaming.noValue === a.noValue ? null : a)} data-action="rename" accessibilityLabel={`Rename: ${a.label}`}>
                                  Rename
                                </s-button>
                              )}
                              {!long && !a.noValue && (
                                <s-button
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
                                  <s-button onClick={() => movePin(a, -1)} disabled={a.pinned === 1 || undefined} data-action="pin-up" accessibilityLabel={`Move up: ${a.label}`}>
                                    Move up
                                  </s-button>
                                  <s-button onClick={() => movePin(a, 1)} disabled={a.pinned === pinnedRows.length || undefined} data-action="pin-down" accessibilityLabel={`Move down: ${a.label}`}>
                                    Move down
                                  </s-button>
                                </>
                              )}
                              {!a.noValue &&
                                (a.hidden ? (
                                  <s-button onClick={() => show(a.ramValue)} data-action="show" accessibilityLabel={`Show: ${a.label}`}>
                                    Show
                                  </s-button>
                                ) : (
                                  <s-button onClick={() => setConfirm(a)} data-action="hide" accessibilityLabel={`Hide: ${a.label}`}>
                                    Hide
                                  </s-button>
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
              <s-stack direction="inline" gap="small" alignItems="center">
                <s-button onClick={() => setOffset(Math.max(0, offset - PAGE))} disabled={offset === 0 || undefined} data-action="prev-page">
                  Previous
                </s-button>
                <s-text>
                  {offset + 1}–{Math.min(offset + PAGE, data.data.total)} of {data.data.total.toLocaleString("en-US")}
                </s-text>
                <s-button onClick={() => setOffset(offset + PAGE)} disabled={offset + PAGE >= data.data.total || undefined} data-action="next-page">
                  Next
                </s-button>
              </s-stack>
            )}

            {renaming && !long && (
              <s-box padding="base" borderWidth="small" borderColor="base" borderRadius="base" data-renaming={renaming.noValue ? "(no type)" : renaming.ramValue}>
                <s-stack gap="small">
                  <TextField
                    label={renaming.noValue ? 'Wording for devices RAM gives no type for' : `What shoppers read for "${renaming.ramValue}"`}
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
          </>
        )}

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
