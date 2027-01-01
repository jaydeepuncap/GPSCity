// Question flow (R4a, R14): the list of questions each Builder path asks, in
// order, with the wording shoppers read and staff choices about the answers.
//
// The list is DATA, not code: the default below is published as version 1,
// and staff edit it later on the Question flow screen. Every list, from any
// source, goes through checkFlow() before it is used, so a broken list is
// refused with plain-English reasons instead of breaking the live Builder.
//
// Staff choices (labels, pins, hides) are keyed by RAM's own value (e.g.
// "Car & Truck"), never by position, so they keep matching after each import.
// RAM's data is never changed here.

import defaultFlowJson from "./default-flow.json";

/* ---------------- Format ---------------- */

/** Wording in each language. English is required; other languages can be added later. */
export type Text = { en: string } & Record<string, string>;

/** What a question asks about: one fact the Builder knows for each kit. */
export type FactId =
  | "device.type"
  | "device.make"
  | "device.model"
  | "device.withCase"
  | "location.area"
  | "location.spot"
  | "drilling"
  | "vehicle.year"
  | "vehicle.make"
  | "vehicle.model"
  | "component.group"
  | "component.size"
  | "component.length";

/**
 * A question staff made themselves (approved by Nil, 1 Jan 2027). It asks about no fact
 * of RAM's: staff write its answers, and each keeps the kits with certain values of one
 * detail. Kits that fit no answer stay under "Not sure / show all", so that is always on.
 * Or its answers keep every kit and only decide which later questions are asked (steersOnly).
 */
export const OWN = "own";

/** The details of a kit that staff's own answers can go by. */
export const KIT_DETAILS = { mount: "Mounting method", ball: "Ball size", arm: "Arm length" } as const;
export type KitDetail = keyof typeof KIT_DETAILS;

export interface OwnAnswer {
  /** Made once, never from the wording: links and conditions survive a rewording */
  id: string;
  label: Text;
  /** Keeps the kits whose detail is any of these values, as RAM gives them. Empty when the question only steers. */
  keeps: string[];
}
export interface OwnQuestion {
  /** Short name: in the shopper's progress bar, and for staff */
  name: Text;
  /** Left out: every answer keeps every kit; conditions on later questions use the answers */
  detail?: KitDetail;
  /** In the order shoppers see them */
  answers: OwnAnswer[];
}

/** Ids of staff's own questions and answers. The storefront knows them by this form (ram-builder-steps.js). */
export const OWN_ID_RE = /^q_[a-z0-9]{6}$/;
const OWN_ANSWER_RE = /^a_[a-z0-9]{6}$/;

/**
 * How answers are ordered.
 * - pinned_then_count / pinned_then_az: staff-pinned answers first (in pin order), then by kit count or A–Z
 * - az / count / newest_year: for long lists (makes, models, years), which can't be pinned
 * Ties always fall back to A–Z, so the same answers always give the same order.
 */
export type SortMode = "pinned_then_count" | "pinned_then_az" | "az" | "count" | "newest_year";

/** A picture staff chose for an answer's card, from GPS City's own Shopify Files. */
export interface AnswerPicture {
  /** Shopify's id for the file, so the picker opens with it already ticked */
  id: string;
  /** Its address on Shopify's picture servers */
  url: string;
}

export interface AnswerSettings {
  sort: SortMode;
  /** RAM values shown first, in this order (short lists only) */
  pinned: string[];
  /** RAM values shoppers never see */
  hidden: string[];
  /** RAM value → wording shoppers see (short lists only) */
  labels: Record<string, Text>;
  /** Another spelling RAM uses → the value it counts as (short lists only), e.g. "Fishfinder" → "Fish Finder" */
  sameAs?: Record<string, string>;
  /** Device type only: an answer for devices RAM gives no type for. Leave out to not offer one. */
  noValueOption?: Text;
  /**
   * Device type only: RAM values whose make and model are asked ONLY when they
   * change the kits. For every other type they are always asked.
   */
  modelWhenNeeded?: string[];
  /**
   * Device type only: types whose shoppers choose a vehicle instead of a make and model
   * (VIA_VEHICLE_TYPES) and who are NOT asked for it: they get only kits RAM ties to no vehicle.
   */
  vehicleNotAsked?: string[];
  /** RAM value → the picture on that answer's card (short lists only) */
  pictures?: Record<string, AnswerPicture>;
  /** Device type only: the picture for the "no type" answer */
  noValuePicture?: AnswerPicture;
}

