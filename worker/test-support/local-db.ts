// Test helper: a REAL local copy of Cloudflare's D1 database engine (via
// wrangler's getPlatformProxy, running workerd on this computer, no internet),
// in a fresh temporary folder, with all migrations in /migrations applied.
// Used by automated tests only; never shipped in the Worker.

import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getPlatformProxy } from "wrangler";

export interface LocalDb {
  db: D1Database;
  close(): Promise<void>;
}

export async function openLocalDb(): Promise<LocalDb> {
  const dir = mkdtempSync(join(tmpdir(), "gpscity-d1-"));
  const proxy = await getPlatformProxy<{ DB: D1Database }>({ persist: { path: dir } });
  const db = proxy.env.DB;

  const migrationsDir = join(process.cwd(), "migrations");
  const files = readdirSync(migrationsDir)
    .filter((f) => /^\d{4}_.*\.sql$/.test(f))
    .sort();
  for (const f of files) {
    const statements = readFileSync(join(migrationsDir, f), "utf8")
      .split("--> statement-breakpoint")
      .map((s) => s.trim())
      .filter(Boolean);
    for (const s of statements) await db.prepare(s).run();
  }

  return {
    db,
    async close() {
      await proxy.dispose();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
