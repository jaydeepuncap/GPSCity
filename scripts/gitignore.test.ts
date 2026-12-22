import { execFileSync } from "node:child_process";
import { describe, expect, test } from "vitest";

// 10.5 (S6): this repository is public, so the "never save" list (.gitignore)
// must refuse client data and secrets in ANY folder, while keeping the code,
// the blank settings example and made-up test data. Asks git itself; the paths
// are made-up names, no files are created. Skipped outside a git checkout.

function ignored(paths: string[]): string[] {
  try {
    // --no-index: judge the names by the rules alone.
    const out = execFileSync("git", ["check-ignore", "--no-index", ...paths], { encoding: "utf8" });
    return out.split("\n").filter(Boolean);
  } catch (err) {
    const e = err as { status?: number; stdout?: string };
    if (e.status === 1) return []; // none ignored
    throw err;
  }
}
const inGit = (() => {
  try {
    execFileSync("git", ["rev-parse", "--is-inside-work-tree"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

describe.skipIf(!inGit)("the 'never save' list (.gitignore)", () => {
  test("refuses client files and secrets, in any folder", () => {
    const blocked = [
      "RAM-Shopify-Feed_1.json",
      "worker/RAM-Shopify-Feed (1).json",
      "scratch/ram-feed-copy.json",
      "docs/products-feed.xml",
      "gpscity-products.csv",
      "docs/exports/gpscity-products.csv",
      "worker/tests/old-export.xlsx",
      "app/ram-feed.zip",
      "data/anything.txt",
      ".dev.vars",
      ".dev.vars.production",
      ".env",
      ".env.production",
      "worker/.env.local",
      "certs/shopify.pem",
      "private.key",
      "local-copy.sqlite",
      "real-expected.json",
      "worker/test-support/real-expected-2026.json",
    ];
    expect(ignored(blocked)).toEqual(blocked);
  });

  test("keeps the code, the blank example settings and made-up test data", () => {
    const kept = [
      ".env.example",
      "worker/import/read-feed.ts",
      "worker/import/read-feed.test.ts",
      "migrations/meta/_journal.json",
      "package.json",
      "engine/tests/fixtures/made-up-feed.json",
      "engine/tests/fixtures/made-up-products.csv",
      "docs/real-expected.example.json",
      "worker/test-support/real-expected.ts",
    ];
    expect(ignored(kept)).toEqual([]);
  });

  test("no file already saved in the repository is on the list", () => {
    const out = execFileSync("git", ["ls-files", "-i", "-c", "--exclude-standard"], { encoding: "utf8" });
    expect(out.trim()).toBe("");
  });
});
