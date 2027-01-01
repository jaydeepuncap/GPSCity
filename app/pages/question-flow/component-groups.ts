// Component groups on the Question flow screen: new ids, and tidying the
// Component type question after a merge. Plain functions, tested on their own.
import type { ComponentGroup, FlowQuestion, QuestionFlow } from "../../../engine/questions/flow";

/** A new group id from its name: short lowercase letters, numbers or _ (the checker's rule), unique. */
export function newGroupId(name: string, taken: string[]): string {
  let base = name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 26)
    .replace(/_+$/g, "");
  if (!/^[a-z]/.test(base)) base = `group_${base}`.slice(0, 26).replace(/_+$/g, "");
  let id = base;
  for (let n = 2; taken.includes(id); n++) id = `${base}_${n}`;
  return id;
}

/**
 * A question's condition after groups changed: a group that is gone becomes the one that took
 * its labels; a case that names only removed groups goes, and with the last case the condition.
 */
function withoutGone(q: FlowQuestion, groupQuestion: string | undefined, before: ComponentGroup[], groups: ComponentGroup[]): FlowQuestion {
  if (!q.when || !groupQuestion) return q;
  const now = (id: string): string[] => {
    const old = groups.some((g) => g.id === id) ? undefined : before.find((g) => g.id === id);
    return old ? groups.filter((g) => old.ramLabels.some((l) => g.ramLabels.includes(l))).map((g) => g.id) : [id];
  };
  const lines = q.when.lines
    .map((line) => line.map((part) => (part.question === groupQuestion ? { ...part, answers: [...new Set(part.answers.flatMap(now))] } : part)))
    .filter((line) => line.every((part) => part.answers.length));
  // Nothing else moves, so a group changed and changed back is no change.
  if (lines.length) return { ...q, when: { ...q.when, lines } };
  const { when: _gone, ...rest } = q;
  return rest;
}

/** The flow with new groups; the Component type question's wording, pins and hides for groups that are gone are dropped. */
export function withGroups(flow: QuestionFlow, groups: ComponentGroup[]): QuestionFlow {
  const ids = new Set(groups.map((g) => g.id));
  return {
    ...flow,
    componentGroups: groups,
    paths: flow.paths.map((p) => ({
      ...p,
      questions: p.questions.map((q) => {
        if (q.uses !== "component.group") return withoutGone(q, p.questions.find((x) => x.uses === "component.group")?.id, flow.componentGroups, groups);
        const labels = Object.fromEntries(Object.entries(q.answers.labels).filter(([k]) => ids.has(k)));
        // "pictures" stays left out when it isn't used, so tidying alone never looks like a change.
        const pictures = q.answers.pictures && { pictures: Object.fromEntries(Object.entries(q.answers.pictures).filter(([k]) => ids.has(k))) };
        return { ...q, answers: { ...q.answers, pinned: q.answers.pinned.filter((k) => ids.has(k)), hidden: q.answers.hidden.filter((k) => ids.has(k)), labels, ...pictures } };
      }),
    })),
  };
}
