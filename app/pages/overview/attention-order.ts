import type { AttentionItem } from "./types";

const RANK: Record<AttentionItem["level"], number> = { critical: 0, warning: 1, info: 2 };

/** "Needs attention", most urgent first: critical, then warning, then info; each keeps the server's order. */
export function mostUrgentFirst(items: AttentionItem[]): AttentionItem[] {
  return items
    .map((item, i) => ({ item, i }))
    .sort((a, b) => RANK[a.item.level] - RANK[b.item.level] || a.i - b.i)
    .map((x) => x.item);
}
