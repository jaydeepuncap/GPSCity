// When a question is asked (approved by Nil, 1 Jan 2027): staff can say "skip
// this question when…" or "ask it only when…", from answers the shopper gave to
// earlier questions. This file holds what both the questions and the staff
// screens need: the same condition in plain words, and whether it is met.
//
// The next question is always the first one in the list's order that isn't
// skipped; there is no "go to question X". Skipping keeps every kit.
//
// A condition can be met, not met, or not known: an earlier question wasn't
// asked, or RAM no longer lists any of the answers it names. Not known always
// ends in asking, so a condition never hides a question by accident.

import { NO_TYPE, NOT_SURE, ruleOf, steersOnly, type FlowPath, type FlowQuestion, type QuestionFlow } from "./flow";

const canon = (s: string) => s.trim().toLowerCase();
const isDrilling = (q: FlowQuestion) => q.uses === "drilling";

/** A spot is stored with its place ("Boat>Rail"): the same spot name can be in several places. */
export const spotAnswer = (area: string, spot: string) => `${area.trim()}>${spot.trim()}`;
function splitSpot(answer: string): [area: string, spot: string] {
  const at = answer.indexOf(">");
  return [answer.slice(0, at), answer.slice(at + 1)];
}

/* ---------------- In plain words ---------------- */

function staffWording(q: FlowQuestion | undefined, value: string): string {
  const hit = Object.entries(q?.answers.labels ?? {}).find(([k, t]) => canon(k) === canon(value) && t.en.trim());
  return hit ? hit[1].en.trim() : value.trim();
}

/** An answer as staff read it in a condition. */
export function answerText(flow: QuestionFlow, path: FlowPath, q: FlowQuestion, answer: string): string {
  if (answer === NOT_SURE) return "Not sure";
  if (q.uses === "device.type" && answer === NO_TYPE) return q.answers.noValueOption?.en.trim() || "No device type";
  if (q.uses === "component.group") {
    const own = staffWording(q, answer);
    return own !== answer ? own : (flow.componentGroups.find((g) => g.id === answer)?.name.en.trim() ?? answer);
  }
  if (q.uses === "location.spot") {
    const [area, spot] = splitSpot(answer);
    return `${staffWording(q, spot)} (${staffWording(path.questions.find((x) => x.uses === "location.area"), area)})`;
  }
  const fixed = ruleOf(q).fixedValues?.[answer];
  const own = staffWording(q, answer);
  return own === answer && fixed ? fixed : own;
}

