// The nightly job (R1 nightly import, R2 nightly product re-check).
//
// Cloudflare crons run in UTC only (https://developers.cloudflare.com/workers/configuration/cron-triggers/),
// so wrangler.toml schedules 09:30 and 10:30 UTC and the job only proceeds when
// it is 2 AM in Los Angeles: 2:30 AM Pacific all year, through daylight saving.
// RAM's notes say to fetch at 2:30 AM Pacific or later.
//
// Steps:
//  1. RAM import: ask RAM's info endpoint first and skip if the file is the one
//     already live; otherwise download (with If-None-Match), stream it into R2,
//     and run the same import as "Run import now" (checks, go-live or reject,
//     tidy-up, relink). No API key = skipped, and said so.
//  2. Product re-check: finish a running Shopify product read, or start a new
//     one (this also keeps Shopify's bulk-operations access in use).
// The result is saved for the Overview screen and the audit log.

import { and, eq } from "drizzle-orm";
import type { Env } from "./env";
import { getDb } from "./lib/db";
import { allowedShopDomain } from "./lib/shopify";
import { logFailure } from "./lib/log";
import { shops, type ShopRow } from "./lib/schema";
import { TokenExpiredError } from "./lib/tokens";
import { runImport } from "./import/run";
import { getLiveImportId } from "./import/write";
import { checkProductExport, DEFAULT_RAM_VENDORS, makeAdminGql, startProductExport, type AdminGql } from "./matching/bulk";
import { RAM_VENDORS_KEY } from "./matching/relink";
import { createRamClient, d1RamLimiter, RamApiError } from "./ram/client";

export const NIGHTLY_LAST_KEY = "nightly_last";
export const RAM_ETAG_KEY = (feed: string) => `ram_etag:${feed}`;

/** True when it is 2 AM in Los Angeles (the cron fires at :30). */
export function isNightlyHour(d: Date): boolean {
  const hour = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", hourCycle: "h23" }).format(d);
  return Number(hour) === 2;
}

/**
 * Save the downloaded file into R2 as it streams. R2 needs the length up front
 * (https://developers.cloudflare.com/r2/api/workers/workers-api-reference/):
 * on Cloudflare a FixedLengthStream carries it. Tests replace this step,
 * because FixedLengthStream exists only in the Workers runtime.
 */
export async function storeFeedFile(bucket: R2Bucket, key: string, body: ReadableStream<Uint8Array>, length: number): Promise<void> {
  if (typeof FixedLengthStream === "undefined") {
    await bucket.put(key, body, { httpMetadata: { contentType: "application/json" } });
    return;
  }
  const fixed = new FixedLengthStream(length);
  const piping = body.pipeTo(fixed.writable);
  await bucket.put(key, fixed.readable, { httpMetadata: { contentType: "application/json" } });
  await piping;
}

export interface NightlyDeps {
  storeFile?: typeof storeFeedFile;
  fetchFn?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  gqlFor?: (shop: ShopRow) => AdminGql;
  now?: () => number;
}

/** Plain ending for a nightly RAM failure; the technical detail is in the server log only. */
const RAM_TRY_AGAIN = "Yesterday's data is still live, and it will try again tomorrow night. If this keeps happening, tell your developer.";

export interface NightlyResult {
  at: number;
  ram: { status: "no_key" | "unchanged" | "live" | "rejected" | "failed" | "error"; message: string; importId?: string };
  products: { status: "no_shop" | "started" | "checked" | "error"; message: string };
}

