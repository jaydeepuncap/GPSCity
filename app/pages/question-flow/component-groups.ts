// Component groups on the Question flow screen: new ids, and tidying the
// Component type question after a merge. Plain functions, tested on their own.
import type { ComponentGroup, QuestionFlow } from "../../../engine/questions/flow";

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

/** The flow with new groups; the Component type question's wording, pins and hides for groups that are gone are dropped. */
export function withGroups(flow: QuestionFlow, groups: ComponentGroup[]): QuestionFlow {
  const ids = new Set(groups.map((g) => g.id));
  return {
    ...flow,
    componentGroups: groups,
    paths: flow.paths.map((p) => ({
      ...p,
      questions: p.questions.map((q) => {
        if (q.uses !== "component.group") return q;
        const labels = Object.fromEntries(Object.entries(q.answers.labels).filter(([k]) => ids.has(k)));
        // "pictures" stays left out when it isn't used, so tidying alone never looks like a change.
        const pictures = q.answers.pictures && { pictures: Object.fromEntries(Object.entries(q.answers.pictures).filter(([k]) => ids.has(k))) };
        return { ...q, answers: { ...q.answers, pinned: q.answers.pinned.filter((k) => ids.has(k)), hidden: q.answers.hidden.filter((k) => ids.has(k)), labels, ...pictures } };
      }),
    })),
  };
}
