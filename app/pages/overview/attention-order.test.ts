import { describe, expect, test } from "vitest";
import { mostUrgentFirst } from "./attention-order";
import type { AttentionItem } from "./types";

// Overview step 3: "Needs attention" shows the most urgent messages first. Made-up messages.
describe("Needs attention order", () => {
  test("critical, then warning, then info; the server's order kept within each", () => {
    const items: AttentionItem[] = [
      { level: "info", text: "info 1", screen: null },
      { level: "critical", text: "critical 1", screen: null },
      { level: "warning", text: "warning 1", screen: null },
      { level: "info", text: "info 2", screen: null },
      { level: "critical", text: "critical 2", screen: null },
    ];
    expect(mostUrgentFirst(items).map((a) => a.text)).toEqual(["critical 1", "critical 2", "warning 1", "info 1", "info 2"]);
    expect(items[0].text).toBe("info 1"); // the original list isn't changed
  });

  test("all the same level: unchanged", () => {
    const items: AttentionItem[] = ["a", "b", "c"].map((text) => ({ level: "info", text, screen: null }));
    expect(mostUrgentFirst(items)).toEqual(items);
  });
});
