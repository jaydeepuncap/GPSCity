import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";

// The developer upload command refuses anything that isn't a .json file before
// it uploads or imports. Uses tiny MADE-UP files in a temporary folder; nothing
// reaches any storage or the network.

const dir = mkdtempSync(join(tmpdir(), "import-file-test-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function runCommand(file: string, ...flags: string[]) {
  const r = spawnSync("npx", ["tsx", "scripts/import-file.ts", file, ...flags], { encoding: "utf8", timeout: 60_000 });
  return { status: r.status, output: `${r.stdout}${r.stderr}` };
}

describe("npm run import:file: .json files only", () => {
  test("a .csv file is refused before anything is uploaded", () => {
    const file = join(dir, "products.csv");
    writeFileSync(file, "sku,title\nEXAMPLE-1,Example\n");
    const r = runCommand(file);
    expect(r.status).toBe(1);
    expect(r.output).toContain(`Only RAM's .json feed files can be imported (got "products.csv"). If RAM sent a .zip, unzip it first.`);
    expect(r.output).not.toContain("Uploading");
  }, 60_000);

  test("a .JSON file passes this check (it stops at the next check, so nothing is uploaded)", () => {
    const file = join(dir, "Example-Feed.JSON");
    writeFileSync(file, "{}");
    const r = runCommand(file, "--local", "--production");
    expect(r.status).toBe(1);
    expect(r.output).toContain("Choose --local or --production, not both.");
    expect(r.output).not.toContain("Only RAM's .json feed files");
  }, 60_000);
});
