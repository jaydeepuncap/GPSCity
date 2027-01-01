// Admin screen 9 (R14), the dead-end check run before Publish (admin plan,
// section 5): walks every path and every answer with the shoppers' own rules
// (next-step.ts walkFlow), and lists what blocks publishing and what only
// needs a look.

import { adminAnswers } from "./answers";
import { answerText, conditionText, orList, usersOf } from "./conditions";
import type { FactsList } from "./facts";
import { NO_TYPE, NOT_SURE, checkFlow, lockedQuestions, ruleOf, steersOnly, type FactId, type FlowQuestion, type QuestionFlow } from "./flow";
import { answerKits, detailList } from "./kit-details";
import { allAnswers, goneFromConditions, walkFlow } from "./next-step";

export interface DeadEndFinding {
  level: "blocker" | "warning";
  /** Path id, when the finding is on one path */
  path: string | null;
  /** Question id, for "Go to it" */
  question: string | null;
  text: string;
  /** About the question's condition: "Go to it" opens When to ask */
  condition?: true;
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

/** What one condition does for shoppers, over every answer tried. */
export interface ConditionEffect {
  path: string;
  question: string;
  /** e.g. "skipped when Where is Boat or Kayak" */
  text: string;
  /** Places where it skips the question */
  times: number;
  /** The first of them, and the kits shoppers keep there */
  first: { trail: string[]; kits: number } | null;
}

export interface DeadEndReport {
  /** Nothing blocks publishing */
  ok: boolean;
  findings: DeadEndFinding[];
  walks: PathWalk[];
  /** One per condition (left out of checks saved before there were conditions) */
  conditions?: ConditionEffect[];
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
  const conditions: ConditionEffect[] = [];
  const kitOf = new Map(facts.kits.map((k) => [k.sku, k]));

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
    // What conditions do, and what shoppers then aren't told or asked.
    const effects = new Map<string, ConditionEffect>();
    for (const q of path.questions) if (q.when && q.shown) effects.set(q.id, { path: path.id, question: q.id, text: conditionText(flow, path, q)!, times: 0, first: null });
    const met = new Set<string>();
    const idOf = (fact: FactId) => path.questions.find((q) => q.uses === fact)?.id;
    const [whereId, spotId, drillingId] = [idOf("location.area"), idOf("location.spot"), idOf("drilling")];
    const undrilled = { times: 0, trail: null as string[] | null };
    const placeless = { times: 0, trail: null as string[] | null };
    const reached = new Set<string>();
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
          met.add(e.question);
          if (e.options === 0 && !emptyScreen) emptyScreen = { title: e.title, trail: e.trail, question: e.question };
        },
        automatic: (e) => void met.add(e.question),
        condition: (e) => {
          const c = effects.get(e.question);
          if (!c) return;
          c.times++;
          c.first ??= { trail: e.trail, kits: e.kits };
        },
        results: (e) => {
          for (const s of e.skus) reached.add(s);
          if (!e.notAsked.length) return;
          const kits = e.skus.flatMap((s) => kitOf.get(s) ?? []);
          if (drillingId && e.notAsked.includes(drillingId) && kits.some((k) => !k.noDrilling)) {
            undrilled.times++;
            undrilled.trail ??= e.trail;
          }
          // Neither the place nor the spot was asked: kits for places that have nothing in common.
          if (whereId && spotId && e.notAsked.includes(whereId) && e.notAsked.includes(spotId) && kits.length > 1) {
            // Kits RAM gives no place say nothing either way.
            const placed = kits.filter((k) => k.locations.length).map((k) => new Set(k.locations.map((l) => l.area)));
            if (placed.length > 1 && !placed.reduce((a, b) => new Set([...a].filter((x) => b.has(x)))).size) {
              placeless.times++;
              placeless.trail ??= e.trail;
            }
          }
        },
      },
      opts.maxScreens,
    )!;
    walks.push({ path: path.id, label: path.label.en, on, screens: sum.screens, results: sum.results, ms: now() - t0, truncated: sum.truncated });

    /** What each answer of staff's own question does with the kits shoppers can reach here. */
    const ownKits = (q: FlowQuestion) => {
      const r = answerKits(detailList(facts.kits.filter((k) => reached.has(k.sku)), q.own!.detail!), q.own!.answers);
      const empty = q.own!.answers.filter((_, i) => !r.byAnswer[i].length);
      return { all: empty.length === q.own!.answers.length, empty, none: r.none.length };
    };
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

    const list = (trail: string[] | null) => (trail?.length ? `after ${trail.map((t) => `"${t}"`).join(", ")}` : "for every shopper");
    const places = (n: number) => (n === 1 ? "one place" : `${fmt(n)} places`);
    const gone = goneFromConditions(flow, path.id, facts);
    for (const [id, c] of effects) {
      conditions.push(c);
      const q = path.questions.find((x) => x.id === id)!;
      const name = `"${q.title.en}" (${ruleOf(q).name}) on ${where}`;
      // "Not sure" and "no type" are the app's own answers: gone means staff switched them off.
      const own = (g: { answer: string }) => g.answer === NOT_SURE || g.answer === NO_TYPE;
      const sourceOf = (g: { question: string }) => path.questions.find((x) => x.id === g.question)!;
      const noValueOn = !!path.questions.find((x) => x.uses === "device.type")?.answers.noValueOption;
      const all = gone.get(id) ?? [];
      const switchedOff = all.filter((g) => own(g) && !(g.answer === NO_TYPE && noValueOn));
      const lost = all.filter((g) => !switchedOff.includes(g));
      for (const g of switchedOff) {
        findings.push({ level: "warning", path: path.id, question: id, text: `${name} has a condition on "${answerText(flow, path, sourceOf(g), g.answer)}", which is switched off on "${sourceOf(g).title.en}". Where the condition can't be decided, shoppers are asked.`, condition: true });
      }
      if (lost.length) {
        const words = [...new Set(lost.map((g) => answerText(flow, path, sourceOf(g), g.answer)))];
        findings.push({ level: "warning", path: path.id, question: id, text: `${name} has a condition on ${orList(words.map((w) => `"${w}"`))}. No kit on offer has ${words.length === 1 ? "it" : "them"} right now. Where the condition can't be decided, shoppers are asked.`, condition: true });
      }
      if (sum.truncated) continue;
      if (!c.times) findings.push({ level: "warning", path: path.id, question: id, text: `The condition on ${name} never skips it, so it changes nothing.`, condition: true });
      // Without a kit behind any of its answers, the condition isn't why nobody is asked: see below.
      else if (!met.has(id) && !(q.own && (steersOnly(q) ? !usersOf(path, q.id).length : ownKits(q).all))) findings.push({ level: "warning", path: path.id, question: id, text: `Its condition skips it, or too few kits are left by then: no shopper is ever asked ${name}.`, condition: true });
    }
    if (undrilled.times) {
      findings.push({ level: "warning", path: path.id, question: drillingId!, text: `Shoppers aren't asked about drilling in ${places(undrilled.times)} on ${where} where a kit may need it (the first: ${list(undrilled.trail)}).${off}`, ...(effects.has(drillingId!) ? { condition: true as const } : {}) });
    }
    if (placeless.times) {
      findings.push({ level: "warning", path: path.id, question: spotId!, text: `Shoppers are asked neither the place nor the spot in ${places(placeless.times)} on ${where}, so they may see kits for very different places (the first: ${list(placeless.trail)}).${off}`, ...(effects.has(spotId!) ? { condition: true as const } : {}) });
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
      if (!q.own && !s.hidden.length && !s.pinned.length && !Object.keys(s.labels).length && !Object.keys(s.pictures ?? {}).length) continue;
      const list = adminAnswers(flow, path.id, q.id, facts);
      if (!list) continue;
      const name = `"${q.title.en}" (${ruleOf(q).name}) on ${where}`;
      if (steersOnly(q) && q.shown) {
        if (!usersOf(path, q.id).length) findings.push({ level: "warning", path: path.id, question: q.id, text: `${name}: no later question that shoppers get uses its answers, so they are never asked it. Use them with "When to ask" on a later question.` });
        else if (!sum.truncated && !met.has(q.id) && !effects.get(q.id)?.times) findings.push({ level: "warning", path: path.id, question: q.id, text: `${name}: no shopper is ever asked it. By then too few kits are left, or none of the questions that use its answers would be asked.` });
      } else if (q.own && q.shown) {
        // Judged on the kits shoppers can reach on this path, not on every kit on offer.
        const { all, empty, none } = ownKits(q);
        if (all) findings.push({ level: "warning", path: path.id, question: q.id, text: `${name}: none of its answers has a kit right now, so shoppers are never asked it.` });
        else {
          if (none) findings.push({ level: "warning", path: path.id, question: q.id, text: `${name}: ${kitsText(none)} that shoppers can reach on this path ${none === 1 ? "is" : "are"} in none of its answers. ${none === 1 ? "It is" : "They are"} found only under "${q.notSureLabel?.en ?? "Not sure / show all"}".` });
          // When its condition is the reason, that is said above.
          if (!sum.truncated && !met.has(q.id) && !effects.get(q.id)?.times) {
            const first = path.questions.indexOf(q) <= lockedQuestions(path).size;
            findings.push({ level: "warning", path: path.id, question: q.id, text: `${name}: no shopper is ever asked it. By then too few kits are left, or its answers wouldn't change them.${first ? "" : " Try moving it up."}` });
          }
          for (const a of empty) findings.push({ level: "warning", path: path.id, question: q.id, text: `${name}: no kit right now has what the answer "${a.label.en.trim()}" keeps (${a.keeps.map((v) => `"${v}"`).join(", ")}), so shoppers don't see it.` });
        }
      }
      for (const a of list.answers) {
        if (a.hidden && a.onlyHere > 0) {
          // Drilling always has a "Not sure" answer, unless both its answers are hidden.
          const notSure = q.uses === "drilling" ? s.hidden.length < 2 && "Not sure" : q.notSure && "Not sure / show all";
          const reach = notSure ? `Shoppers can still reach ${a.onlyHere === 1 ? "it" : "them"} through "${notSure}".` : `Shoppers can't reach ${a.onlyHere === 1 ? "it" : "them"} through this question.`;
          findings.push({ level: "warning", path: path.id, question: q.id, text: `Hidden answer "${a.label}" in ${name}: ${kitsText(a.onlyHere)} ${a.onlyHere === 1 ? "is" : "are"} listed only under it. ${reach}` });
        }
        if (!q.own && a.noKits && (a.renamed || a.pinned || a.hidden || a.hasPicture)) {
          const what = [a.renamed && "wording", a.pinned && "a pin", a.hidden && "a hide", a.hasPicture && "a picture"].filter(Boolean).join(", ");
          findings.push({ level: "warning", path: path.id, question: q.id, text: `${name} has ${what} for "${a.ramValue}". No kit on this path has it right now.` });
        }
      }
    }
  }
  // Blockers first; otherwise in path and question order.
  const sorted = [...findings.filter((f) => f.level === "blocker"), ...findings.filter((f) => f.level === "warning")];
  return { ok: !findings.some((f) => f.level === "blocker"), findings: sorted, walks, conditions };
}
