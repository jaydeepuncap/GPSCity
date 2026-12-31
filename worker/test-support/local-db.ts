// Test helper: a REAL local copy of Cloudflare's D1 database engine (via
// wrangler's getPlatformProxy, running workerd on this computer, no internet),
// in a fresh temporary folder, with all migrations in /migrations applied.
// Also exposes the local R2 bucket (RAM_FEEDS) in the same folder.
// Used by automated tests only; never shipped in the Worker.

import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getPlatformProxy } from "wrangler";

export interface LocalDb {
  db: D1Database;
  /** Local R2 bucket bound as RAM_FEEDS (see wrangler.toml) */
  feeds: R2Bucket;
  close(): Promise<void>;
}

const migrationsDir = () => join(process.cwd(), "migrations");

/** Migration files in order, e.g. "0004_products_and_history.sql". */
export function migrationFiles(): string[] {
  return readdirSync(migrationsDir())
    .filter((f) => /^\d{4}_.*\.sql$/.test(f))
    .sort();
}

/** Run one migration file, statement by statement. */
export async function applyMigration(db: D1Database, file: string): Promise<void> {
  const statements = readFileSync(join(migrationsDir(), file), "utf8")
    .split("--> statement-breakpoint")
    .map((s) => s.trim())
    .filter(Boolean);
  for (const s of statements) await db.prepare(s).run();
}

/**
 * @param opts.stopBefore apply migrations only up to (not including) the file
 *   starting with this prefix, e.g. "0004" (to test a migration on old data).
 */
export async function openLocalDb(opts: { stopBefore?: string } = {}): Promise<LocalDb> {
  const dir = mkdtempSync(join(tmpdir(), "gpscity-d1-"));
  const proxy = await getPlatformProxy<{ DB: D1Database; RAM_FEEDS: R2Bucket }>({ persist: { path: dir } });
  const db = proxy.env.DB;

  for (const f of migrationFiles()) {
    if (opts.stopBefore && f >= opts.stopBefore) break;
    await applyMigration(db, f);
  }

  return {
    db,
    feeds: proxy.env.RAM_FEEDS,
    async close() {
      await proxy.dispose();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** An installed store (its products, settings… carry its ID). */
export async function addStore(db: D1Database, id = "1", domain = "made-up-store.myshopify.com"): Promise<void> {
  await db.prepare("INSERT INTO shops (id, domain, access_token) VALUES (?, ?, 'v1:made-up')").bind(id, domain).run();
}