/**
 * One thing a condition looks at: the answer to an earlier question on the same path.
 * Answers are RAM's own values ("Boat"), a spot with its place ("Boat>Rail"), a component
 * group's id, or NOT_SURE / NO_TYPE.
 */
export interface ConditionPart {
  question: string;
  /** Any of these */
  answers: string[];
}

/** When a question is skipped, or the only time it is asked. */
export interface AskCondition {
  mode: "skip" | "only";
  /** Any one line is enough; every part of a line must be true */
  lines: ConditionPart[][];
}

/** "Not sure / show all", and the answer for devices RAM gives no type: in page addresses and in conditions. */
export const NOT_SURE = "not-sure";
export const NO_TYPE = "no-type";
/** RAM's device types that lead to the vehicle on the Device path, in small letters. */
export const VIA_VEHICLE_TYPES = ["laptop"];

export interface FlowQuestion {
  /** Stable id, unique in its path (used in page addresses), e.g. "where" */
  id: string;
  uses: FactId | typeof OWN;
  /** Only, and always, when it uses "own" */
  own?: OwnQuestion;
  shown: boolean;
  title: Text;
  help?: Text;
  /** Select the answer automatically when only one is possible */
  autoSelect: boolean;
  /** Offer "Not sure / show all", which keeps every kit (including kits with no value) */
  notSure: boolean;
  notSureLabel?: Text;
  /** Left out: always asked (see conditions.ts) */
  when?: AskCondition;
  answers: AnswerSettings;
}

export interface FlowPath {
  /** e.g. "device"; whether a path is on or off is set on the Settings screen, not here */
  id: string;
  label: Text;
  questions: FlowQuestion[];
}

export interface ComponentGroup {
  id: string;
  name: Text;
  /** RAM part-type labels in this group */
  ramLabels: string[];
}

export interface QuestionFlow {
  formatVersion: 1;
  settings: {
    /** Show results when this many kits or fewer are left (0 = never stop early) */
    stopAtKits: number;
    /** Tell the shopper screens to show kit counts next to answers */
    showCounts: boolean;
  };
  paths: FlowPath[];
  componentGroups: ComponentGroup[];
}

/* ---------------- What each fact allows ---------------- */

export interface FactRule {
  /** Plain name used in messages and on the admin screen */
  name: string;
  /** Long lists (makes, models, years) change with every import: sort and hide only */
  list: "short" | "long";
  /** Answers the app defines itself (not RAM values), with their default wording */
  fixedValues?: Record<string, string>;
  /** Must come after these, when they are in the same path and shown */
  after?: FactId[];
  /** Can't be in a path without this one */
  needs?: FactId;
}

export const FACTS: Record<FactId, FactRule> = {
  "device.type": { name: "Device type", list: "short" },
  "device.make": { name: "Make", list: "long", needs: "device.type" },
  "device.model": { name: "Model", list: "long", needs: "device.make" },
  "device.withCase": {
    name: "With case or without",
    list: "short",
    fixedValues: { without: "Without case", with: "With case" },
    after: ["device.model"],
    needs: "device.model",
  },
  "location.area": { name: "Where", list: "short" },
  "location.spot": { name: "Exact spot", list: "short", after: ["location.area"] },
  drilling: { name: "Drilling OK?", list: "short", fixedValues: { ok: "Drilling is OK", no: "No drilling" } },
  "vehicle.year": { name: "Year", list: "long" },
  "vehicle.make": { name: "Make", list: "long", needs: "vehicle.year" },
  "vehicle.model": { name: "Model", list: "long", needs: "vehicle.make" },
  "component.group": { name: "Component type", list: "short" },
  "component.size": { name: "Size", list: "short" },
  "component.length": { name: "Length", list: "short" },
};

/** One of staff's own that narrows nothing: its answers only decide which later questions are asked. */
export const steersOnly = (q: Pick<FlowQuestion, "own">) => !!q.own && q.own.detail === undefined;

/** What a question's fact allows; for staff's own question: its name, and its answers as fixed ones. */
export function ruleOf(q: Pick<FlowQuestion, "uses" | "own">): FactRule {
  if (q.uses !== OWN) return FACTS[q.uses];
  return { name: q.own!.name.en.trim(), list: "short", fixedValues: Object.fromEntries(q.own!.answers.map((a) => [a.id, a.label.en.trim()])) };
}

