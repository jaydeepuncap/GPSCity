// Admin screen 9 (R14), the dead-end check run before Publish (admin plan,
// section 5): walks every path and every answer with the shoppers' own rules
// (next-step.ts walkFlow), and lists what blocks publishing and what only
// needs a look.

import { adminAnswers } from "./answers";
import type { FactsList } from "./facts";
import { FACTS, checkFlow, type QuestionFlow } from "./flow";
import { allAnswers, walkFlow } from "./next-step";

export interface DeadEndFinding {
  level: "blocker" | "warning";
  /** Path id, when the finding is on one path */
  path: string | null;
  /** Question id, for "Go to it" */
  question: string | null;
  text: string;
}

export interface PathWalk {
  path: string;
  label: string;
  on: boolean;
  screens: number;
  results: number;
  ms: number;
  truncated: boolean;
}

export interface DeadEndReport {
  /** Nothing blocks publishing */
  ok: boolean;
  findings: DeadEndFinding[];
  walks: PathWalk[];
}

const fmt = (n: number) => n.toLocaleString("en-US");
const kitsText = (n: number) => `${fmt(n)} kit${n === 1 ? "" : "s"}`;

export function checkDeadEnds(
  flow: QuestionFlow,
  facts: FactsList,
  enabledPaths: string[],
  opts: { maxScreens?: number; now?: () => number } = {},
): DeadEndReport {
  const now = opts.now ?? (() => Date.now());
  const findings: DeadEndFinding[] = [];
  const walks: PathWalk[] = [];

  // Locks, component groups, every question hidden, wording limits: the same checker as Save.
  const checked = checkFlow(flow);
  if (!checked.ok) {
    for (const p of checked.problems) findings.push({ level: "blocker", path: null, question: null, text: p });
    return { ok: false, findings, walks };
  }

  for (const path of flow.paths) {
    const on = enabledPaths.includes(path.id);
    const level: DeadEndFinding["level"] = on ? "blocker" : "warning";
    const off = on ? "" : " (This path is off, so shoppers don't see it yet.)";
    const where = `the ${path.label.en} path`;

    // After Laptop the Device path borrows the vehicle questions of another path:
    // point staff to the question they can change.
    const placeOf = (question: string) => {
      const from = path.questions.some((q) => q.id === question)
        ? undefined
        : flow.paths.map((p) => ({ p, q: p.questions.find((q) => q.uses === question.replace("_", ".")) })).find((x) => x.q);
      return from
        ? { path: from.p.id, question: from.q!.id, note: ` This question's answers are set on the ${from.p.label.en} path.` }
        : { path: path.id, question, note: "" };
    };

    // Questions shoppers would skip with kits left, because every answer with kits is hidden.
    const allHidden = new Map<string, { title: string; times: number; trail: string[]; kits: number }>();
    let emptyScreen: { title: string; trail: string[]; question: string } | null = null;
    const t0 = now();
    const sum = walkFlow(
      flow,
      path.id,
      facts,
      {
        allHidden: (e) => {
          const h = allHidden.get(e.question);
          if (h) h.times++;
          else allHidden.set(e.question, { title: e.title, times: 1, trail: e.trail, kits: e.kits });
        },
        screen: (e) => {
          if (e.options === 0 && !emptyScreen) emptyScreen = { title: e.title, trail: e.trail, question: e.question };
        },
      },
      opts.maxScreens,
    )!;
    walks.push({ path: path.id, label: path.label.en, on, screens: sum.screens, results: sum.results, ms: now() - t0, truncated: sum.truncated });

    for (const [question, h] of allHidden) {
      const after = h.trail.length ? `after ${h.trail.map((t) => `"${t}"`).join(", ")}` : "at the start";
      const more = h.times > 1 ? ` This happens in ${fmt(h.times)} places; this is the first.` : "";
      const at = placeOf(question);
      findings.push({
        level,
        path: at.path,
        question: at.question,
        text: `"${h.title}" on ${where}: ${after}, every answer with kits is hidden and there's no "Not sure / show all", so shoppers would skip it with ${kitsText(h.kits)} left.${more}${at.note}${off}`,
      });
    }
    const empty = emptyScreen as { title: string; trail: string[]; question: string } | null;
    if (empty) {
      const at = placeOf(empty.question);
      findings.push({ level, path: at.path, question: at.question, text: `"${empty.title}" on ${where} would show no answers while kits are left (${empty.trail.join(", ") || "at the start"}).${at.note}${off}` });
    }
    if (sum.truncated) {
      findings.push({ level, path: path.id, question: null, text: `The check stopped after ${fmt(sum.screens)} screens on ${where}, so not every answer was tried.${off}` });
    }

    // Warnings: kits reached only through a hidden answer, and settings for values with no kits.
    for (const q of path.questions) {
      // The Vehicle path offers only spots of the shopper's own kind of vehicle: kits without one need "Not sure".
      if (q.uses === "location.spot" && q.shown && !q.notSure && path.questions.some((x) => x.uses === "vehicle.year")) {
        const spots = allAnswers(flow, path.id, q.id, facts)?.keysBySku;
        const out = facts.kits.filter((k) => k.vehicles.some((v) => v.yearFrom !== null) && !spots?.get(k.sku)?.length).length;
        if (out) findings.push({ level: "warning", path: path.id, question: q.id, text: `"${q.title.en}" on ${where} doesn't offer "Not sure / show all". RAM gives ${kitsText(out)} no spot for the shopper's kind of vehicle, so shoppers may not reach ${out === 1 ? "it" : "them"}.` });
      }
      const s = q.answers;
      if (!s.hidden.length && !s.pinned.length && !Object.keys(s.labels).length && !Object.keys(s.pictures ?? {}).length) continue;
      const list = adminAnswers(flow, path.id, q.id, facts);
      if (!list) continue;
      const name = `"${q.title.en}" (${FACTS[q.uses].name}) on ${where}`;
      for (const a of list.answers) {
        if (a.hidden && a.onlyHere > 0) {
          // Drilling always has a "Not sure" answer, unless both its answers are hidden.
          const notSure = q.uses === "drilling" ? s.hidden.length < 2 && "Not sure" : q.notSure && "Not sure / show all";
          const reach = notSure ? `Shoppers can still reach ${a.onlyHere === 1 ? "it" : "them"} through "${notSure}".` : `Shoppers can't reach ${a.onlyHere === 1 ? "it" : "them"} through this question.`;
          findings.push({ level: "warning", path: path.id, question: q.id, text: `Hidden answer "${a.label}" in ${name}: ${kitsText(a.onlyHere)} ${a.onlyHere === 1 ? "is" : "are"} listed only under it. ${reach}` });
        }
        if (a.noKits && (a.renamed || a.pinned || a.hidden || a.hasPicture)) {
          const what = [a.renamed && "wording", a.pinned && "a pin", a.hidden && "a hide", a.hasPicture && "a picture"].filter(Boolean).join(", ");
          findings.push({ level: "warning", path: path.id, question: q.id, text: `${name} has ${what} for "${a.ramValue}". No kit on this path has it right now.` });
        }
      }
    }
  }
  // Blockers first; otherwise in path and question order.
  const sorted = [...findings.filter((f) => f.level === "blocker"), ...findings.filter((f) => f.level === "warning")];
  return { ok: !findings.some((f) => f.level === "blocker"), findings: sorted, walks };
}
