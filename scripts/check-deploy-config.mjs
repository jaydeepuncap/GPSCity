#!/usr/bin/env node
// P13: stop a release or deploy that would hit the wrong app, database or store.
//
//   node scripts/check-deploy-config.mjs <target> [--root <folder>]
//
// Targets (each npm deploy command runs its own first, see package.json):
//   shopify-dev   before releasing / running shopify.app.development.toml
//   shopify-prod  before releasing shopify.app.toml
//   worker-dev    before deploying the Cloudflare Preview ("development")
//   worker-prod   before deploying the live Worker
//
// Refuses (exit 1) with a plain message when:
//   - both Shopify app files share ONE app ID (a dev release would overwrite the
//     LIVE app's settings, including where its app proxy points), or an app ID
//     is empty or still a placeholder;
//   - the target's database ID is still a placeholder (000… / 111…);
//   - the target's store address (ALLOWED_SHOP_DOMAIN) is empty or not a
//     ….myshopify.com address.
// It only reads the files; it changes nothing.

import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

/** key = "value" pairs per [section] (a [[table]] header counts as a section). Enough for these files. */
export function readToml(text) {
  const out = { "": {} };
  let section = "";
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\s+#.*$/, "").trim();
    if (!line || line.startsWith("#")) continue;
    const head = line.match(/^\[\[?\s*([^\]]+?)\s*\]\]?$/);
    if (head) {
      section = head[1];
      out[section] ??= {};
      continue;
    }
    const kv = line.match(/^([A-Za-z0-9_]+)\s*=\s*"([^"]*)"/);
    if (kv) out[section][kv[1]] = kv[2];
  }
  return out;
}

const PLACEHOLDER_ID = /^(REPLACE|TODO|CHANGE|YOUR)|^$/i;
/** A database ID made of one repeated digit, e.g. 00000000-0000-0000-0000-000000000000. */
const placeholderDb = (id) => !id || /^([0-9a-f])\1{7}-\1{4}-\1{4}-\1{4}-\1{12}$/i.test(id);
const SHOP = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/;

export function checkDeployConfig(target, root = process.cwd()) {
  const read = (f) => readToml(readFileSync(join(root, f), "utf8"));
  const problems = [];

  if (target === "shopify-dev" || target === "shopify-prod") {
    const dev = (read("shopify.app.development.toml")[""].client_id ?? "").trim();
    const prod = (read("shopify.app.toml")[""].client_id ?? "").trim();
    const mine = target === "shopify-dev" ? dev : prod;
    const file = target === "shopify-dev" ? "shopify.app.development.toml" : "shopify.app.toml";
    if (PLACEHOLDER_ID.test(mine)) problems.push(`${file} has no real app ID yet (client_id = "${mine}"). Copy it from the Shopify Dev Dashboard.`);
    if (dev && prod && dev === prod) {
      problems.push(
        "shopify.app.development.toml and shopify.app.toml share ONE app ID. Releasing either would overwrite the other's settings (for the dev file: the LIVE app). Create a separate development app in the Dev Dashboard and put its ID in shopify.app.development.toml.",
      );
    }
  } else if (target === "worker-dev" || target === "worker-prod") {
    const w = read("wrangler.toml");
    const dbSection = target === "worker-dev" ? "previews.d1_databases" : "d1_databases";
    const varsSection = target === "worker-dev" ? "previews.vars" : "vars";
    const where = target === "worker-dev" ? "the development Preview" : "the live Worker";
    const dbId = w[dbSection]?.database_id ?? "";
    if (placeholderDb(dbId)) problems.push(`wrangler.toml: the database ID for ${where} is still a placeholder (${dbId || "empty"}). Put the real D1 database ID under [[${dbSection}]].`);
    const shop = (w[varsSection]?.ALLOWED_SHOP_DOMAIN ?? "").trim();
    if (!SHOP.test(shop)) {
      problems.push(
        `wrangler.toml: ALLOWED_SHOP_DOMAIN under [${varsSection}] is ${shop ? `"${shop}", not a ….myshopify.com address` : "empty"}. Set it to ${target === "worker-dev" ? "the development store" : "GPS City's store"}, e.g. "store-name.myshopify.com".`,
      );
    }
  } else {
    problems.push(`Unknown target "${target}". Use shopify-dev, shopify-prod, worker-dev or worker-prod.`);
  }
  return problems;
}

// Run from the command line.
// (Compared as file addresses, so a folder name with spaces or other special
// characters still runs the check; it used to be skipped silently.)
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const target = args[0];
  const rootAt = args.indexOf("--root");
  const root = rootAt >= 0 ? args[rootAt + 1] : process.cwd();
  const problems = checkDeployConfig(target, root);
  if (problems.length) {
    console.error(`Stopped before ${target}: nothing was released or deployed.\n`);
    for (const p of problems) console.error(`- ${p}`);
    console.error("\nSee docs/handover-developer.md, Part 1.");
    process.exit(1);
  }
  console.log(`Deploy settings for ${target} look right.`);
}
