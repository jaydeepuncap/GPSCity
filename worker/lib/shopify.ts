// The cf-worker adapter wires @shopify/shopify-api to the Workers runtime
// (Web Crypto, fetch, Request/Response). Import for side effects, once.
import "@shopify/shopify-api/adapters/cf-worker";
import { shopifyApi, ApiVersion, LogSeverity, Session, type Shopify } from "@shopify/shopify-api";
import type { Env } from "../env";

/** True only for a well-formed `<store>.myshopify.com` domain. */
export function isValidShopDomain(shop: string): boolean {
  return /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/i.test(shop);
}

/**
 * The one store this app serves (GPS City's; the dev store for the Preview),
 * from the ALLOWED_SHOP_DOMAIN setting. Empty or malformed → null, and then
 * every store is refused (fails closed).
 */
export function allowedShopDomain(env: Pick<Env, "ALLOWED_SHOP_DOMAIN">): string | null {
  const d = (env.ALLOWED_SHOP_DOMAIN ?? "").trim().toLowerCase();
  return d && isValidShopDomain(d) ? d : null;
}

/** Is this the store the app is for? False for every store when the setting is empty. */
export function isAllowedShop(env: Pick<Env, "ALLOWED_SHOP_DOMAIN">, shopDomain: string | null | undefined): boolean {
  const allowed = allowedShopDomain(env);
  return !!allowed && !!shopDomain && shopDomain.toLowerCase() === allowed;
}

type ShopifyEnv = Pick<
  Env,
  "SHOPIFY_API_KEY" | "SHOPIFY_API_SECRET" | "SHOPIFY_APP_URL" | "SHOPIFY_SCOPES" | "SHOPIFY_API_VERSION"
>;

/**
 * Construct a configured Shopify API instance for the current request/env.
 * Cheap to build per invocation (no I/O), so it isn't cached across requests.
 * Pattern follows Uncap Quotes (worker/shopify.ts there).
 */
export function getShopify(env: ShopifyEnv): Shopify {
  if (!env.SHOPIFY_API_KEY || !env.SHOPIFY_API_SECRET) {
    throw new Error("SHOPIFY_API_KEY / SHOPIFY_API_SECRET are not set");
  }
  const apiVersion = env.SHOPIFY_API_VERSION as ApiVersion;
  if (!Object.values(ApiVersion).includes(apiVersion)) {
    throw new Error(`Unsupported SHOPIFY_API_VERSION: ${env.SHOPIFY_API_VERSION}`);
  }
  const hostName = env.SHOPIFY_APP_URL.replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  const scopes = env.SHOPIFY_SCOPES.split(",").map((s) => s.trim()).filter(Boolean);

  return shopifyApi({
    apiKey: env.SHOPIFY_API_KEY,
    apiSecretKey: env.SHOPIFY_API_SECRET,
    // Scopes come from shopify.app.toml (Shopify managed installation); this
    // list is only used to compare against what a token was granted.
    ...(scopes.length ? { scopes } : {}),
    hostName,
    hostScheme: "https",
    apiVersion,
    isEmbeddedApp: true,
    logger: { level: LogSeverity.Warning },
  });
}

/** Build an in-memory offline Session from a DECRYPTED access token. Never persist it. */
export function offlineSession(shop: string, accessToken: string, scope: string): Session {
  return new Session({
    id: `offline_${shop}`,
    shop,
    state: "",
    isOnline: false,
    accessToken,
    scope,
  });
}

/**
 * Run an Admin GraphQL query and return the typed `data` payload.
 * (No throttle-retry yet — only small install-time queries use this.)
 */
export async function adminGraphql<T = unknown>(
  shopify: Shopify,
  session: Session,
  query: string,
  variables?: Record<string, unknown>,
): Promise<T> {
  const client = new shopify.clients.Graphql({ session });
  const res = await client.request(query, { variables });
  if (res.errors) {
    throw new Error(`Shopify GraphQL error: ${JSON.stringify(res.errors)}`);
  }
  return res.data as T;
}

/** "gid://shopify/Shop/123" -> "123" */
export function gidToId(gid?: string | null): string | null {
  if (!gid) return null;
  const parts = String(gid).split("/");
  return parts[parts.length - 1] || null;
}