/**
 * Questions that other questions depend on. When one of a chain is in a path,
 * the whole chain must be there, shown, as the path's FIRST questions, in this
 * order; they can't be moved or hidden. The reason is shown next to the lock.
 */
export const CHAINS: Array<Array<{ fact: FactId; reason: string }>> = [
  [
    { fact: "device.type", reason: "Make depends on it: the make list depends on the device type." },
    { fact: "device.make", reason: "Model depends on it: the model list depends on the make." },
    { fact: "device.model", reason: "It must come after Make: the model list depends on the make." },
  ],
  [
    { fact: "vehicle.year", reason: "Make depends on it: the make list depends on the year." },
    { fact: "vehicle.make", reason: "Model depends on it: the model list depends on the year and make." },
    { fact: "vehicle.model", reason: "It must come after Make: the model list depends on the year and make." },
  ],
];

/**
 * A chain applies when a question that depends on its first step is in the
 * path. "Device type" alone (as in the Vehicle path) is not locked.
 */
function chainActive(chain: (typeof CHAINS)[number], facts: Array<string | null>): boolean {
  return chain.slice(1).some((c) => facts.includes(c.fact));
}

const SORTS_SHORT: SortMode[] = ["pinned_then_count", "pinned_then_az"];
const SORTS_LONG: SortMode[] = ["az", "count"];

export const LIMITS = { paths: 10, questions: 20, title: 120, help: 300, label: 80, ramValue: 200, values: 5000, groups: 200, id: 30, conditionLines: 3, conditionParts: 2, conditionAnswers: 200, ownQuestions: 3, ownAnswersMin: 2, ownAnswers: 12, ownName: 20 };
const ID_RE = /^[a-z][a-z0-9_]*$/;
const LANG_RE = /^[a-z]{2}$/;
/** Only pictures in Shopify's own Files: shoppers' browsers must never load one from another site. */
export const PICTURE_ID_RE = /^gid:\/\/shopify\/MediaImage\/\d{1,20}$/;
export const PICTURE_URL_RE = /^https:\/\/cdn\.shopify\.com\/s\/files\/[\w\-./%~+?=&]{1,500}$/;

/* ---------------- Checking ---------------- */

export type CheckResult = { ok: true; flow: QuestionFlow } | { ok: false; problems: string[] };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Check a question list from any source (the default file, the database, the
 * admin screen). Returns every problem found, in plain English, or the list
 * itself when it is safe to use.
 */
