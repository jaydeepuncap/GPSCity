// The kits shoppers can reach on a path at all. Most kits on offer fit no
// device (or no vehicle) a shopper can choose, so counting every kit would
// tell staff about kits no shopper on that path ever sees.
import type { KitFacts, FactsList } from "./facts";
import { lockedQuestions, type QuestionFlow } from "./flow";
import { walkFlow } from "./next-step";

/**
 * The kits left after the locked questions, whatever the answers. Every later
 * question only narrows these, so the long walk over all of them isn't needed.
 */
export function reachableKits(flow: QuestionFlow, pathId: string, facts: FactsList): KitFacts[] {
  const cut = {
    ...flow,
    paths: flow.paths.map((p) => {
      const locked = lockedQuestions(p);
      return p.id === pathId ? { ...p, questions: p.questions.filter((q) => locked.has(q.id)) } : p;
    }),
  };
  const skus = new Set<string>();
  walkFlow(cut, pathId, facts, { results: (e) => e.skus.forEach((s) => skus.add(s)) });
  return facts.kits.filter((k) => skus.has(k.sku));
}
