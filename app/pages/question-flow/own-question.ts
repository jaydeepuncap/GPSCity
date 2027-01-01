// "Add question" on the Question flow screen: a question staff make themselves
// (approved mock-up, 1 Jan 2027). Plain functions, tested on their own; the
// rules are the checker's (engine/questions/flow.ts), and the counting is the
// shoppers' (engine/questions/kit-details.ts).
import { KIT_DETAILS, LIMITS, OWN, checkFlow, lockedQuestions, ruleOf, steersOnly, type AnswerPicture, type FlowPath, type FlowQuestion, type KitDetail, type OwnAnswer, type QuestionFlow } from "../../../engine/questions/flow";
import { whyNotAsked } from "./when-to-ask";
import { answerKits, type DetailList } from "../../../engine/questions/kit-details";

export const MAX_OWN = LIMITS.ownQuestions;
export const MAX_ANSWERS = LIMITS.ownAnswers;
export const MIN_ANSWERS = LIMITS.ownAnswersMin;
export const MAX_NAME = LIMITS.ownName;

/** What the pop-up is showing; nothing changes on the page until its button. The question can be half done. */
export interface OwnForm {
  isNew: boolean;
  /** Asked right after this question */
  after: string;
  /** Every answer keeps all kits; "When to ask" on later questions uses them. Ticks stay in the form, so switching back loses nothing. */
  steers: boolean;
  /** Where it was before "only decide later questions" moved it, so that switching back does too */
  movedFrom?: string;
  q: FlowQuestion;
}
/** What the answers go by; remembered while the question only steers. */
export const detailOf = (form: OwnForm): KitDetail => form.q.own!.detail ?? "mount";

const canon = (s: string) => s.trim().toLowerCase();
const text = (en: string) => ({ en }) as OwnAnswer["label"];
const plural = (n: number, one: string) => `${n.toLocaleString("en-US")} ${n === 1 ? one : `${one}s`}`;

/** 6 letters and numbers: in page addresses, so never made from the wording. */
function newId(prefix: "q_" | "a_"): string {
  const letters = "abcdefghijklmnopqrstuvwxyz0123456789";
  return prefix + [...crypto.getRandomValues(new Uint32Array(6))].map((n) => letters[n % letters.length]).join("");
}
export const newAnswer = (label = "", keeps: string[] = []): OwnAnswer => ({ id: newId("a_"), label: text(label), keeps });

export const ownQuestions = (path: FlowPath) => path.questions.filter((q) => q.uses === OWN);
/** The Component path asks about loose parts, which have none of a kit's details. */
export const canHaveOwn = (path: FlowPath) => !path.questions.some((q) => q.uses.startsWith("component."));

/** The questions it can be asked right after: not before the locked ones are done, because those decide which kits fit. */
export function placesFor(path: FlowPath, id: string): FlowQuestion[] {
  const last = path.questions.reduce((at, q, i) => (lockedQuestions(path).has(q.id) ? i : at), -1);
  return path.questions.filter((q, i) => i >= last && q.id !== id);
}

export function newForm(path: FlowPath): OwnForm {
  const places = placesFor(path, "");
  return {
    isNew: true,
    after: (places.find((q) => q.uses === "location.spot") ?? places[places.length - 1]).id,
    steers: false,
    q: {
      id: newId("q_"),
      uses: OWN,
      own: { name: text(""), detail: "mount", answers: [newAnswer(), newAnswer()] },
      shown: true,
      title: text(""),
      autoSelect: true,
      notSure: true,
      notSureLabel: text("Not sure / show all"),
      answers: { sort: "pinned_then_count", pinned: [], hidden: [], labels: {} },
    },
  };
}
export const formOf = (path: FlowPath, q: FlowQuestion): OwnForm => ({ isNew: false, after: path.questions[path.questions.findIndex((x) => x.id === q.id) - 1].id, steers: steersOnly(q), q: { ...structuredClone(q), notSure: true, notSureLabel: q.notSureLabel ?? text("Not sure / show all") } });

/** A kept form (closed by accident) whose place has gone meanwhile. */
export const withPlace = (path: FlowPath, form: OwnForm): OwnForm => (placesFor(path, form.q.id).some((q) => q.id === form.after) ? form : { ...form, after: newForm(path).after });

/* ---------------- Changing it ---------------- */

const withQ = (form: OwnForm, patch: Partial<FlowQuestion>): OwnForm => ({ ...form, q: { ...form.q, ...patch } });
const withOwn = (form: OwnForm, patch: Partial<NonNullable<FlowQuestion["own"]>>): OwnForm => withQ(form, { own: { ...form.q.own!, ...patch } });

export const setTitle = (form: OwnForm, en: string) => withQ(form, { title: { ...form.q.title, en } });
export const setName = (form: OwnForm, en: string) => withOwn(form, { name: { ...form.q.own!.name, en } });
export function setHelp(form: OwnForm, en: string): OwnForm {
  if (en.trim()) return withQ(form, { help: { ...form.q.help, en } });
  const { help: _gone, ...q } = form.q;
  return { ...form, q };
}
/**
 * What the answers do. One that steers is best asked first: a new one still at the usual
 * place moves there, and back.
 */
