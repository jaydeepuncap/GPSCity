// Admin screen 9 (R14), the dead-end check run before Publish (admin plan,
// section 5): walks every path and every answer with the shoppers' own rules
// (next-step.ts walkFlow), and lists what blocks publishing and what only
// needs a look.

import { adminAnswers } from "./answers";
import type { FactsList } from "./facts";
import { FACTS, checkFlow, type QuestionFlow } from "./flow";
import { walkFlow } from "./next-step";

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
      findings.push({
        level,
        path: path.id,
        question,
        text: `"${h.title}" on ${where}: ${after}, every answer with kits is hidden and there's no "Not sure / show all", so shoppers would skip it with ${kitsText(h.kits)} left.${more}${off}`,
      });
    }
    const empty = emptyScreen as { title: string; trail: string[]; question: string } | null;
    if (empty) {
      findings.push({ level, path: path.id, question: empty.question, text: `"${empty.title}" on ${where} would show no answers while kits are left (${empty.trail.join(", ") || "at the start"}).${off}` });
    }
    if (sum.truncated) {
      findings.push({ level, path: path.id, question: null, text: `The check stopped after ${fmt(sum.screens)} screens on ${where}, so not every answer was tried.${off}` });
    }

    // Warnings: kits reached only through a hidden answer, and settings for values with no kits.
    for (const q of path.questions) {
      const s = q.answers;
      if (!s.hidden.length && !s.pinned.length && !Object.keys(s.labels).length) continue;
      const list = adminAnswers(flow, path.id, q.id, facts);
      if (!list) continue;
      const name = `"${q.title.en}" (${FACTS[q.uses].name}) on ${where}`;
      for (const a of list.answers) {
        if (a.hidden && a.onlyHere > 0) {
          const reach = q.notSure ? `Shoppers can still reach ${a.onlyHere === 1 ? "it" : "them"} through "Not sure / show all".` : `Shoppers can't reach ${a.onlyHere === 1 ? "it" : "them"} through this question.`;
          findings.push({ level: "warning", path: path.id, question: q.id, text: `Hidden answer "${a.label}" in ${name}: ${kitsText(a.onlyHere)} ${a.onlyHere === 1 ? "is" : "are"} listed only under it. ${reach}` });
        }
        if (a.noKits && (a.renamed || a.pinned || a.hidden)) {
          const what = [a.renamed && "wording", a.pinned && "a pin", a.hidden && "a hide"].filter(Boolean).join(", ");
          findings.push({ level: "warning", path: path.id, question: q.id, text: `${name} has ${what} for "${a.ramValue}", which has no kits right now. RAM may have renamed or removed it.` });
        }
      }
    }
  }
  // Blockers first; otherwise in path and question order.
  const sorted = [...findings.filter((f) => f.level === "blocker"), ...findings.filter((f) => f.level === "warning")];
  return { ok: !findings.some((f) => f.level === "blocker"), findings: sorted, walks };
}
