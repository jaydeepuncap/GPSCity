import { eq } from "drizzle-orm";
import { HttpResponseError, HttpRetriableError, RequestedTokenType, type Session, type Shopify } from "@shopify/shopify-api";
import type { Env } from "../env";
import { getDb } from "./db";
import { shops, type ShopRow } from "./schema";
import { getShopify, offlineSession } from "./shopify";
import { encryptToken, decryptToken, REVOKED } from "./token-crypto";

/**
 * Expiring offline access tokens.
 * https://shopify.dev/docs/apps/build/authentication-authorization/access-tokens
 *
 * Apps created on or after 2026-12-01 must use expiring offline tokens: a
 * short-lived access token (~1 h) plus a refresh token (~90 days). This module
 * owns that lifecycle (pattern from Uncap Quotes, worker/lib/tokens.ts):
 *
 *  - acquire — Token Exchange with `expiring: true` (needs an App Bridge session token)
 *  - refresh — exchange the stored refresh token (no user needed)
 *
 * Tokens are ALWAYS encrypted before they touch the database (token-crypto.ts).
 * `getValidOfflineSession` is the single entry point the rest of the app uses.
 *
 * 10.3 (review S2), following Shopify's rules for refresh-token rotation
 * (https://shopify.dev/docs/apps/build/authentication-authorization/access-tokens
 * and .../implement-token-exchange, "Refresh an expiring offline token"):
 *  - ONE renewal at a time per store ("Refresh one store at a time"), and never
 *    a renewal while a staff member's sign-in gets a new token by Token Exchange
 *    ("Don't do the two at the same time"): a short marker in `settings`
 *    (`token_lock:<shop domain>`), taken with one atomic statement.
 *  - Re-read the stored token before renewing: another request may have just
 *    renewed it; then use that one.
 *  - A transient failure (network, timeout, 429, 5xx) is retried with the SAME
 *    refresh token (Shopify: safe, returns the same rotated pair).
 *  - 401 from the refresh = final ("This request requires an active
 *    refresh_token"): the stored pair is cleared so the app says "needs
 *    renewing", and the next time a staff member opens the app it reconnects.
 */

type TokenEnv = Env;

// Refresh a little before the token actually expires (same margin as Quotes).
export const EXPIRY_BUFFER_MS = 2 * 60 * 1000;

/** The renewal marker's life: a renewal that hangs longer lets the next request take over. */
const LOCK_MS = 30_000;
/** How long a request waits for another one's renewal before giving up (transient error). */
const LOCK_WAIT_MS = 15_000;
const LOCK_POLL_MS = 400;
/** Waits before the 2nd and 3rd try of a renewal after a transient failure. */
const REFRESH_RETRY_DELAYS_MS = [1_000, 3_000];

/** Test hooks: a fake clock and sleep. Production uses the real ones. */
export interface TokenDeps {
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}
const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
export const tokenLockKey = (shopDomain: string) => `token_lock:${shopDomain}`;

/** Thrown when no usable token can be obtained without the merchant reopening the app. */
export class TokenExpiredError extends Error {
  constructor(public shopDomain: string) {
    super(`Offline token expired for ${shopDomain}; merchant must reopen the app`);
    this.name = "TokenExpiredError";
  }
}

/** Map a Shopify Session to the shop-row token columns, with tokens encrypted. */
export async function tokenFields(env: TokenEnv, session: Session) {
  if (!session.accessToken) throw new Error("Shopify returned no access token");
  return {
    accessToken: await encryptToken(env, session.accessToken),
    // `scope` is NOT NULL on the row; leave it unchanged when absent
    // (Drizzle omits `undefined` keys from the update/insert).
    scope: session.scope ?? undefined,
    tokenExpiresAt: session.expires ?? null,
    refreshToken: await encryptToken(env, session.refreshToken ?? null),
    refreshTokenExpiresAt: session.refreshTokenExpires ?? null,
  };
}

