// What staff's own questions can go by (KIT_DETAILS in flow.ts): RAM's values
// for each detail, and the kits behind them, for the "Add question" pop-up and
// the check before publishing. Counting is the shoppers' rule: a kit counts for
// an answer when ANY of its values is one the answer keeps, whatever the capitals.
import type { FactsList } from "./facts";
import { KIT_DETAILS, type KitDetail } from "./flow";

const canon = (s: string) => s.trim().toLowerCase();

export interface DetailList {
  /** RAM's values, most kits first */
  values: Array<{ value: string; kits: number }>;
  /** Kits with exactly the same values, together (none = RAM gives no value). Every kit is in one group. */
  groups: Array<{ values: string[]; kits: string[] }>;
}
export type KitDetailLists = Record<KitDetail, DetailList>;

export function detailList(kits: FactsList["kits"], detail: KitDetail): DetailList {
  /** Spelled as RAM does most often */
  const spellings = new Map<string, Map<string, number>>();
  const groups = new Map<string, { keys: string[]; kits: string[] }>();
  for (const k of kits) {
    const keys = new Set<string>();
    for (const v of k.details?.[detail] ?? []) {
      const key = canon(v);
      if (!key || keys.has(key)) continue;
      keys.add(key);
      const s = spellings.get(key) ?? new Map<string, number>();
      spellings.set(key, s.set(v.trim(), (s.get(v.trim()) ?? 0) + 1));
    }
    const sorted = [...keys].sort();
    const id = JSON.stringify(sorted);
    const g = groups.get(id) ?? { keys: sorted, kits: [] };
    g.kits.push(k.sku);
    groups.set(id, g);
  }
  const text = (key: string) => [...spellings.get(key)!].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "en"))[0][0];
  const count = (key: string) => [...spellings.get(key)!.values()].reduce((a, b) => a + b, 0);
  return {
    values: [...spellings.keys()].map((key) => ({ value: text(key), kits: count(key) })).sort((a, b) => b.kits - a.kits || a.value.localeCompare(b.value, "en")),
    groups: [...groups.values()].map((g) => ({ values: g.keys.map(text), kits: g.kits })),
  };
}

export const kitDetailLists = (kits: FactsList["kits"]) => Object.fromEntries((Object.keys(KIT_DETAILS) as KitDetail[]).map((d) => [d, detailList(kits, d)])) as KitDetailLists;

/** The kits behind each answer, those in no answer, and how many are in more than one. */
export function answerKits(list: DetailList, answers: Array<{ keeps: string[] }>): { byAnswer: string[][]; none: string[]; several: number } {
  const keeps = answers.map((a) => new Set(a.keeps.map(canon)));
  const byAnswer: string[][] = answers.map(() => []);
  const none: string[] = [];
  let several = 0;
  for (const g of list.groups) {
    const at = keeps.flatMap((k, i) => (g.values.some((v) => k.has(canon(v))) ? [i] : []));
    for (const i of at) byAnswer[i].push(...g.kits);
    if (!at.length) none.push(...g.kits);
    if (at.length > 1) several += g.kits.length;
  }
  return { byAnswer, none, several };
}
