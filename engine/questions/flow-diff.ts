// The plain-English "what changed" summary saved with each published version
// of the question list (admin screen 9, History). Compares the published list
// with the one being published.

import { FACTS, type FlowPath, type FlowQuestion, type QuestionFlow } from "./flow";

const canon = (s: string) => s.trim().toLowerCase();
const q = (x: string) => `"${x}"`;
const list = (xs: string[]) => xs.map(q).join(", ");
/** How a question is named in a summary: its wording, with the fact when the wording doesn't say. */
const nameOf = (x: FlowQuestion) => q(x.title.en.trim() || FACTS[x.uses].name);

const SORTS: Record<string, string> = {
  pinned_then_count: "pinned first, then most kits",
  pinned_then_az: "pinned first, then A–Z",
  az: "A–Z",
  count: "most kits first",
  newest_year: "newest year first",
};

function answerChanges(before: FlowQuestion, after: FlowQuestion, on: string): string[] {
  const out: string[] = [];
  const a = before.answers;
  const b = after.answers;
  const name = `${nameOf(after)}${on}`;
  if (a.sort !== b.sort) out.push(`Answer order on ${name}: ${SORTS[b.sort] ?? b.sort}`);
  const hidA = new Set(a.hidden.map(canon));
  const hidB = new Set(b.hidden.map(canon));
  const nowHidden = b.hidden.filter((v) => !hidA.has(canon(v)));
  const nowShown = a.hidden.filter((v) => !hidB.has(canon(v)));
  if (nowHidden.length) out.push(`Hid ${list(nowHidden)} on ${name}`);
  if (nowShown.length) out.push(`Showed ${list(nowShown)} again on ${name}`);
  if (JSON.stringify(a.pinned.map(canon)) !== JSON.stringify(b.pinned.map(canon))) {
    out.push(b.pinned.length ? `Pinned on ${name}: ${list(b.pinned)}` : `Removed the pins on ${name}`);
  }
  const labelsA = new Map(Object.entries(a.labels).map(([k, t]) => [canon(k), { k, t: t.en.trim() }]));
  const labelsB = new Map(Object.entries(b.labels).map(([k, t]) => [canon(k), { k, t: t.en.trim() }]));
  for (const [c, { k, t }] of labelsB) {
    const was = labelsA.get(c);
    if (!was || was.t !== t) out.push(`Renamed ${q(k)} to ${q(t)} on ${name}`);
  }
  for (const [c, { k }] of labelsA) if (!labelsB.has(c)) out.push(`${q(k)} uses RAM's wording again on ${name}`);
  const picsA = new Map(Object.entries(a.pictures ?? {}).map(([k, p]) => [canon(k), { k, url: p.url }]));
  const picsB = new Map(Object.entries(b.pictures ?? {}).map(([k, p]) => [canon(k), { k, url: p.url }]));
  const newPics = [...picsB].filter(([c, p]) => picsA.get(c)?.url !== p.url).map(([, p]) => p.k);
  const gonePics = [...picsA].filter(([c]) => !picsB.has(c)).map(([, p]) => p.k);
  if (newPics.length) out.push(`New picture for ${list(newPics)} on ${name}`);
  if (gonePics.length) out.push(`Removed the picture for ${list(gonePics)} on ${name}`);
  if (a.noValuePicture?.url !== b.noValuePicture?.url) out.push(`${b.noValuePicture ? "New" : "Removed the"} picture for devices with no type on ${name}`);
  const sameA = a.sameAs ?? {};
  const sameB = b.sameAs ?? {};
  for (const [from, to] of Object.entries(sameB)) if (sameA[from] !== to) out.push(`${q(from)} now counts as ${q(to)} on ${name}`);
  for (const from of Object.keys(sameA)) if (!(from in sameB)) out.push(`${q(from)} no longer counts as another answer on ${name}`);
  const askA = a.modelWhenNeeded ?? [];
  const askB = b.modelWhenNeeded ?? [];
  const nowNeeded = askB.filter((v) => !askA.some((x) => canon(x) === canon(v)));
  const nowAlways = askA.filter((v) => !askB.some((x) => canon(x) === canon(v)));
  if (nowNeeded.length) out.push(`Make and model are asked only when they change the kits for ${list(nowNeeded)}${on}`);
  if (nowAlways.length) out.push(`Make and model are always asked again for ${list(nowAlways)}${on}`);
  const nvA = a.noValueOption?.en.trim();
  const nvB = b.noValueOption?.en.trim();
  if (nvA !== nvB) out.push(nvB ? (nvA ? `Reworded the answer for devices with no type to ${q(nvB)}` : `Added the answer ${q(nvB)} for devices with no type`) : "Removed the answer for devices with no type");
  return out;
}

