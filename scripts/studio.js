// Drizzle Studio on the LOCAL D1 database (the SQLite file wrangler keeps under
// .wrangler/state for `wrangler dev` and `--local` migrations).
//
//   npm run db:studio
//
// Miniflare names that file after a hash of the database id in wrangler.toml.
// We compute the same name, so Studio always opens the database `wrangler dev`
// uses, even if files from an earlier id are still on disk.
import { spawnSync } from "node:child_process";
import { createHash, createHmac } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { unstable_readConfig } from "wrangler";

const BINDING = "DB";
const NAMESPACE = "miniflare-D1DatabaseObject";

/** Same algorithm as Miniflare's durableObjectNamespaceIdFromName(). */
function localFileName(databaseId) {
  const key = createHash("sha256").update(NAMESPACE).digest();
  const name = createHmac("sha256", key).update(databaseId).digest().subarray(0, 16);
  const check = createHmac("sha256", key).update(name).digest().subarray(0, 16);
  return `${Buffer.concat([name, check]).toString("hex")}.sqlite`;
}

const db = unstable_readConfig({ config: "wrangler.toml" }).d1_databases.find(
  (d) => d.binding === BINDING,
);
if (!db) {
  console.error(`No D1 database with binding "${BINDING}" in wrangler.toml.`);
  process.exit(1);
}

// Same order wrangler uses to pick the local database.
const id = db.preview_database_id ?? db.database_id ?? db.binding;
const dbFile = path.resolve(".wrangler/state/v3/d1", NAMESPACE, localFileName(id));

if (!existsSync(dbFile)) {
  console.error(`The local ${db.database_name} database does not exist yet (${dbFile}).`);
  console.error("Create it first: npm run db:migrate:local");
  process.exit(1);
}

console.log(`Opening Drizzle Studio on local ${db.database_name}: ${dbFile}`);
const { status } = spawnSync(
  process.execPath,
  ["node_modules/drizzle-kit/bin.cjs", "studio", "--config=drizzle.config.ts"],
  { stdio: "inherit", env: { ...process.env, LOCAL_DB_PATH: `file:${dbFile}` } },
);
process.exit(status ?? 1);