export function setSteers(form: OwnForm, path: FlowPath, steers: boolean): OwnForm {
  if (steers === form.steers) return form;
  const { movedFrom, ...rest } = form;
  if (!steers) return { ...rest, steers, after: movedFrom ?? form.after };
  const usual = newForm(path).after;
  return form.isNew && form.after === usual ? { ...rest, steers, after: placesFor(path, form.q.id)[0].id, movedFrom: usual } : { ...rest, steers };
}
export function setAfter(form: OwnForm, after: string): OwnForm {
  const { movedFrom: _chosenNow, ...rest } = form;
  return { ...rest, after };
}
/** Another detail has other values: what the answers keep starts again, their wording stays. */
export const setDetail = (form: OwnForm, detail: KitDetail) => (detail === detailOf(form) ? form : withOwn(form, { detail, answers: form.q.own!.answers.map((a) => ({ ...a, keeps: [] })) }));

const setAnswers = (form: OwnForm, answers: OwnAnswer[]) => withOwn(form, { answers });
const onAnswer = (form: OwnForm, id: string, change: (a: OwnAnswer) => OwnAnswer) => setAnswers(form, form.q.own!.answers.map((a) => (a.id === id ? change(a) : a)));
export const setLabel = (form: OwnForm, id: string, en: string) => onAnswer(form, id, (a) => ({ ...a, label: { ...a.label, en } }));
export const isKept = (a: OwnAnswer, value: string) => a.keeps.some((v) => canon(v) === canon(value));
export const setKeep = (form: OwnForm, id: string, value: string, on: boolean) =>
  onAnswer(form, id, (a) => (isKept(a, value) === on ? a : { ...a, keeps: on ? [...a.keeps, value] : a.keeps.filter((v) => canon(v) !== canon(value)) }));
export const addAnswer = (form: OwnForm) => (form.q.own!.answers.length < MAX_ANSWERS ? setAnswers(form, [...form.q.own!.answers, newAnswer()]) : form);
/** Its picture goes with it. */
export const removeAnswer = (form: OwnForm, id: string) => setAnswers(setPicture(form, id, null), form.q.own!.answers.filter((a) => a.id !== id));
export function moveAnswer(form: OwnForm, id: string, by: -1 | 1): OwnForm {
  const list = [...form.q.own!.answers];
  const i = list.findIndex((a) => a.id === id);
  if (i < 0 || !list[i + by]) return form;
  [list[i], list[i + by]] = [list[i + by], list[i]];
  return setAnswers(form, list);
}
export function setPicture(form: OwnForm, id: string, picture: AnswerPicture | null): OwnForm {
  const { pictures: old = {}, ...rest } = form.q.answers;
  // A picture can arrive after its answer was removed: nobody could see it, and it would block saving.
  if (picture ? !form.q.own!.answers.some((a) => a.id === id) : !old[id]) return form;
  const pictures = { ...old };
  if (picture) pictures[id] = picture;
  else delete pictures[id];
  return withQ(form, { answers: Object.keys(pictures).length ? { ...rest, pictures } : rest });
}

/** Nothing written or ticked yet: filling in the answers loses nothing. */
export const noAnswersYet = (form: OwnForm) => form.q.own!.answers.every((a) => !a.label.en.trim() && !a.keeps.length && !form.q.answers.pictures?.[a.id]);
/** One answer for each of RAM's values, those with the most kits first. */
export const fillAnswers = (form: OwnForm, list: DetailList) =>
  setAnswers(form, list.values.slice(0, MAX_ANSWERS).map(({ value }) => newAnswer(detailOf(form) === "ball" && /^[a-z]$/i.test(value) ? `${value} size` : value, [value])));

/* ---------------- Is it ready? ---------------- */

/** What is still missing, in the order of the form; null when it's complete. */
export function missing(form: OwnForm): string | null {
  const { title, help, own } = form.q;
  const words = own!.answers.map((a) => canon(a.label.en));
  if (!title.en.trim()) return "Write the question.";
  if (!own!.name.en.trim()) return "Give it a short name for the step bar.";
  if (own!.name.en.trim().length > MAX_NAME) return `The short name can have ${MAX_NAME} letters at most.`;
  if (title.en.trim().length > LIMITS.title) return `The question is ${title.en.trim().length} characters long. Use ${LIMITS.title} at most.`;
  if ((help?.en.trim().length ?? 0) > LIMITS.help) return `The help line is ${help!.en.trim().length} characters long. Use ${LIMITS.help} at most.`;
  if (words.length < MIN_ANSWERS) return `Give it at least ${MIN_ANSWERS} answers.`;
  const blank = words.indexOf("");
  if (blank !== -1) return `Write the wording of answer ${blank + 1}.`;
  const long = words.findIndex((w) => w.length > LIMITS.label);
  if (long !== -1) return `The wording of answer ${long + 1} is ${words[long].length} characters long. Use ${LIMITS.label} at most.`;
  const twice = words.findIndex((w, i) => words.indexOf(w) < i);
  if (twice !== -1) return `Two answers are called "${own!.answers[twice].label.en.trim()}".`;
  const none = !form.steers && own!.answers.find((a) => !a.keeps.length);
  if (none) return `Choose which kits the answer "${none.label.en.trim()}" keeps.`;
  return null;
}