async function setting<T>(db: D1Database, key: string): Promise<T | null> {
  const row = await db.prepare("SELECT value_json FROM settings WHERE key = ?").bind(key).first<{ value_json: string }>();
  try {
    return row ? (JSON.parse(row.value_json) as T) : null;
  } catch {
    return null;
  }
}
async function save(db: D1Database, key: string, value: unknown) {
  await db
    .prepare(
      `INSERT INTO settings (key, value_json, updated_by, updated_at) VALUES (?, ?, 'schedule', ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
    )
    .bind(key, JSON.stringify(value), Date.now())
    .run();
}

async function nightlyRam(env: Env, deps: NightlyDeps): Promise<NightlyResult["ram"]> {
  if (!env.RAM_API_KEY) {
    return { status: "no_key", message: "RAM's API key isn't set yet, so the nightly import was skipped. Use “Run import now” with an uploaded file." };
  }
  try {
    const ram = createRamClient({ apiKey: env.RAM_API_KEY, fetchFn: deps.fetchFn, sleep: deps.sleep, now: deps.now, limiter: d1RamLimiter(env.DB, deps.now) });
    const info = await ram.info("shopify");

    const liveId = await getLiveImportId(env.DB, "shopify");
    const live = liveId ? await env.DB.prepare("SELECT file_name FROM feed_imports WHERE id = ?").bind(liveId).first<{ file_name: string | null }>() : null;
    if (live?.file_name === info.filename) return { status: "unchanged", message: `RAM's file (${info.filename}) hasn't changed since the last import.` };

    const etag = await setting<string>(env.DB, RAM_ETAG_KEY("shopify"));
    const dl = await ram.download("shopify", etag);
    if (dl.notModified) return { status: "unchanged", message: "RAM says its file hasn't changed since the last import." };

    // Stream straight into R2, with RAM's Content-Length (or the info endpoint's size).
    const stamp = new Date((deps.now ?? Date.now)()).toISOString().replace(/[-:]/g, "").replace(/\..+$/, "").replace("T", "-");
    const key = `feeds/shopify/api/${stamp}-${info.filename.replace(/[^A-Za-z0-9._-]/g, "_")}`;
    await (deps.storeFile ?? storeFeedFile)(env.RAM_FEEDS, key, dl.body, dl.contentLength ?? info.sizeBytes);
    const object = await env.RAM_FEEDS.get(key);
    if (!object) return { status: "error", message: "The downloaded RAM file couldn't be read back from storage." };

    const r = await runImport(env.DB, object.body, {
      feedType: "shopify",
      source: "api",
      fileKey: key,
      fileName: info.filename,
      fileBytes: object.size,
      fileGeneratedAt: info.generatedAt,
      startedBy: "schedule",
    });
    if (r.status === "live" && dl.etag) await save(env.DB, RAM_ETAG_KEY("shopify"), dl.etag);
    // A "failed" import's technical error is already in the server log (runImport); staff get a plain sentence.
    const why = r.validation?.blocking[0] ?? "";
    return {
      status: r.status,
      importId: r.importId,
      message:
        r.status === "live"
          ? `RAM's new file (${info.filename}) is live: ${r.summary?.added ?? 0} added, ${r.summary?.changed ?? 0} changed, ${r.summary?.removed ?? 0} removed.`
          : r.status === "failed"
            ? `RAM's new file (${info.filename}) didn't finish importing. ${RAM_TRY_AGAIN}`
            : `RAM's new file (${info.filename}) was ${r.status}${why ? `: ${why}` : "."} Yesterday's data is still live.`,
    };
  } catch (err) {
    if (err instanceof RamApiError) return { status: "error", message: `${err.message} Yesterday's data is still live.` };
    logFailure("nightly import", err);
    return { status: "error", message: `The nightly RAM update didn't finish. ${RAM_TRY_AGAIN}` };
  }
}

async function nightlyProducts(env: Env, deps: NightlyDeps): Promise<NightlyResult["products"]> {
  // Only the store this app is for (ALLOWED_SHOP_DOMAIN), never another installed store.
  const domain = allowedShopDomain(env);
  const shop = domain ? ((await getDb(env).query.shops.findFirst({ where: and(eq(shops.isActive, true), eq(shops.domain, domain)) })) as ShopRow | undefined) : undefined;
  if (!shop) return { status: "no_shop", message: "The app isn't installed on a store yet, so products weren't re-checked." };
  try {
    const gql = deps.gqlFor ? deps.gqlFor(shop) : makeAdminGql(env, shop);
    const running = await env.DB.prepare("SELECT id FROM product_syncs WHERE kind = 'bulk' AND status = 'running' ORDER BY started_at DESC LIMIT 1").first<{ id: string }>();
    if (running) {
      const r = await checkProductExport(env.DB, gql, running.id, deps.fetchFn);
      if (r.status === "running") return { status: "checked", message: "A product read from Shopify is still running." };
      return { status: "checked", message: r.status === "completed" ? `The last product read finished: ${r.variantsSaved ?? 0} products saved.` : `The last product read failed: ${r.message ?? ""}` };
    }
    const vendors = await setting<unknown>(env.DB, RAM_VENDORS_KEY);
    const s = await startProductExport(env.DB, gql, {
      startedBy: "schedule",
      vendors: Array.isArray(vendors) && vendors.every((v) => typeof v === "string") ? (vendors as string[]) : DEFAULT_RAM_VENDORS,
    });
    return { status: "started", message: `A product re-check from Shopify was started${s.pricesIncluded ? "" : " (without market prices)"}.` };
  } catch (err) {
    if (err instanceof TokenExpiredError) {
      return { status: "error", message: "Shopify access has expired. A staff member needs to open the app in the Shopify admin to renew it." };
    }
    logFailure("nightly products", err);
    return { status: "error", message: "Products couldn't be re-checked tonight. They will be re-checked on the next run." };
  }
}

export async function runNightly(env: Env, deps: NightlyDeps = {}): Promise<NightlyResult> {
  const at = (deps.now ?? Date.now)();
  const ram = await nightlyRam(env, deps);
  const products = await nightlyProducts(env, deps);
  const result: NightlyResult = { at, ram, products };
  await save(env.DB, NIGHTLY_LAST_KEY, result);
  await env.DB.prepare("INSERT INTO audit_log (id, actor, action, target, details_json, at) VALUES (?, 'schedule', 'nightly.run', ?, ?, ?)")
    .bind(crypto.randomUUID(), ram.importId ?? null, JSON.stringify(result), Date.now())
    .run();
  return result;
}