export const orList = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} or ${xs[xs.length - 1]}`);

/** e.g. "skipped when Where is Boat or Kayak", or null when the question has no condition. Used everywhere staff read it. */
export function conditionText(flow: QuestionFlow, path: FlowPath, q: FlowQuestion): string | null {
  if (!q.when) return null;
  const lines = q.when.lines.map((line) =>
    line
      .map((part) => {
        const source = path.questions.find((x) => x.id === part.question);
        return source ? `${ruleOf(source).name} is ${orList(part.answers.map((a) => answerText(flow, path, source, a)))}` : `"${part.question}" has an answer`;
      })
      .join(" and "),
  );
  return `${q.when.mode === "skip" ? "skipped" : "asked only"} when ${lines.join("; or when ")}`;
}

/** The questions whose condition looks at this one. */
export const namedIn = (path: FlowPath, id: string) => path.questions.filter((q) => q.when?.lines.flat().some((p) => p.question === id));
/** Those among them that shoppers can get: not hidden, and not one that only steers and decides nothing itself. */
export const usersOf = (path: FlowPath, id: string): FlowQuestion[] => namedIn(path, id).filter((q) => q.shown && (!steersOnly(q) || usersOf(path, q.id).length > 0));

/* ---------------- Is it met? ---------------- */

/** The answers so far, by question id: the answer's own key, or NOT_SURE. */
export type Answered = Partial<Record<string, string>>;

interface Part {
  question: string;
  keys: Set<string>;
  /** Answers named here that RAM's kits on offer don't have now, as stored */
  gone: string[];
}
export interface ReadyCondition {
  mode: "skip" | "only";
  lines: Part[][];
}

/**
 * Get a question's condition ready to check.
 * - keyOf: a stored answer as the questions' own key ("same as" spellings followed)
 * - exists: is there a kit (or part) with this answer right now? Not asked for answers that
 *   are the app's own words, such as "No drilling"; those of staff's own questions do go by RAM's data
 */
export function readyCondition(path: FlowPath, q: FlowQuestion, keyOf: (source: FlowQuestion, answer: string) => string, exists: (source: FlowQuestion, key: string) => boolean): ReadyCondition | null {
  if (!q.when) return null;
  const lines = q.when.lines.map((line) =>
    line.map((part): Part => {
      const source = path.questions.find((x) => x.id === part.question)!;
      const keys = new Set<string>();
      const gone: string[] = [];
      for (const a of part.answers) {
        const key = a === NOT_SURE ? NOT_SURE : keyOf(source, a);
        const here = a === NOT_SURE ? source.notSure || isDrilling(source) : (source.uses !== "own" && ruleOf(source).fixedValues !== undefined) || exists(source, key);
        if (here) keys.add(key);
        else gone.push(a);
      }
      return { question: source.id, keys, gone };
    }),
  );
  return { mode: q.when.mode, lines };
}

/** true, false, or null when it can't be known. */
function met(c: ReadyCondition, answered: Answered): boolean | null {
  const lines = c.lines.map((line) => {
    const parts = line.map((p) => {
      const a = answered[p.question];
      return a === undefined || !p.keys.size ? null : p.keys.has(a);
    });
    return parts.includes(false) ? false : parts.includes(null) ? null : true;
  });
  return lines.includes(true) ? true : lines.includes(null) ? null : false;
}

/** Does the condition skip its question for these answers? Not known → no: ask. */
export function skipsNow(c: ReadyCondition, answered: Answered): boolean {
  return met(c, answered) === (c.mode === "skip");
}

/* ---------------- Does an answer matter? (questions that only steer) ---------------- */

/** Answers with the same sign are treated alike by every one of these conditions. */
export const answerSign = (conditions: ReadyCondition[], question: string, answer: string) =>
  conditions.flatMap((c) => c.lines.flat().filter((p) => p.question === question).map((p) => (p.keys.has(answer) ? "1" : "0"))).join("");

/**
 * Could the answer to `question` still change whether this condition skips its question?
 * Every way the questions that are still `open` can go is tried; one that was passed
 * without an answer stays not known. `can`: the answers a shopper can still give. "No answer" counts as an answer too, because
 * that is what the condition sees when the question isn't asked.
 */
export function answerMatters(c: ReadyCondition, answered: Answered, question: string, answers: string[], open: (question: string) => boolean, can: (question: string, answer: string) => boolean): boolean {
  const parts = c.lines.flat();
  if (!parts.some((p) => p.question === question)) return false;
  const signs = new Map(answers.map((a) => [answerSign([c], question, a), a]));
  const choices: Array<string | undefined> = [...signs.values(), undefined];
  const others = [...new Set(parts.map((p) => p.question))].filter((q) => q !== question && answered[q] === undefined && open(q));
  const tryAll = (i: number, so: Answered): boolean => {
    if (i === others.length) return new Set(choices.map((a) => skipsNow(c, { ...so, [question]: a }))).size > 1;
    const mine = parts.filter((p) => p.question === others[i]);
    // Each answer named, one that isn't named, and none at all.
    const ways = [...new Set(mine.flatMap((p) => [...p.keys]))].filter((a) => can(others[i], a)).concat("\u0000other") as Array<string | undefined>;
    ways.push(undefined);
    return ways.some((a) => tryAll(i + 1, { ...so, [others[i]]: a }));
  };
  return tryAll(0, answered);
}
