import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";

// P13: the deploy check refuses releases that would hit the wrong app, database
// or store. Runs the real script on MADE-UP config files in a temporary folder.

const SCRIPT = join(process.cwd(), "scripts/check-deploy-config.mjs");
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const app = (id: string) => `# made-up\nclient_id = "${id}"\nname = "Test"\n[access_scopes]\nscopes = "read_products"\n`;
const wrangler = (o: { prodDb?: string; devDb?: string; prodShop?: string; devShop?: string }) => `name = "test"
[vars]
ALLOWED_SHOP_DOMAIN = "${o.prodShop ?? ""}"
[[d1_databases]]
binding = "DB"
database_id = "${o.prodDb ?? "00000000-0000-0000-0000-000000000000"}"
[previews.vars]
ALLOWED_SHOP_DOMAIN = "${o.devShop ?? ""}" # the dev store
[[previews.d1_databases]]
binding = "DB"
database_id = "${o.devDb ?? "11111111-1111-1111-1111-111111111111"}"
`;
function folder(files: { dev?: string; prod?: string; wrangler?: string }) {
  const d = mkdtempSync(join(tmpdir(), "deploy-check-"));
  dirs.push(d);
  writeFileSync(join(d, "shopify.app.development.toml"), files.dev ?? app("dev0000000000000000000000000000a"));
  writeFileSync(join(d, "shopify.app.toml"), files.prod ?? app("prod000000000000000000000000000b"));
  writeFileSync(join(d, "wrangler.toml"), files.wrangler ?? wrangler({}));
  return d;
}
function run(target: string, root: string): { ok: boolean; out: string } {
  try {
    return { ok: true, out: execFileSync("node", [SCRIPT, target, "--root", root], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }) };
  } catch (err) {
    const e = err as { stderr?: string; status?: number };
    return { ok: false, out: e.stderr ?? "" };
  }
}

describe("deploy check: Shopify app files", () => {
  test("both files with ONE app ID: dev AND live releases are refused", () => {
    const d = folder({ dev: app("same0000000000000000000000000000"), prod: app("same0000000000000000000000000000") });
    for (const t of ["shopify-dev", "shopify-prod"]) {
      const r = run(t, d);
      expect(r.ok).toBe(false);
      expect(r.out).toContain("share ONE app ID");
      expect(r.out).toContain("nothing was released or deployed");
    }
  });

  test("a placeholder or empty dev app ID is refused; separate real IDs pass", () => {
    expect(run("shopify-dev", folder({ dev: app("REPLACE_WITH_DEV_APP_CLIENT_ID") })).out).toContain("has no real app ID yet");
    expect(run("shopify-dev", folder({ dev: app("") })).ok).toBe(false);
    const good = folder({});
    expect(run("shopify-dev", good)).toEqual({ ok: true, out: "Deploy settings for shopify-dev look right.\n" });
    expect(run("shopify-prod", good).ok).toBe(true);
  });
});

describe("deploy check: Cloudflare", () => {
  test("placeholder database IDs and an empty store address are refused, with each problem named", () => {
    const r = run("worker-dev", folder({}));
    expect(r.ok).toBe(false);
    expect(r.out).toContain("the database ID for the development Preview is still a placeholder");
    expect(r.out).toContain("ALLOWED_SHOP_DOMAIN under [previews.vars] is empty");
    const live = run("worker-prod", folder({ wrangler: wrangler({ prodShop: "gpscity.example.com" }) }));
    expect(live.out).toContain("the database ID for the live Worker is still a placeholder");
    expect(live.out).toContain('"gpscity.example.com", not a ….myshopify.com address');
  });

  test("real values pass; dev and live are checked separately", () => {
    const d = folder({ wrangler: wrangler({ devDb: "3f2a9c1e-5b7d-4e8f-9a0b-1c2d3e4f5a6b", devShop: "made-up-dev.myshopify.com" }) });
    expect(run("worker-dev", d).ok).toBe(true);
    expect(run("worker-prod", d).ok).toBe(false); // live still has placeholders
  });

  test("an unknown target is refused", () => {
    expect(run("everything", folder({})).out).toContain('Unknown target "everything"');
  });
});

describe("this repository today", () => {
  test("the dev app file never carries the live app's ID", () => {
    // Stays true after the real dev app ID is filled in.
    expect(run("shopify-dev", process.cwd()).out).not.toContain("share ONE app ID");
    expect(run("shopify-prod", process.cwd()).out).not.toContain("share ONE app ID");
  });
});

describe("deploy check: runs whatever the folder is called (security fix)", () => {
  test("a project folder with a space in its name still stops a bad release", () => {
    const d = folder({ dev: app("same0000000000000000000000000000"), prod: app("same0000000000000000000000000000") });
    const spaced = join(d, "My Projects", "scripts");
    mkdirSync(spaced, { recursive: true });
    copyFileSync(SCRIPT, join(spaced, "check-deploy-config.mjs"));
    let status = 0;
    let out = "";
    try {
      execFileSync("node", [join(spaced, "check-deploy-config.mjs"), "shopify-dev", "--root", d], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    } catch (err) {
      status = (err as { status: number }).status;
      out = (err as { stderr: string }).stderr;
    }
    expect(status).toBe(1);
    expect(out).toContain("share ONE app ID");
  });
});