/** The list with this question in its place, or why it can't be (problems the page already had are not this change's fault). */
export function applyOwn(flow: QuestionFlow, pathId: string, form: OwnForm): { flow: QuestionFlow; why: string | null } {
  const trim = <T extends { en: string }>(t: T): T => ({ ...t, en: t.en.trim() });
  const { detail: _by, ...own } = form.q.own!;
  const { notSureLabel, ...rest } = form.q;
  const q: FlowQuestion = { ...rest, notSure: !form.steers, ...(!form.steers && { notSureLabel }), title: trim(form.q.title), ...(form.q.help && { help: trim(form.q.help) }), own: { ...own, name: trim(own.name), ...(!form.steers && { detail: detailOf(form) }), answers: own.answers.map((a) => ({ ...a, label: trim(a.label), keeps: form.steers ? [] : a.keeps })) } };
  const next = {
    ...flow,
    paths: flow.paths.map((p) => {
      if (p.id !== pathId) return p;
      const questions = p.questions.filter((x) => x.id !== q.id);
      questions.splice(questions.findIndex((x) => x.id === form.after) + 1, 0, q);
      return { ...p, questions };
    }),
  };
  return { flow: next, why: newProblem(flow, next) };
}

export function removeOwn(flow: QuestionFlow, pathId: string, id: string): { flow: QuestionFlow; why: string | null } {
  const next = { ...flow, paths: flow.paths.map((p) => (p.id === pathId ? { ...p, questions: p.questions.filter((q) => q.id !== id || q.uses !== OWN) } : p)) };
  const users = flow.paths.find((p) => p.id === pathId)?.questions.filter((q) => q.when?.lines.flat().some((part) => part.question === id)) ?? [];
  const names = users.map((q) => `"${ruleOf(q).name}"`).join(" and ");
  return { flow: next, why: users.length ? `The condition on ${names} uses it. Change that first, with "When to ask".` : newProblem(flow, next) };
}

function newProblem(before: QuestionFlow, after: QuestionFlow): string | null {
  const [a, b] = [checkFlow(before), checkFlow(after)];
  const had = new Set(a.ok ? [] : a.problems);
  return b.ok ? null : (b.problems.find((p) => !had.has(p)) ?? null);
}

/* ---------------- What staff should know ---------------- */

/** Things to know before adding it. None of them stops it. `list`: the kits shoppers can reach on its path. */
export function notes(form: OwnForm, list: DetailList, stopAtKits: number): string[] {
  const { answers } = form.q.own!;
  const detail = detailOf(form);
  if (!form.q.shown) return ["It is hidden, so shoppers aren't asked it until you show it again."];
  const { byAnswer, none, several } = answerKits(list, answers);
  const empty = answers.filter((a, i) => a.keeps.length && !byAnswer[i].length);
  if (empty.length === answers.length) return ["No kit on this path has what its answers keep, so shoppers won't be asked it."];
  const out = empty.map((a) => `No kit on this path has what "${a.label.en.trim()}" keeps, so shoppers won't get that answer.`);
  const silent = list.groups.find((g) => !g.values.length)?.kits.length ?? 0;
  if (none.length) {
    const why = silent ? ` For ${silent === none.length ? (silent === 1 ? "it" : "all of them") : silent.toLocaleString("en-US")}, RAM doesn't give the ${KIT_DETAILS[detail].toLowerCase()}.` : "";
    out.push(`${plural(none.length, "kit")} on this path ${none.length === 1 ? "is" : "are"} in none of the answers. Shoppers find ${none.length === 1 ? "it" : "them"} only under "${form.q.notSureLabel?.en ?? "Not sure / show all"}".${why}`);
  }
  if (several) out.push(`${plural(several, "kit")} on this path ${several === 1 ? "is" : "are"} in more than one answer, so ${several === 1 ? "it shows" : "they show"} under each.`);
  if (stopAtKits > 0) out.push(`Questions stop when ${stopAtKits === 1 ? "1 kit is" : `${stopAtKits} kits or fewer are`} left, so some shoppers won't be asked it. It is also skipped when its answers wouldn't change the kits.`);
  return out;
}

/** The same for a question that only steers. `path`: the list with this question in it (applyOwn). */
export function steerNotes(form: OwnForm, path: FlowPath, stopAtKits: number): string[] {
  if (!form.q.shown) return ["It is hidden, so shoppers aren't asked it until you show it again."];
  const out = ["Every answer keeps all kits. There is no \"Not sure / show all\": if shoppers may not know, add an answer for that."];
  const why = whyNotAsked(path, path.questions.find((q) => q.id === form.q.id)!);
  if (why) out.push(why);
  out.push(`It is skipped when its answer wouldn't change which questions come${stopAtKits > 0 ? `, and when ${stopAtKits === 1 ? "1 kit is" : `${stopAtKits} kits or fewer are`} left` : ""}.`);
  return out;
}
