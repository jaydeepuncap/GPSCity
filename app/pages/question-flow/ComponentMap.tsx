import { useCallback, useMemo, useState } from "react";
import { checkFlow, type ComponentGroup, type QuestionFlow } from "../../../engine/questions/flow";
import { Checkbox } from "../../components/Checkbox";
import { Select } from "../../components/Select";
import { TextField } from "../../components/TextField";
import { useApi } from "../../lib/useApi";
import { PageBar } from "../products/ListControls";
import { newGroupId, withGroups } from "./component-groups";
import type { ComponentTypesResponse } from "./types";

// Admin screen 9, step 4b: which of RAM's part types each component group
// shoppers see holds. Create, rename, merge groups; add or remove part types;
// the part types in no group. Changes go into the draft like the rest of the
// screen. Part counts come from the server for the last SAVED draft.

const fmt = (n: number) => n.toLocaleString("en-US");
/** Unmapped part types per page (approved: pages of 10, one line per row). */
const UNMAPPED_PAGE = 10;

type Editor = { kind: "create" } | { kind: "rename"; id: string } | { kind: "merge"; id: string } | null;

export function ComponentMap({ flow, onFlow, revision }: { flow: QuestionFlow; onFlow: (f: QuestionFlow) => void; revision: number }) {
  const data = useApi<ComponentTypesResponse>(`/question-flow/component-types?r=${revision}`);
  const [editor, setEditor] = useState<Editor>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [mergeInto, setMergeInto] = useState("");
  const [addTo, setAddTo] = useState<Record<string, string>>({});
  const [unmappedFrom, setUnmappedFrom] = useState(0);
  const groups = flow.componentGroups;

  // Parts per RAM part type, and each saved group's part count (a part counts once).
  const counts = useMemo(() => {
    const byLabel = new Map<string, number>();
    const savedGroups = new Map<string, { labels: string; parts: number }>();
    if (data.status === "ready") {
      for (const g of data.data.groups) {
        for (const l of g.labels) byLabel.set(l.label, l.parts);
        savedGroups.set(g.id, { labels: [...g.labels.map((l) => l.label)].sort().join("\u0000"), parts: g.parts });
      }
      for (const u of data.data.unmapped) byLabel.set(u.label, u.parts);
    }
    return { byLabel, savedGroups };
  }, [data]);

  const inAGroup = new Set(groups.flatMap((g) => g.ramLabels));
  const unmapped = [...counts.byLabel]
    .filter(([label, parts]) => parts > 0 && !inAGroup.has(label))
    .map(([label, parts]) => ({ label, parts }))
    .sort((a, b) => b.parts - a.parts || a.label.localeCompare(b.label, "en"));
  // After an Add empties the last page, show the page before it.
  const unmappedStart = Math.min(unmappedFrom, Math.max(0, Math.floor((unmapped.length - 1) / UNMAPPED_PAGE) * UNMAPPED_PAGE));
  const groupParts = (g: ComponentGroup): string => {
    const saved = counts.savedGroups.get(g.id);
    return saved && saved.labels === [...g.ramLabels].sort().join("\u0000") ? fmt(saved.parts) : "Save draft to count";
  };

  /** Apply a change if the checker allows it; else say why. */
  const change = (next: ComponentGroup[]): boolean => {
    const f = withGroups(flow, next);
    const checked = checkFlow(f);
    if (!checked.ok) {
      setProblem(checked.problems[0]);
      return false;
    }
    setProblem(null);
    onFlow(f);
    return true;
  };
  const close = () => {
    setEditor(null);
    setNewName("");
    setPicked([]);
    setMergeInto("");
  };

  const removeLabel = (g: ComponentGroup, label: string) => change(groups.map((x) => (x.id === g.id ? { ...x, ramLabels: x.ramLabels.filter((l) => l !== label) } : x)));
  const addLabel = (label: string) => {
    const id = addTo[label];
    if (!id) return;
    if (change(groups.map((x) => (x.id === id ? { ...x, ramLabels: [...x.ramLabels, label] } : x)))) setAddTo((a) => ({ ...a, [label]: "" }));
  };
  const create = () => {
    const name = newName.trim();
    if (!name || !picked.length) return;
    if (change([...groups, { id: newGroupId(name, groups.map((g) => g.id)), name: { en: name } as ComponentGroup["name"], ramLabels: [...picked] }])) close();
  };
  const merge = (from: ComponentGroup) => {
    const into = groups.find((g) => g.id === mergeInto);
    if (!into) return;
    if (change(groups.filter((g) => g.id !== from.id).map((g) => (g.id === into.id ? { ...g, ramLabels: [...g.ramLabels, ...from.ramLabels] } : g)))) close();
  };

  const editing = editor && editor.kind !== "create" ? groups.find((g) => g.id === editor.id) : undefined;
  const onRename = useCallback(
    (v: string) => {
      if (!editing) return;
      onFlow(withGroups(flow, groups.map((g) => (g.id === editing.id ? { ...g, name: { ...g.name, en: v } } : g))));
    },
    [editing, flow, groups, onFlow],
  );
  const onNewName = useCallback((v: string) => setNewName(v), []);
  const onMergeInto = useCallback((v: string) => setMergeInto(v), []);

  return (
    <s-section data-component-map>
      <s-stack gap="base">
        {/* Heading line with "Create group" on the right; its form opens just under it (approved, step 6). */}
        <s-grid gridTemplateColumns="1fr auto" alignItems="center">
          <s-heading>Component types</s-heading>
          <s-button
            icon="plus"
            onClick={() => {
              close();
              setEditor(editor?.kind === "create" ? null : { kind: "create" });
            }}
            data-action="create-group"
          >
            Create group
          </s-button>
        </s-grid>
        <s-text color="subdued">
          Shoppers on the Component path first choose a type. Each type groups one or more of RAM's part types. A part type can be in one group only. Changes stay in the
          draft until it's published.
        </s-text>
        {editor?.kind === "create" && (
          <s-box padding="base" border="base" borderRadius="large" data-editor="create">
            <s-stack gap="small">
              <TextField label="Name shoppers see" value={newName} onChange={onNewName} details="Up to 80 characters, e.g. Docks." />
              <s-text>RAM part types in it (from the ones in no group):</s-text>
              {unmapped.length === 0 && <s-text color="subdued">Every RAM part type is already in a group.</s-text>}
              {unmapped.map((u) => (
                <Checkbox
                  key={u.label}
                  label={`${u.label} (${fmt(u.parts)})`}
                  checked={picked.includes(u.label)}
                  onChange={(on: boolean) => setPicked((p) => (on ? [...p, u.label] : p.filter((x) => x !== u.label)))}
                />
              ))}
              <s-stack direction="inline" gap="small">
                <s-button variant="primary" onClick={create} disabled={!newName.trim() || !picked.length || undefined} data-action="confirm-create">
                  Create group
                </s-button>
                <s-button onClick={close} data-action="editor-cancel">
                  Cancel
                </s-button>
              </s-stack>
            </s-stack>
          </s-box>
        )}
        <s-text color="subdued">Part counts are for the last saved draft (United States). After a change, they update when you click Save draft.</s-text>
        {problem && (
          <s-banner tone="critical" heading="That change isn't allowed" data-map-problem>
            {problem}
          </s-banner>
        )}
        {data.status === "error" && (
          <s-banner tone="critical" heading="The part counts couldn't be loaded">
            <s-stack gap="small">
              <s-paragraph>{data.message} You can still change the groups.</s-paragraph>
              <s-button onClick={data.reload}>Try again</s-button>
            </s-stack>
          </s-banner>
        )}

        <s-table>
          <s-table-header-row>
            <s-table-header listSlot="primary">Shoppers see</s-table-header>
            <s-table-header>RAM's part types in it</s-table-header>
            <s-table-header format="numeric">Parts</s-table-header>
            <s-table-header>Actions</s-table-header>
          </s-table-header-row>
          <s-table-body>
            {groups.map((g) => (
              <s-table-row key={g.id} data-group={g.id}>
                <s-table-cell>
                  {/* Rename and Merge open inside the group's row (approved, step 6). */}
                  <s-stack gap="small">
                    <s-text type="strong">{g.name.en}</s-text>
                    {editor?.kind === "rename" && editor.id === g.id && editing && (
                      <s-box padding="base" border="base" borderRadius="large" data-editor="rename">
                        <s-stack gap="small">
                          <TextField label={`Name shoppers see for "${editing.ramLabels.join(", ")}"`} value={editing.name.en} onChange={onRename} details="Up to 80 characters." />
                          <s-stack direction="inline" gap="small">
                            <s-button onClick={close} data-action="editor-done">
                              Done
                            </s-button>
                          </s-stack>
                        </s-stack>
                      </s-box>
                    )}
                    {editor?.kind === "merge" && editor.id === g.id && editing && (
                      <s-box padding="base" border="base" borderRadius="large" data-editor="merge">
                        <s-stack gap="small">
                          <Select
                            label={`Merge "${editing.name.en}" into`}
                            value={mergeInto}
                            options={[{ value: "", label: "Choose a group…" }, ...groups.filter((g) => g.id !== editing.id).map((g) => ({ value: g.id, label: g.name.en }))]}
                            onChange={onMergeInto}
                          />
                          {mergeInto && (
                            <s-paragraph data-merge-note>
                              "{groups.find((g) => g.id === mergeInto)?.name.en}" gets {editing.ramLabels.map((l) => `"${l}"`).join(", ")}, and "{editing.name.en}" is removed. Any wording, pin or hide
                              set for "{editing.name.en}" on the Component type question is removed with it.
                            </s-paragraph>
                          )}
                          <s-stack direction="inline" gap="small">
                            <s-button variant="primary" onClick={() => merge(editing)} disabled={!mergeInto || undefined} data-action="confirm-merge">
                              Merge
                            </s-button>
                            <s-button onClick={close} data-action="editor-cancel">
                              Cancel
                            </s-button>
                          </s-stack>
                        </s-stack>
                      </s-box>
                    )}
                  </s-stack>
                </s-table-cell>
                <s-table-cell>
                  <s-stack gap="small-300">
                    {g.ramLabels.map((l) => (
                      <s-stack key={l} direction="inline" gap="small-300" alignItems="center">
                        <s-text>
                          {l} ({counts.byLabel.has(l) ? fmt(counts.byLabel.get(l)!) : "–"})
                        </s-text>
                        <s-button
                          variant="tertiary"
                          onClick={() => g.ramLabels.length > 1 && removeLabel(g, l)}
                          disabled={g.ramLabels.length < 2 || undefined}
                          title={g.ramLabels.length < 2 ? "A group needs at least one part type. To remove this group, merge it into another one." : undefined}
                          data-action="remove-label"
                          accessibilityLabel={`Remove ${l} from ${g.name.en}`}
                        >
                          Remove
                        </s-button>
                      </s-stack>
                    ))}
                  </s-stack>
                </s-table-cell>
                <s-table-cell>{data.status === "ready" ? groupParts(g) : "…"}</s-table-cell>
                <s-table-cell>
                  <s-stack direction="inline" gap="small-300">
                    <s-button variant="tertiary" onClick={() => setEditor(editor?.kind === "rename" && editor.id === g.id ? null : { kind: "rename", id: g.id })} data-action="rename-group" accessibilityLabel={`Rename: ${g.name.en}`}>
                      Rename
                    </s-button>
                    <s-button
                      variant="tertiary"
                      onClick={() => {
                        setMergeInto("");
                        setEditor(editor?.kind === "merge" && editor.id === g.id ? null : { kind: "merge", id: g.id });
                      }}
                      disabled={groups.length < 2 || undefined}
                      data-action="merge-group"
                      accessibilityLabel={`Merge: ${g.name.en}`}
                    >
                      Merge into…
                    </s-button>
                  </s-stack>
                </s-table-cell>
              </s-table-row>
            ))}
          </s-table-body>
        </s-table>
        {groups.length === 0 && <s-paragraph>There are no groups yet, so shoppers can't use the Component path. Create one with "Create group" above.</s-paragraph>}

        <s-box padding="base" border="base" borderRadius="large" data-unmapped-box>
          <s-stack gap="base">
            <s-heading>Unmapped RAM part types ({data.status === "ready" ? unmapped.length : "…"})</s-heading>
            <s-paragraph>Parts with these types can't be found by type on the Component path until the type is added to a group.</s-paragraph>
            {data.status === "loading" && <s-text>Loading…</s-text>}
            {data.status === "ready" && unmapped.length === 0 && <s-paragraph data-no-unmapped>No unmapped labels. Every RAM label is in a group.</s-paragraph>}
            {data.status === "ready" && unmapped.length > 0 && (
              <s-table>
                <s-table-header-row>
                  <s-table-header listSlot="primary">RAM part type</s-table-header>
                  <s-table-header format="numeric">Parts</s-table-header>
                  <s-table-header>Add to group</s-table-header>
                </s-table-header-row>
                <s-table-body>
                  {unmapped.slice(unmappedStart, unmappedStart + UNMAPPED_PAGE).map((u) => (
                    <s-table-row key={u.label} data-unmapped={u.label}>
                      <s-table-cell>
                        <span style={{ whiteSpace: "nowrap" }}>{u.label}</span>
                      </s-table-cell>
                      <s-table-cell>{fmt(u.parts)}</s-table-cell>
                      <s-table-cell>
                        <s-grid gridTemplateColumns="minmax(12rem, 1fr) auto" gap="small" alignItems="center">
                          <Select
                            hideLabel
                            label={`Group for ${u.label}`}
                            value={addTo[u.label] ?? ""}
                            options={[{ value: "", label: "Choose a group…" }, ...groups.map((g) => ({ value: g.id, label: g.name.en }))]}
                            onChange={(v: string) => setAddTo((a) => ({ ...a, [u.label]: v }))}
                          />
                          <s-button onClick={() => addLabel(u.label)} disabled={!addTo[u.label] || undefined} data-action="add-label" accessibilityLabel={`Add ${u.label} to the chosen group`}>
                            Add
                          </s-button>
                        </s-grid>
                      </s-table-cell>
                    </s-table-row>
                  ))}
                </s-table-body>
              </s-table>
            )}
            {data.status === "ready" && unmapped.length > UNMAPPED_PAGE && (
              <PageBar
                page={Math.floor(unmappedStart / UNMAPPED_PAGE) + 1}
                pageSize={UNMAPPED_PAGE}
                total={unmapped.length}
                disabled={false}
                onPrevious={() => setUnmappedFrom(Math.max(0, unmappedStart - UNMAPPED_PAGE))}
                onNext={() => setUnmappedFrom(unmappedStart + UNMAPPED_PAGE)}
              />
            )}
            {data.status === "ready" && data.data.noType > 0 && (
              <s-text color="subdued">
                {fmt(data.data.noType)} parts have no part type in RAM's data, so no group can include them.
              </s-text>
            )}
          </s-stack>
        </s-box>
        <s-banner tone="info" heading="Arms that join two ball sizes" data-two-sizes>
          <s-stack gap="small">
            <s-paragraph>
              Arms with a different ball size at each end (e.g. "B to C") can't be offered by size yet: RAM's data gives one ball size per part. Adding a second size needs a
              change to product data that hasn't been approved.
            </s-paragraph>
            <s-link href="/products">Open Products</s-link>
          </s-stack>
        </s-banner>
      </s-stack>
    </s-section>
  );
}