/** Is the stored access token present and not within the expiry buffer? */
export function tokenIsFresh(shop: ShopRow, now = Date.now()): boolean {
  if (!shop.accessToken || shop.accessToken === REVOKED) return false;
  // Expiring tokens always carry an expiry; no expiry = not trusted as fresh.
  if (!shop.tokenExpiresAt) return false;
  return shop.tokenExpiresAt.getTime() > now + EXPIRY_BUFFER_MS;
}

function refreshTokenUsable(shop: ShopRow, now = Date.now()): boolean {
  if (!shop.refreshToken || shop.accessToken === REVOKED) return false;
  return !shop.refreshTokenExpiresAt || shop.refreshTokenExpiresAt.getTime() > now;
}

/** Token Exchange for an EXPIRING offline token (requires a verified session token). */
export async function acquireExpiringOfflineToken(
  shopify: Shopify,
  shopDomain: string,
  sessionToken: string,
): Promise<Session> {
  const { session } = await shopify.auth.tokenExchange({
    shop: shopDomain,
    sessionToken,
    requestedTokenType: RequestedTokenType.OfflineAccessToken,
    expiring: true,
  });
  return session;
}

/**
 * Run `fn` while holding the store's renewal marker (one renewal at a time per
 * store). Waits up to LOCK_WAIT_MS for another holder; `onWait` is asked after
 * every wait whether the work is still needed (e.g. the other request already
 * renewed the token) and can end the wait with a result. Returns
 * `{ timedOut: true }` when the marker stayed taken.
 */
export async function withTokenLock<T>(
  env: TokenEnv,
  shopDomain: string,
  fn: () => Promise<T>,
  onWait: () => Promise<{ done: T } | null>,
  deps: TokenDeps = {},
): Promise<{ result: T } | { timedOut: true }> {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? realSleep;
  const key = tokenLockKey(shopDomain);
  const mine = crypto.randomUUID();
  const start = now();
  for (;;) {
    const t = now();
    // Take the marker if it's free or stale, in one statement (no gap between check and take).
    const taken = await env.DB.prepare(
      `INSERT INTO settings (shop_id, key, value_json, updated_by, updated_at) VALUES ('', ?1, ?2, 'system', ?3)
       ON CONFLICT(shop_id, key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
       WHERE settings.updated_at < ?4`,
    )
      .bind(key, JSON.stringify(mine), t, t - LOCK_MS)
      .run();
    if (taken.meta.changes === 1) {
      try {
        return { result: await fn() };
      } finally {
        await env.DB.prepare("DELETE FROM settings WHERE shop_id = '' AND key = ? AND value_json = ?").bind(key, JSON.stringify(mine)).run();
      }
    }
    if (now() - start >= LOCK_WAIT_MS) return { timedOut: true };
    await sleep(LOCK_POLL_MS);
    const early = await onWait();
    if (early) return { result: early.done };
  }
}

/** Shopify's final "refresh token can't be used" answer (401). */
function isFinalRefreshError(err: unknown): boolean {
  return err instanceof HttpResponseError && !(err instanceof HttpRetriableError) && err.response.code === 401;
}
/** Network error, timeout, 429 or 5xx: safe to retry with the same refresh token. */
function isTransientRefreshError(err: unknown): boolean {
  return err instanceof HttpRetriableError || !(err instanceof HttpResponseError);
}

/** Persist a freshly obtained/refreshed token set (encrypted) onto the shop row. */
export async function persistTokens(env: TokenEnv, shopId: string, session: Session): Promise<void> {
  await getDb(env)
    .update(shops)
    .set({ ...(await tokenFields(env, session)), updatedAt: new Date() })
    .where(eq(shops.id, shopId));
}

/** Clear a pair Shopify has finished with: "needs renewing" until a staff member reopens the app. */
async function clearTokens(env: TokenEnv, shopId: string): Promise<void> {
  await getDb(env)
    .update(shops)
    .set({ tokenExpiresAt: new Date(0), refreshToken: null, refreshTokenExpiresAt: null, updatedAt: new Date() })
    .where(eq(shops.id, shopId));
}

