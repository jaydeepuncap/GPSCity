// Developer command: import a RAM feed file you have on this computer.
//
//   npm run import:file -- <path-to-file> [--feed shopify|sellable|discontinued] [--local | --production]
//
//   (default)     Upload the file to the DEVELOPMENT storage (R2 bucket
//                 gpscity-ram-feeds-dev, needs Uncap's Cloudflare login) and
//                 print its file name. Then start the import from the app
//                 (Overview screen → "Run import now").
//   --local       Import straight into your LOCAL database (the one
//                 `npm run dev` uses). Run `npm run db:migrate:local` first.
//   --production  Upload to the PRODUCTION storage instead. Only with Nil's OK.
//
// RAM's file is client data: keep it in Uncap-approved storage, never in this repo.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename } from "node:path";
import { getPlatformProxy } from "wrangler";
import { runImport } from "../worker/import/run";

const FEEDS = ["shopify", "sellable", "discontinued"] as const;
type Feed = (typeof FEEDS)[number];

function fail(message: string): never {
  console.error(`\n✖ ${message}\n`);
  process.exit(1);
}

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith("--") && args[args.indexOf(a) - 1] !== "--feed");
const feedArg = args.includes("--feed") ? args[args.indexOf("--feed") + 1] : "shopify";
const local = args.includes("--local");
const production = args.includes("--production");

if (!file) fail("Give the path to a RAM feed file, e.g. npm run import:file -- ~/Downloads/RAM-Shopify-Feed.json");
if (!existsSync(file) || !statSync(file).isFile()) fail(`File not found: ${file}`);
if (!/\.json$/i.test(file)) fail(`Only RAM's .json feed files can be imported (got "${basename(file)}"). If RAM sent a .zip, unzip it first.`);
if (!(FEEDS as readonly string[]).includes(feedArg)) fail(`--feed must be one of: ${FEEDS.join(", ")}`);
if (local && production) fail("Choose --local or --production, not both.");
const feed = feedArg as Feed;

const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..+$/, "").replace("T", "-");
const safeName = basename(file).replace(/[^A-Za-z0-9._-]/g, "_");
const key = `feeds/${feed}/manual/${stamp}-${safeName}`;
const sizeMb = (statSync(file).size / 1e6).toFixed(1);

if (local) {
  console.log(`Importing ${safeName} (${sizeMb} MB) into your LOCAL database…`);
  const proxy = await getPlatformProxy<{ DB: D1Database; RAM_FEEDS: R2Bucket }>();
  try {
    const table = await proxy.env.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'feed_imports'").first();
    if (!table) fail("Your local database has no import tables yet. Run: npm run db:migrate:local");
    await proxy.env.RAM_FEEDS.put(key, readFileSync(file));
    const object = await proxy.env.RAM_FEEDS.get(key);
    if (!object) fail("Could not read the file back from local storage.");
    const started = Date.now();
    const r = await runImport(proxy.env.DB, object.body, {
      feedType: feed,
      source: "file",
      fileKey: key,
      fileName: safeName,
      fileBytes: object.size,
      startedBy: "cli:local",
    });
    console.log(`\nResult: ${r.status.toUpperCase()} in ${((Date.now() - started) / 1000).toFixed(1)} s (import ${r.importId})`);
    if (r.summary) console.log("Counts:", r.summary.counts);
    for (const b of r.validation?.blocking ?? []) console.log(`  ✖ ${b}`);
    for (const w of r.validation?.warnings ?? []) console.log(`  ⚠ ${w}`);
    if (r.error) console.log(`  ✖ ${r.error}`);
    process.exitCode = r.status === "live" ? 0 : 1;
  } finally {
    await proxy.dispose();
  }
} else {
  const bucket = production ? "gpscity-ram-feeds" : "gpscity-ram-feeds-dev";
  console.log(`Uploading ${safeName} (${sizeMb} MB) to ${production ? "PRODUCTION" : "development"} storage (${bucket})…`);
  const r = spawnSync(
    "npx",
    ["wrangler", "r2", "object", "put", `${bucket}/${key}`, "--file", file, "--remote", "--content-type", "application/json"],
    { stdio: "inherit" },
  );
  if (r.status !== 0) fail("Upload failed (see the message above). Are you logged in to Cloudflare (npx wrangler login)?");
  console.log(`\n✔ Uploaded. File name for the import:\n\n    ${key}\n\nStart it from the app: Overview → "Run import now".`);
}
