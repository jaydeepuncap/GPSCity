import { eq } from "drizzle-orm";
import type { Env } from "./env";
import { getDb } from "./lib/db";
import { shops, type ShopRow } from "./lib/schema";
import { getShopify, adminGraphql, gidToId } from "./lib/shopify";
import { acquireExpiringOfflineToken, tokenFields, tokenIsFresh, withTokenLock, type TokenDeps } from "./lib/tokens";

// Shop profile read at install. Field names per the 2026-10 `shop` query:
// https://shopify.dev/docs/api/admin-graphql/2026-10/queries/shop
const SHOP_INFO_QUERY = /* GraphQL */ `
  query ShopInfo {
    shop {
      id
      name
      contactEmail
      currencyCode
      shopAddress { countryCodeV2 }
      plan { publicDisplayName }
    }
  }
`;

interface ShopInfoResponse {
  shop: {
    id?: string;
    name?: string;
    contactEmail?: string;
    currencyCode?: string;
    shopAddress?: { countryCodeV2?: string | null } | null;
    plan?: { publicDisplayName?: string | null } | null;
  };
}

/** Whether a token's granted scopes cover every required scope (write_x implies read_x). */
function scopesSatisfied(granted: string | null | undefined, required: string): boolean {
  const have = new Set((granted ?? "").split(",").map((s) => s.trim()).filter(Boolean));
  const covers = (s: string) => have.has(s) || (s.startsWith("read_") && have.has(`write_${s.slice(5)}`));
  return required.split(",").map((s) => s.trim()).filter(Boolean).every(covers);
}

/**
 * Token Exchange install/reconnect (Shopify's recommended embedded auth), with
 * EXPIRING offline tokens stored encrypted on the shop row. Pattern from Uncap
 * Quotes (worker/auth.ts there), without its Quotes-specific extras.
 *
 * Idempotent: an active shop with a fresh token and the required scopes is
 * returned as-is; otherwise the session token is exchanged for a new token set.
 */
export async function ensureInstalled(env: Env, shopDomain: string, sessionToken: string, deps: TokenDeps = {}): Promise<ShopRow> {
  const db = getDb(env);
  // A plain boolean (not a type guard), so `existing` keeps its type below.
  const ready = (row: ShopRow | undefined): boolean =>
    !!row && row.isActive && tokenIsFresh(row) && scopesSatisfied(row.scope, env.SHOPIFY_SCOPES);
  const existing = await db.query.shops.findFirst({ where: eq(shops.domain, shopDomain) });
  if (existing && ready(existing)) return existing;

  // 10.3: never get a new token while a background renewal for this store is
  // running (Shopify: one of the two results would arrive already invalid).
  // If that renewal finishes meanwhile, use its token. If the marker stays
  // taken (a renewal hung), go ahead: staff mustn't be locked out.
  const shopify = getShopify(env);
  // The row is saved before the marker is given back: the first open of a new
  // store sends two requests at once, and the second must find the first's token.
  const connect = async (): Promise<ShopRow> => {
    const latest = await db.query.shops.findFirst({ where: eq(shops.domain, shopDomain) });
    if (latest && ready(latest)) return latest;
    return saveStore(env, shopDomain, await acquireExpiringOfflineToken(shopify, shopDomain, sessionToken), latest);
  };
  const locked = await withTokenLock<ShopRow>(env, shopDomain, connect, async () => {
    const latest = await db.query.shops.findFirst({ where: eq(shops.domain, shopDomain) });
    return latest && ready(latest) ? { done: latest } : null;
  }, deps);
  return "timedOut" in locked ? connect() : locked.result;
}

/** Save a new token set: on the store's row, or as a new store with its profile from Shopify. */
async function saveStore(env: Env, shopDomain: string, session: Awaited<ReturnType<typeof acquireExpiringOfflineToken>>, existing: ShopRow | undefined): Promise<ShopRow> {
  const db = getDb(env);
  const shopify = getShopify(env);
  const tokens = await tokenFields(env, session); // encrypted
  const now = new Date();

  let shopId: string;
  if (existing) {
    // Reconnect / reinstall: replace the token set and reactivate.
    await db
      .update(shops)
      .set({ ...tokens, scope: tokens.scope ?? existing.scope, isActive: true, uninstalledAt: null, updatedAt: now })
      .where(eq(shops.id, existing.id));
    shopId = existing.id;
  } else {
    // New install: read the shop profile (also gives the Shopify Shop ID used as primary key).
    const info = (await adminGraphql<ShopInfoResponse>(shopify, session, SHOP_INFO_QUERY)).shop;
    const id = gidToId(info.id);
    if (!id) throw new Error("Could not resolve Shopify Shop ID during install");
    shopId = id;
    const profile = {
      name: info.name ?? null,
      email: info.contactEmail ?? null,
      currency: info.currencyCode ?? null,
      countryCode: info.shopAddress?.countryCodeV2 ?? null,
      planName: info.plan?.publicDisplayName ?? null,
    };
    await db
      .insert(shops)
      .values({ id: shopId, shopifyGid: info.id, domain: shopDomain, ...tokens, scope: tokens.scope ?? "", ...profile, isActive: true })
      .onConflictDoUpdate({
        target: shops.id,
        set: { ...tokens, scope: tokens.scope ?? "", domain: shopDomain, ...profile, isActive: true, uninstalledAt: null, updatedAt: now },
      });
  }

  // Webhooks are NOT registered here: they come from shopify.app.toml
  // (app-specific subscriptions Shopify applies to every install).

  const row = await db.query.shops.findFirst({ where: eq(shops.id, shopId) });
  return row!;
}
