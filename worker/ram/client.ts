// RAM Mounts feed API client (R1 nightly import). Based on RAM's API notes
// (API-PUBLIC.md, base URL https://ram-feed.rammount.com/api/v1):
//  - GET /feeds/{type}/info  → latest file name, generated_at, size_bytes (no download)
//  - GET /feeds/{type}.json  → the full current file; supports If-None-Match (304)
//  - auth: X-API-Key header; 10 requests per minute per key; 429 with Retry-After
//
// The key comes from the RAM_API_KEY Cloudflare secret. It is only ever sent in
// the X-API-Key header: never logged, stored or put in an error message.

export const RAM_BASE_URL = "https://ram-feed.rammount.com/api/v1";
export type RamFeedType = "shopify" | "sellable" | "discontinued";

const MAX_PER_MINUTE = 10;
const MAX_429_RETRIES = 3;
const MAX_RETRY_WAIT_MS = 120_000;

export class RamApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "RamApiError";
  }
}

export interface RamFileInfo {
  filename: string;
  generatedAt: string;
  sizeBytes: number;
}

export type RamDownload =
  | { notModified: true }
  | { notModified: false; body: ReadableStream<Uint8Array>; etag: string | null; contentLength: number | null; lastModified: string | null };

/**
 * RAM's 10-a-minute limit, shared by everything that calls RAM (P4): take()
 * books one call and returns 0, or returns how many ms to wait when the last
 * minute is full.
 */
export interface RamLimiter {
  take(): Promise<number>;
}

export interface RamClientOptions {
  apiKey: string;
  fetchFn?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  baseUrl?: string;
  /** Shared count (D1); without it, a count for this client only */
  limiter?: RamLimiter;
  /** How often to wait and retry after RAM's 429 "too many requests" (default 3) */
  max429Retries?: number;
  /** Give up on one request after this long (default: no limit) */
  timeoutMs?: number;
}

/**
 * The shared count in D1 (table ram_api_calls). One statement books the call
 * only while fewer than 10 were made in the last minute, so two callers can't
 * both take the last place.
 */
export function d1RamLimiter(db: D1Database, now: () => number = Date.now): RamLimiter {
  return {
    async take() {
      const t = now();
      await db.prepare("DELETE FROM ram_api_calls WHERE at <= ?").bind(t - 60_000).run();
      const r = await db
        .prepare("INSERT INTO ram_api_calls (at) SELECT ?1 WHERE (SELECT count(*) FROM ram_api_calls WHERE at > ?1 - 60000) < ?2")
        .bind(t, MAX_PER_MINUTE)
        .run();
      if (r.meta.changes > 0) return 0;
      const oldest = await db.prepare("SELECT min(at) AS at FROM ram_api_calls WHERE at > ?").bind(t - 60_000).first<{ at: number | null }>();
      return Math.max(1_000, 60_000 - (t - (oldest?.at ?? t)) + 50);
    },
  };
}

const FEED_LABEL: Record<RamFeedType, string> = { shopify: "Shopify", sellable: "sellable", discontinued: "discontinued" };

function errorFor(status: number, feed: RamFeedType): RamApiError {
  if (status === 401) return new RamApiError("RAM rejected the API key (missing or not valid). Check the RAM_API_KEY secret.", status);
  if (status === 403) return new RamApiError(`RAM's API key isn't allowed to read the ${FEED_LABEL[feed]} feed.`, status);
  if (status === 404) return new RamApiError(`RAM has no ${FEED_LABEL[feed]} file available right now.`, status);
  if (status === 429) return new RamApiError("RAM is limiting requests right now. The import will try again next night.", status);
  if (status >= 500) return new RamApiError(`RAM's server had an error (HTTP ${status}).`, status);
  return new RamApiError(`RAM answered with an unexpected status (HTTP ${status}).`, status);
}

/** Retry-After is seconds or an HTTP date. */
export function retryAfterMs(header: string | null, now: number): number {
  if (!header) return 60_000;
  const secs = Number(header);
  if (Number.isFinite(secs) && secs >= 0) return Math.min(secs * 1000, MAX_RETRY_WAIT_MS);
  const at = Date.parse(header);
  return Number.isFinite(at) ? Math.min(Math.max(0, at - now), MAX_RETRY_WAIT_MS) : 60_000;
}

export function createRamClient(opts: RamClientOptions) {
  const fetchFn = opts.fetchFn ?? fetch;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = opts.now ?? Date.now;
  const base = (opts.baseUrl ?? RAM_BASE_URL).replace(/\/$/, "");
  const sent: number[] = [];

  /** Keep to RAM's limit of 10 requests a minute. */
  async function throttle(): Promise<void> {
    if (opts.limiter) {
      for (let wait = await opts.limiter.take(); wait > 0; wait = await opts.limiter.take()) await sleep(wait);
      return;
    }
    const t = now();
    while (sent.length && t - sent[0] >= 60_000) sent.shift();
    if (sent.length >= MAX_PER_MINUTE) {
      await sleep(60_000 - (t - sent[0]) + 50);
      return throttle();
    }
    sent.push(now());
  }

  async function request(path: string, headers: Record<string, string> = {}): Promise<Response> {
    const retries = opts.max429Retries ?? MAX_429_RETRIES;
    for (let attempt = 0; ; attempt++) {
      await throttle();
      const res = await fetchFn(`${base}${path}`, {
        headers: { "X-API-Key": opts.apiKey, Accept: "application/json", ...headers },
        ...(opts.timeoutMs ? { signal: AbortSignal.timeout(opts.timeoutMs) } : {}),
      });
      if (res.status === 429 && attempt < retries) {
        await res.body?.cancel().catch(() => {});
        await sleep(retryAfterMs(res.headers.get("Retry-After"), now()));
        continue;
      }
      return res;
    }
  }

  return {
    /** Latest file's name, date and size, without downloading it. */
    async info(feed: RamFeedType): Promise<RamFileInfo> {
      const res = await request(`/feeds/${feed}/info`);
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        throw errorFor(res.status, feed);
      }
      const j = (await res.json().catch(() => null)) as { json?: { filename?: unknown; generated_at?: unknown; size_bytes?: unknown } } | null;
      const f = j?.json;
      if (!f || typeof f.filename !== "string" || typeof f.generated_at !== "string" || typeof f.size_bytes !== "number") {
        throw new RamApiError("RAM's file information wasn't in the expected shape.", 200);
      }
      return { filename: f.filename, generatedAt: f.generated_at, sizeBytes: f.size_bytes };
    },

    /** Download the current JSON file as a stream (or "not modified" for a matching ETag). */
    async download(feed: RamFeedType, etag?: string | null): Promise<RamDownload> {
      const res = await request(`/feeds/${feed}.json`, etag ? { "If-None-Match": etag } : {});
      if (res.status === 304) {
        await res.body?.cancel().catch(() => {});
        return { notModified: true };
      }
      if (!res.ok || !res.body) {
        await res.body?.cancel().catch(() => {});
        throw errorFor(res.status, feed);
      }
      const len = Number(res.headers.get("Content-Length"));
      return {
        notModified: false,
        body: res.body,
        etag: res.headers.get("ETag"),
        contentLength: Number.isFinite(len) && len > 0 ? len : null,
        lastModified: res.headers.get("Last-Modified"),
      };
    },
  };
}

export type RamClient = ReturnType<typeof createRamClient>;
