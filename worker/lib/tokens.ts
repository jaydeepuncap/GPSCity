import { eq } from "drizzle-orm";
import { RequestedTokenType, type Session, type Shopify } from "@shopify/shopify-api";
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
 */

type TokenEnv = Env;

// Refresh a little before the token actually expires (same margin as Quotes).
const EXPIRY_BUFFER_MS = 2 * 60 * 1000;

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

/** Persist a freshly obtained/refreshed token set (encrypted) onto the shop row. */
export async function persistTokens(env: TokenEnv, shopId: string, session: Session): Promise<void> {
  await getDb(env)
    .update(shops)
    .set({ ...(await tokenFields(env, session)), updatedAt: new Date() })
    .where(eq(shops.id, shopId));
}

/**
 * Return a usable offline Admin API Session for a shop, refreshing the token
 * if needed — without a user present. Throws TokenExpiredError when the
 * merchant has to reopen the app (no token, revoked, or refresh token expired).
 */
export async function getValidOfflineSession(env: TokenEnv, shop: ShopRow): Promise<Session> {
  if (!shop.isActive || shop.accessToken === REVOKED) throw new TokenExpiredError(shop.domain);

  if (tokenIsFresh(shop)) {
    const accessToken = await decryptToken(env, shop.accessToken);
    return offlineSession(shop.domain, accessToken, shop.scope);
  }

  if (refreshTokenUsable(shop)) {
    const refreshToken = (await decryptToken(env, shop.refreshToken))!;
    const { session } = await getShopify(env).auth.refreshToken({ shop: shop.domain, refreshToken });
    // Shopify rotates the refresh token: store the new pair before using it.
    await persistTokens(env, shop.id, session);
    return offlineSession(shop.domain, session.accessToken!, session.scope ?? shop.scope);
  }

  throw new TokenExpiredError(shop.domain);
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
