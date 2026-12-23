import { existsSync, readFileSync } from "node:fs";

// Expected answers for the tests that read the REAL files (RAM's feed, GPS
// City's products). The repository is public, so those answers are not written
// in the tests: they live in a private JSON file next to the real files, given
// by REAL_EXPECTED_FILE and never committed (.gitignore refuses
// real-expected*.json). docs/real-expected.example.json shows its shape, with
// made-up values.
//
// Only call this inside a real-file test: those are skipped when the real
// files aren't there. With the real files but no answer, the test FAILS with
// a message naming the missing key; it is never skipped silently.

let loaded: { path: string; data: unknown } | null = null;

function load(): unknown {
  const path = process.env.REAL_EXPECTED_FILE;
  if (!path) throw new Error("The real-file tests need their expected answers: set REAL_EXPECTED_FILE to your private real-expected.json (see docs/real-expected.example.json).");
  if (!existsSync(path)) throw new Error(`REAL_EXPECTED_FILE points to a file that isn't there: ${path}`);
  if (loaded?.path !== path) {
    try {
      loaded = { path, data: JSON.parse(readFileSync(path, "utf8")) };
    } catch (err) {
      throw new Error(`REAL_EXPECTED_FILE isn't valid JSON: ${(err as Error).message}`);
    }
  }
  return loaded.data;
}

/** The private expected answer at a dotted key, e.g. realExpected("feed.products"). */
export function realExpected<T = number>(key: string): T {
  let at: unknown = load();
  for (const part of key.split(".")) {
    if (typeof at !== "object" || at === null || !(part in at)) {
      throw new Error(`Add "${key}" to your private expected-answers file (REAL_EXPECTED_FILE). It isn't there, so this test can't check its answer.`);
    }
    at = (at as Record<string, unknown>)[part];
  }
  return at as T;
}

/** RAM's file totals the import counts (feed.*), in the shape of the import's counts. */
export function realFeedCounts() {
  return {
    products: realExpected("feed.products"),
    kits: realExpected("feed.kits"),
    kitsWithParts: realExpected("feed.kitsWithParts"),
    partReferences: realExpected("feed.partReferences"),
    devices: realExpected("feed.devices"),
  };
}

/** One of the brief's Builder acceptance checks (A–E): the shopper's answers and what they must find. */
export function realAcceptance<T extends Record<string, unknown>>(letter: "A" | "B" | "C" | "D" | "E"): { answers: import("../../engine/types").Answers } & T {
  return realExpected(`acceptance.${letter}`);
}