function pathChanges(before: FlowPath, after: FlowPath): string[] {
  const out: string[] = [];
  const on = ` (${after.label.en} path)`;
  const ids = (p: FlowPath) => p.questions.map((x) => x.id);
  if (JSON.stringify(ids(before)) !== JSON.stringify(ids(after))) {
    out.push(`New question order on the ${after.label.en} path: ${after.questions.map((x) => x.title.en.trim() || FACTS[x.uses].name).join(" → ")}`);
  }
  for (const b of after.questions) {
    const a = before.questions.find((x) => x.id === b.id);
    if (!a) {
      out.push(`Added ${nameOf(b)}${on}`);
      continue;
    }
    if (a.shown !== b.shown) out.push(`${b.shown ? "Showed" : "Hid"} the question ${nameOf(b)}${on}`);
    if (a.title.en.trim() !== b.title.en.trim()) out.push(`Reworded ${nameOf(a)} to ${nameOf(b)}${on}`);
    if ((a.help?.en.trim() ?? "") !== (b.help?.en.trim() ?? "")) out.push(b.help?.en.trim() ? `New help line for ${nameOf(b)}${on}` : `Removed the help line for ${nameOf(b)}${on}`);
    if (a.autoSelect !== b.autoSelect) out.push(`${b.autoSelect ? "Turned on" : "Turned off"} automatic selection for ${nameOf(b)}${on}`);
    if (a.notSure !== b.notSure) out.push(`${b.notSure ? "Added" : "Removed"} "Not sure / show all" on ${nameOf(b)}${on}`);
    else if (b.notSure && (a.notSureLabel?.en.trim() ?? "") !== (b.notSureLabel?.en.trim() ?? "")) out.push(`Reworded "Not sure / show all" on ${nameOf(b)}${on} to ${q(b.notSureLabel?.en.trim() ?? "")}`);
    out.push(...answerChanges(a, b, on));
  }
  for (const a of before.questions) if (!after.questions.some((x) => x.id === a.id)) out.push(`Removed ${nameOf(a)}${on}`);
  return out;
}

/** Every change from `before` to `after`, one plain-English line each; empty when they are the same. */
export function flowChanges(before: QuestionFlow, after: QuestionFlow): string[] {
  const out: string[] = [];
  const sa = before.settings;
  const sb = after.settings;
  if (sa.stopAtKits !== sb.stopAtKits) out.push(sb.stopAtKits === 0 ? "Questions no longer stop early" : `Questions stop when ${sb.stopAtKits} or fewer kits are left (was ${sa.stopAtKits})`);
  if (sa.showCounts !== sb.showCounts) out.push(sb.showCounts ? "Kit counts are shown to shoppers" : "Kit counts are no longer shown to shoppers");
  for (const b of after.paths) {
    const a = before.paths.find((p) => p.id === b.id);
    if (!a) out.push(`Added the ${b.label.en} path`);
    else out.push(...pathChanges(a, b));
  }

  const ga = new Map(before.componentGroups.map((g) => [g.id, g]));
  const gb = new Map(after.componentGroups.map((g) => [g.id, g]));
  for (const g of after.componentGroups) {
    const was = ga.get(g.id);
    if (!was) {
      out.push(`New component type ${q(g.name.en)} with ${list(g.ramLabels)}`);
      continue;
    }
    if (was.name.en.trim() !== g.name.en.trim()) out.push(`Renamed the component type ${q(was.name.en)} to ${q(g.name.en)}`);
    const added = g.ramLabels.filter((l) => !was.ramLabels.includes(l));
    const removed = was.ramLabels.filter((l) => !g.ramLabels.includes(l));
    if (added.length) out.push(`Added ${list(added)} to the component type ${q(g.name.en)}`);
    if (removed.length) out.push(`Took ${list(removed)} out of the component type ${q(g.name.en)}`);
  }
  for (const g of before.componentGroups) if (!gb.has(g.id)) out.push(`Removed the component type ${q(g.name.en)}`);
  return out;
}

/** The summary saved with a version: the changes, at most `max` lines. */
export function changeSummary(before: QuestionFlow, after: QuestionFlow, max = 40): string {
  const lines = flowChanges(before, after);
  if (lines.length <= max) return lines.join("\n");
  return [...lines.slice(0, max), `…and ${lines.length - max} more changes`].join("\n");
}