export function checkFlow(input: unknown): CheckResult {
  const problems: string[] = [];
  const say = (where: string, what: string) => problems.push(where ? `${where}: ${what}` : what);

  if (!isObj(input)) return { ok: false, problems: ["The question list is missing or isn't in the right format."] };

  const unknownKeys = (obj: Record<string, unknown>, allowed: string[], where: string) => {
    for (const k of Object.keys(obj)) if (!allowed.includes(k)) say(where, `"${k}" isn't a setting the Builder knows (a typo?).`);
  };

  const text = (v: unknown, where: string, what: string, max: number, required = true): boolean => {
    if (v === undefined && !required) return true;
    if (!isObj(v)) {
      say(where, `${what} is missing.`);
      return false;
    }
    let good = true;
    for (const [lang, s] of Object.entries(v)) {
      if (!LANG_RE.test(lang)) {
        say(where, `${what} has wording for "${lang}", which isn't a two-letter language code.`);
        good = false;
      } else if (typeof s !== "string") {
        say(where, `${what} (${lang}) must be text.`);
        good = false;
      } else if (s.length > max) {
        say(where, `${what} (${lang}) is longer than ${max} characters.`);
        good = false;
      }
    }
    if (typeof v.en !== "string" || !v.en.trim()) {
      say(where, `${what} needs English wording.`);
      good = false;
    }
    return good;
  };

  const stringList = (v: unknown, where: string, what: string): string[] | null => {
    if (!Array.isArray(v) || v.some((s) => typeof s !== "string" || !s.trim() || s.length > LIMITS.ramValue)) {
      say(where, `${what} must be a list of answers.`);
      return null;
    }
    if (v.length > LIMITS.values) say(where, `${what} has more than ${LIMITS.values} entries.`);
    const seen = new Set<string>();
    for (const s of v as string[]) {
      if (seen.has(s)) say(where, `${what} lists "${s}" twice.`);
      seen.add(s);
    }
    return v as string[];
  };

  unknownKeys(input, ["formatVersion", "settings", "paths", "componentGroups"], "");
  if (input.formatVersion !== 1) say("", "The question list's format version must be 1.");

  // Settings
  if (!isObj(input.settings)) say("Flow settings", "missing.");
  else {
    const s = input.settings;
    unknownKeys(s, ["stopAtKits", "showCounts"], "Flow settings");
    if (typeof s.stopAtKits !== "number" || !Number.isInteger(s.stopAtKits) || s.stopAtKits < 0 || s.stopAtKits > 50) {
      say("Flow settings", '"Stop early" must be a whole number from 0 to 50.');
    }
    if (typeof s.showCounts !== "boolean") say("Flow settings", '"Show kit counts to shoppers" must be on or off.');
  }

  // Paths
  if (!Array.isArray(input.paths) || input.paths.length === 0) say("", "There must be at least one path.");
  else {
    if (input.paths.length > LIMITS.paths) say("", `There can be at most ${LIMITS.paths} paths.`);
    const pathIds = new Set<string>();
    input.paths.forEach((p, pi) => {
      if (!isObj(p)) return say(`Path ${pi + 1}`, "isn't in the right format.");
      const pid = typeof p.id === "string" ? p.id : "";
      const pname = isObj(p.label) && typeof p.label.en === "string" && p.label.en.trim() ? p.label.en : pid || `${pi + 1}`;
      const where = `${pname} path`;
      unknownKeys(p, ["id", "label", "questions"], where);
      if (!ID_RE.test(pid) || pid.length > LIMITS.id) say(where, "its id must be short lowercase letters, numbers or _.");
      else if (pathIds.has(pid)) say(where, `there are two paths with the id "${pid}".`);
      pathIds.add(pid);
      text(p.label, where, "The path name", LIMITS.label);
      checkQuestions(p.questions, where);
    });
  }

  // Component groups
  if (!Array.isArray(input.componentGroups)) say("Component types", "the group list is missing.");
  else {
    if (input.componentGroups.length > LIMITS.groups) say("Component types", `there can be at most ${LIMITS.groups} groups.`);
    const ids = new Set<string>();
    const labelOwner = new Map<string, string>();
    input.componentGroups.forEach((g, gi) => {
      if (!isObj(g)) return say(`Component type ${gi + 1}`, "isn't in the right format.");
      const gname = isObj(g.name) && typeof g.name.en === "string" && g.name.en.trim() ? g.name.en : `${gi + 1}`;
      const where = `Component type "${gname}"`;
      unknownKeys(g, ["id", "name", "ramLabels"], where);
      const gid = typeof g.id === "string" ? g.id : "";
      if (!ID_RE.test(gid) || gid.length > LIMITS.id) say(where, "its id must be short lowercase letters, numbers or _.");
      else if (ids.has(gid)) say(where, `there are two groups with the id "${gid}".`);
      ids.add(gid);
      text(g.name, where, "The group name", LIMITS.label);
      const labels = stringList(g.ramLabels, where, "RAM's labels");
      if (labels && labels.length === 0) say(where, "it has no RAM labels in it, so shoppers would find nothing under it.");
      for (const l of labels ?? []) {
        const owner = labelOwner.get(l);
        if (owner && owner !== gname) say(where, `RAM's label "${l}" is also in "${owner}". A label can be in one group only.`);
        labelOwner.set(l, gname);
      }
    });
  }

  return problems.length ? { ok: false, problems } : { ok: true, flow: input as unknown as QuestionFlow };

  function checkQuestions(qs: unknown, pathWhere: string) {
    if (!Array.isArray(qs) || qs.length === 0) return say(pathWhere, "it has no questions.");
    if (qs.length > LIMITS.questions) say(pathWhere, `it has more than ${LIMITS.questions} questions.`);
    const valid = qs.filter(isObj);
    if (valid.length !== qs.length) say(pathWhere, "a question isn't in the right format.");

    const ids = new Set<string>();
    /** Per question, in order; null when it isn't usable */
    const rules: Array<FactRule | null> = [];
    const facts: Array<FactId | null> = [];
    const name = (q: Record<string, unknown>) =>
      isObj(q.title) && typeof q.title.en === "string" && q.title.en.trim()
        ? `"${q.title.en}"`
        : typeof q.uses === "string" && Object.hasOwn(FACTS, q.uses)
          ? `"${FACTS[q.uses as FactId].name}"`
          : "a question";

    for (const q of valid) {
      const where = `${pathWhere}, question ${name(q)}`;
      unknownKeys(q, ["id", "uses", "own", "shown", "title", "help", "autoSelect", "notSure", "notSureLabel", "when", "answers"], where);
      const qid = typeof q.id === "string" ? q.id : "";
      if (!ID_RE.test(qid) || qid.length > LIMITS.id) say(where, "its id must be short lowercase letters, numbers or _.");
      else if (ids.has(qid)) say(where, `two questions use the id "${qid}".`);
      ids.add(qid);

      const own = q.uses === OWN;
      const fact = typeof q.uses === "string" && Object.hasOwn(FACTS, q.uses) ? (q.uses as FactId) : null;
      const rule = own ? checkOwn(q, where) : fact && FACTS[fact];
      if (!own && q.own !== undefined) say(where, "it has answers of its own, but it asks about one of the Builder's facts.");
      if (!own && OWN_ID_RE.test(qid)) say(where, "its id is kept for questions you add yourself.");
      if (own) {
        // Nothing more to check about a fact.
      } else if (!fact) say(where, `it asks about "${String(q.uses)}", which the Builder doesn't know. Adding a new kind of question is a developer job.`);
      else if (facts.includes(fact)) say(where, `two questions ask about ${FACTS[fact].name}.`);
      facts.push(fact);
      rules.push(rule);

      if (typeof q.shown !== "boolean") say(where, '"Shown" must be on or off.');
      if (typeof q.autoSelect !== "boolean") say(where, '"Select automatically" must be on or off.');
      if (typeof q.notSure !== "boolean") say(where, '"Not sure / show all" must be on or off.');
      text(q.title, where, "The question title", LIMITS.title);
      text(q.help, where, "The help line", LIMITS.help, false);
      if (q.notSure === true) text(q.notSureLabel, where, 'The "Not sure / show all" wording', LIMITS.label);
      else text(q.notSureLabel, where, 'The "Not sure / show all" wording', LIMITS.label, false);
      if (rule) checkAnswers(q.answers, fact, rule, where);
      if (q.when !== undefined) checkCondition(q.when, where);
    }

    const owns = valid.filter((q) => q.uses === OWN);
    if (owns.length > LIMITS.ownQuestions) say(pathWhere, `it has more than ${LIMITS.ownQuestions} questions of your own.`);
    if (owns.length && facts.some((f) => f?.startsWith("component."))) say(pathWhere, "it asks about loose parts, so you can't add questions of your own to it.");

    // Order and locks (only when every question is one the Builder can ask)
    if (rules.includes(null)) return;
    const names = rules.map((r) => r!.name.toLowerCase());
    valid.forEach((q, i) => {
      if (q.uses === OWN && names.some((n, j) => n === names[i] && (valid[j].uses !== OWN || j < i))) say(pathWhere, `two questions have the short name "${rules[i]!.name}".`);
    });
    const shown = (f: FactId) => valid.find((q) => q.uses === f)?.shown === true;
    const pos = (f: FactId) => facts.indexOf(f);
    const label = (f: FactId) => `"${FACTS[f].name}"`;

    for (const f of facts) {
      if (!f) continue;
      const rule = FACTS[f];
      if (rule.needs && !facts.includes(rule.needs)) say(pathWhere, `${label(f)} can't be asked without ${label(rule.needs)}.`);
      for (const a of rule.after ?? []) {
        if (facts.includes(a) && shown(a) && pos(f) < pos(a)) say(pathWhere, `${label(f)} must come after ${label(a)}.`);
      }
    }

    let lockedCount = 0;
    for (const chain of CHAINS) {
      if (!chainActive(chain, facts)) continue;
      for (const c of chain) {
        if (!facts.includes(c.fact)) say(pathWhere, `${label(c.fact)} is missing. ${c.reason}`);
        else if (!shown(c.fact)) say(pathWhere, `${label(c.fact)} can't be hidden. ${c.reason}`);
      }
      const order = chain.map((c) => pos(c.fact));
      for (let i = 0; i < chain.length && !order.includes(-1); i++) {
        if (order[i] !== lockedCount + i) say(pathWhere, `${label(chain[i].fact)} must be question ${lockedCount + i + 1}. ${chain[i].reason}`);
      }
      lockedCount += chain.length;
    }

    checkConditionUses(valid, facts, rules as FactRule[], pathWhere);

    if (valid.every((q) => q.shown === false)) say(pathWhere, "every question is hidden, so shoppers would get no questions.");
  }

  /** A question of staff's own. Returns what it allows, or null when it can't be used. */
  function checkOwn(q: Record<string, unknown>, where: string): FactRule | null {
    const before = problems.length;
    if (typeof q.id !== "string" || !OWN_ID_RE.test(q.id)) say(where, "its id isn't in the form of a question you add yourself.");
    const own = q.own;
    if (!isObj(own)) {
      say(where, "its answers are missing.");
      return null;
    }
    const steers = own.detail === undefined;
    if (steers && q.notSure !== false) say(where, '"Not sure / show all" must be off: every answer keeps every kit already.');
    if (!steers && q.notSure !== true) say(where, '"Not sure / show all" must be on: shoppers find the kits that fit none of its answers only there.');
    unknownKeys(own, ["name", "detail", "answers"], where);
    text(own.name, where, "The short name", LIMITS.ownName);
    if (!steers && (typeof own.detail !== "string" || !Object.hasOwn(KIT_DETAILS, own.detail))) say(where, "choose what its answers go by.");
    if (!Array.isArray(own.answers) || own.answers.length < LIMITS.ownAnswersMin || own.answers.length > LIMITS.ownAnswers) {
      say(where, `it needs ${LIMITS.ownAnswersMin} to ${LIMITS.ownAnswers} answers.`);
      return null;
    }
    const ids = new Set<unknown>();
    const words = new Set<string>();
    own.answers.forEach((a, i) => {
      if (!isObj(a)) return say(where, `answer ${i + 1} isn't in the right format.`);
      unknownKeys(a, ["id", "label", "keeps"], where);
      if (typeof a.id !== "string" || !OWN_ANSWER_RE.test(a.id)) say(where, `the id of answer ${i + 1} isn't in the right form.`);
      else if (ids.has(a.id)) say(where, `two answers have the same id ("${a.id}").`);
      ids.add(a.id);
      if (text(a.label, where, `The wording of answer ${i + 1}`, LIMITS.label)) {
        const word = (a.label as Text).en.trim().toLowerCase();
        if (words.has(word)) say(where, `two answers are called "${(a.label as Text).en.trim()}".`);
        words.add(word);
      }
      const keeps = stringList(a.keeps, where, `What answer ${i + 1} keeps`);
      if (steers && keeps?.length) say(where, `answer ${i + 1} chooses kits, but this question only decides which later questions are asked.`);
      if (!steers && keeps && !keeps.length) say(where, `choose which kits answer ${i + 1} keeps.`);
    });
    return problems.length === before ? ruleOf(q as unknown as FlowQuestion) : null;
  }

  /** The condition's own format. Whether RAM has its answers right now is NOT checked here: an import must never break the published list. */
  function checkCondition(c: unknown, where: string) {
    if (!isObj(c)) return say(where, "its condition isn't in the right format.");
    unknownKeys(c, ["mode", "lines"], where);
    if (c.mode !== "skip" && c.mode !== "only") say(where, 'its condition must be "skip when" or "ask only when".');
    if (!Array.isArray(c.lines) || c.lines.length === 0) return say(where, "its condition is empty. Choose at least one answer, or always ask it.");
    if (c.lines.length > LIMITS.conditionLines) say(where, `its condition can have at most ${LIMITS.conditionLines} cases.`);
    for (const line of c.lines) {
      if (!Array.isArray(line) || line.length === 0) {
        say(where, "a case in its condition is empty.");
        continue;
      }
      if (line.length > LIMITS.conditionParts) say(where, `a case in its condition can look at ${LIMITS.conditionParts} questions at most.`);
      const seen = new Set<unknown>();
      for (const part of line) {
        if (!isObj(part) || typeof part.question !== "string") {
          say(where, "its condition doesn't say which question it looks at.");
          continue;
        }
        unknownKeys(part, ["question", "answers"], where);
        if (seen.has(part.question)) say(where, "a case in its condition looks at the same question twice. Choose all its answers in one place.");
        seen.add(part.question);
        const answers = stringList(part.answers, where, "The answers in its condition");
        if (answers && answers.length === 0) say(where, "its condition needs at least one answer.");
        if (answers && answers.length > LIMITS.conditionAnswers) say(where, `its condition can name at most ${LIMITS.conditionAnswers} answers.`);
      }
    }
  }

  /** A condition can only look at earlier questions that are asked, and never decides a locked one. */
  function checkConditionUses(valid: Record<string, unknown>[], facts: Array<FactId | null>, rules: FactRule[], pathWhere: string) {
    const nameAt = (i: number) => `"${rules[i].name}"`;
    valid.forEach((q, i) => {
      if (!isObj(q.when) || !Array.isArray(q.when.lines)) return;
      if (CHAINS.some((chain) => chainActive(chain, facts) && chain.some((c) => c.fact === facts[i]))) {
        say(pathWhere, `${nameAt(i)} is locked, so it can't have a condition.`);
      }
      const told = new Set<number>();
      for (const part of q.when.lines.flat()) {
        if (!isObj(part) || typeof part.question !== "string") continue;
        const j = valid.findIndex((x) => x.id === part.question);
        if (j === -1 && OWN_ID_RE.test(part.question)) {
          say(pathWhere, `${nameAt(i)} has a condition that uses a question you removed. Change that condition first.`);
          continue;
        }
        if (j === -1) {
          say(pathWhere, `${nameAt(i)} has a condition on a question that isn't on this path ("${part.question}").`);
          continue;
        }
        const fact = facts[j];
        if (!told.has(j)) {
          told.add(j);
          if (rules[j].list === "long") say(pathWhere, `${nameAt(i)} has a condition on ${nameAt(j)}, a long list that changes with every import. Use a question with cards.`);
          if (j >= i) say(pathWhere, `${nameAt(i)} has a condition that uses ${nameAt(j)}, so ${nameAt(j)} must come before it. Change that condition first.`);
          if (valid[j].shown === false) say(pathWhere, `${nameAt(i)} has a condition that uses ${nameAt(j)}, so ${nameAt(j)} can't be hidden. Change that condition first.`);
        }
        const known = rules[j].fixedValues;
        for (const a of Array.isArray(part.answers) ? part.answers : []) {
          if (a === NOT_SURE && steersOnly(valid[j] as Pick<FlowQuestion, "own">)) say(pathWhere, `${nameAt(i)} has a condition that uses "Not sure" of ${nameAt(j)}, which a question that only decides later questions doesn't have. Change that condition first.`);
          if (typeof a !== "string" || a === NOT_SURE) continue;
          if (known && !fact && !Object.hasOwn(known, a)) say(pathWhere, `${nameAt(i)} has a condition that uses an answer you removed from ${nameAt(j)}. Change that condition first.`);
          else if (known && !Object.hasOwn(known, a)) say(pathWhere, `${nameAt(i)} has a condition on "${a}", which isn't an answer to ${nameAt(j)}.`);
          if (fact === "location.spot" && !/^[^>]*[^>\s][^>]*>.*\S/.test(a)) say(pathWhere, `${nameAt(i)} has a condition on the spot "${a}", which needs its place too.`);
        }
      }
    });
  }

  function picture(p: unknown, where: string, what: string) {
    if (!isObj(p)) return say(where, `${what} isn't in the right format.`);
    unknownKeys(p, ["id", "url"], where);
    if (typeof p.id !== "string" || !PICTURE_ID_RE.test(p.id) || typeof p.url !== "string" || !PICTURE_URL_RE.test(p.url)) {
      say(where, `${what} must be a picture from Shopify's Files. Choose it again.`);
    }
  }

  /** `fact`: null for a question of staff's own, whose wording and order are in the question itself. */
  function checkAnswers(a: unknown, fact: FactId | null, rule: FactRule, where: string) {
    if (!isObj(a)) return say(where, "its answer settings are missing.");
    unknownKeys(a, ["sort", "pinned", "hidden", "labels", "sameAs", "noValueOption", "modelWhenNeeded", "vehicleNotAsked", "pictures", "noValuePicture"], where);

    const sorts = rule.list === "short" ? SORTS_SHORT : fact === "vehicle.year" ? [...SORTS_LONG, "newest_year" as SortMode] : SORTS_LONG;
    if (!sorts.includes(a.sort as SortMode)) say(where, `the answer order can't be "${String(a.sort)}" here.`);

    const pinned = stringList(a.pinned, where, "Pinned answers") ?? [];
    const hidden = stringList(a.hidden, where, "Hidden answers") ?? [];
    for (const v of pinned) if (hidden.includes(v)) say(where, `"${v}" is both pinned and hidden.`);

    const labels = isObj(a.labels) ? a.labels : null;
    if (!labels) say(where, "its answer wording is missing.");
    const sameAs = a.sameAs === undefined ? {} : isObj(a.sameAs) ? a.sameAs : null;
    if (!sameAs) say(where, '"Same as" must be a list of spellings.');

    const pictures = a.pictures === undefined ? {} : isObj(a.pictures) ? a.pictures : null;
    if (!pictures) say(where, "its answer pictures aren't in the right format.");
    for (const [value, p] of Object.entries(pictures ?? {})) picture(p, where, `The picture for "${rule.fixedValues && !fact ? (rule.fixedValues[value] ?? "a removed answer") : value}"`);

    if (!fact && (pinned.length || hidden.length || Object.keys(labels ?? {}).length || Object.keys(sameAs ?? {}).length)) {
      say(where, "answers of your own can't be pinned, hidden, renamed or merged here: change the answers themselves.");
    }
    if (rule.list === "long") {
      if (pictures && Object.keys(pictures).length) say(where, `${rule.name} is a long list shown as a drop-down: answers can't have pictures.`);
      if (pinned.length) say(where, `${rule.name} is a long list that changes with every import: it can be sorted, but answers can't be pinned.`);
      if (labels && Object.keys(labels).length) say(where, `${rule.name} is a long list that changes with every import: answers can't be renamed.`);
      if (sameAs && Object.keys(sameAs).length) say(where, `${rule.name} is a long list: "same as" spellings aren't allowed.`);
    }
    for (const [value, t] of Object.entries(labels ?? {})) text(t, where, `The wording for "${value}"`, LIMITS.label);
    for (const [from, to] of Object.entries(sameAs ?? {})) {
      if (typeof to !== "string" || !to.trim()) say(where, `"${from}" must count as another answer.`);
      else if (to === from) say(where, `"${from}" can't count as itself.`);
      else if (to in (sameAs ?? {})) say(where, `"${from}" counts as "${to}", which itself counts as something else. Point it straight at the final answer.`);
    }

    if (rule.fixedValues) {
      const known = Object.keys(rule.fixedValues);
      const used = [...pinned, ...hidden, ...Object.keys(labels ?? {}), ...Object.keys(sameAs ?? {}), ...Object.keys(pictures ?? {})];
      // Staff know their own answers by wording, not by id.
      if (!fact) {
        if (used.some((v) => !known.includes(v))) say(where, "it still has a picture or other setting for an answer you removed.");
      } else for (const v of used) if (!known.includes(v)) say(where, `"${v}" isn't one of its answers (${known.join(", ")}).`);
    }

    if (a.noValueOption !== undefined) {
      if (fact !== "device.type") say(where, 'Only "Device type" can have an answer for devices with no type.');
      else text(a.noValueOption, where, "The wording for devices with no type", LIMITS.label);
    }
    if (a.modelWhenNeeded !== undefined) {
      if (fact !== "device.type") say(where, 'Only "Device type" can say when make and model are asked.');
      else stringList(a.modelWhenNeeded, where, "Device types whose make and model are asked only when needed");
    }
    if (a.vehicleNotAsked !== undefined) {
      if (fact !== "device.type") say(where, 'Only "Device type" can say when the vehicle is asked.');
      else for (const v of stringList(a.vehicleNotAsked, where, "Device types whose vehicle isn't asked") ?? []) {
        if (!VIA_VEHICLE_TYPES.includes(v.trim().toLowerCase())) say(where, `"${v}" can't skip the vehicle: its shoppers aren't asked for one.`);
      }
    }
    if (a.noValuePicture !== undefined) {
      if (a.noValueOption === undefined) say(where, "There's a picture for devices with no type, but no answer for them.");
      else picture(a.noValuePicture, where, "The picture for devices with no type");
    }
  }
}

/** The default question list: the steps Nil approved on 21 Dec 2026 (published as version 1). */
export function defaultFlow(): QuestionFlow {
  const copy: unknown = JSON.parse(JSON.stringify(defaultFlowJson));
  const result = checkFlow(copy);
  if (!result.ok) throw new Error(`The default question list is broken: ${result.problems.join(" ")}`);
  return result.flow;
}

/** Which questions can't be moved or hidden in a path, with the reason to show next to the lock. */
export function lockedQuestions(path: FlowPath): Map<string, string> {
  const locked = new Map<string, string>();
  for (const chain of CHAINS) {
    if (!chainActive(chain, path.questions.map((q) => q.uses))) continue;
    for (const c of chain) {
      const q = path.questions.find((x) => x.uses === c.fact);
      if (q) locked.set(q.id, c.reason);
    }
  }
  return locked;
}
