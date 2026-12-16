import { eq } from "drizzle-orm";
import type { Env } from "./env";
import { getDb } from "./lib/db";
import { shops, type ShopRow } from "./lib/schema";
import { getShopify, adminGraphql, gidToId } from "./lib/shopify";
import { acquireExpiringOfflineToken, tokenFields, tokenIsFresh } from "./lib/tokens";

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
export async function ensureInstalled(env: Env, shopDomain: string, sessionToken: string): Promise<ShopRow> {
  const db = getDb(env);
  const existing = await db.query.shops.findFirst({ where: eq(shops.domain, shopDomain) });
  if (existing && existing.isActive && tokenIsFresh(existing) && scopesSatisfied(existing.scope, env.SHOPIFY_SCOPES)) {
    return existing;
  }

  const shopify = getShopify(env);
  const session = await acquireExpiringOfflineToken(shopify, shopDomain, sessionToken);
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