async function readShop(env: TokenEnv, shopId: string): Promise<ShopRow | undefined> {
  return getDb(env).query.shops.findFirst({ where: eq(shops.id, shopId) });
}

/** A Session for a stored (encrypted) token, carrying its expiry so callers can reuse it. */
async function sessionFromRow(env: TokenEnv, row: ShopRow): Promise<Session> {
  const s = offlineSession(row.domain, await decryptToken(env, row.accessToken), row.scope);
  s.expires = row.tokenExpiresAt ?? undefined;
  return s;
}

export interface SessionOptions extends TokenDeps {
  /**
   * The access token Shopify just rejected (401) although it looked fresh:
   * don't hand it out again, renew instead.
   */
  rejected?: string;
}

/**
 * Return a usable offline Admin API Session for a shop, refreshing the token
 * if needed — without a user present. Throws TokenExpiredError when the
 * merchant has to reopen the app (no token, revoked, refresh token expired, or
 * Shopify said the refresh token is finished).
 */
export async function getValidOfflineSession(env: TokenEnv, shop: ShopRow, opts: SessionOptions = {}): Promise<Session> {
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? realSleep;
  if (!shop.isActive || shop.accessToken === REVOKED) throw new TokenExpiredError(shop.domain);

  /** The stored token if it can be used as it is, else null. */
  const usable = async (row: ShopRow | undefined): Promise<Session | null> => {
    if (!row || !tokenIsFresh(row, now())) return null;
    const s = await sessionFromRow(env, row);
    return opts.rejected && s.accessToken === opts.rejected ? null : s;
  };

  // Fast path: the caller's copy is fresh (the usual case, no database read).
  const fast = await usable(shop);
  if (fast) return fast;

  const renew = async (): Promise<Session> => {
    // Re-read inside the marker: another request may have renewed just before.
    const row = await readShop(env, shop.id);
    if (!row || !row.isActive || row.accessToken === REVOKED) throw new TokenExpiredError(shop.domain);
    const ready = await usable(row);
    if (ready) return ready;
    if (!refreshTokenUsable(row, now())) throw new TokenExpiredError(shop.domain);

    const refreshToken = (await decryptToken(env, row.refreshToken))!;
    for (let attempt = 0; ; attempt++) {
      try {
        const { session } = await getShopify(env).auth.refreshToken({ shop: row.domain, refreshToken });
        // Shopify rotates the refresh token: store the new pair before using it.
        await persistTokens(env, row.id, session);
        const s = offlineSession(row.domain, session.accessToken!, session.scope ?? row.scope);
        s.expires = session.expires;
        return s;
      } catch (err) {
        if (isFinalRefreshError(err)) {
          await clearTokens(env, row.id);
          throw new TokenExpiredError(row.domain);
        }
        if (!isTransientRefreshError(err) || attempt >= REFRESH_RETRY_DELAYS_MS.length) throw err;
        await sleep(REFRESH_RETRY_DELAYS_MS[attempt]);
      }
    }
  };

  const r = await withTokenLock(env, shop.domain, renew, async () => {
    const s = await usable(await readShop(env, shop.id));
    return s ? { done: s } : null;
  }, opts);
  if ("timedOut" in r) throw new Error("Shopify access is being renewed by another request. Try again in a moment.");
  return r.result;
}

/** Token health for diagnostics/UI. Never includes token values. */
export function tokenStatus(shop: ShopRow, now = Date.now()) {
  const expiresAt = shop.tokenExpiresAt ? shop.tokenExpiresAt.getTime() : null;
  return {
    hasToken: Boolean(shop.accessToken && shop.accessToken !== REVOKED),
    expiresAt,
    expiresInSeconds: expiresAt ? Math.max(0, Math.round((expiresAt - now) / 1000)) : null,
    refreshable: refreshTokenUsable(shop, now),
    refreshTokenExpiresAt: shop.refreshTokenExpiresAt ? shop.refreshTokenExpiresAt.getTime() : null,
    fresh: tokenIsFresh(shop, now),
  };
}
