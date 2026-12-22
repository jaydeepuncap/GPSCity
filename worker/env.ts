// Strongly-typed Cloudflare bindings & environment. Imported throughout the Worker.

import type { ShopRow } from "./lib/schema";

export interface Env {
  // Static asset binding for the built admin SPA (see wrangler.toml [assets]).
  ASSETS: Fetcher;

  // D1 database (see wrangler.toml [[d1_databases]]; tables in lib/schema.ts).
  DB: D1Database;

  // R2 file storage for RAM feed files (see wrangler.toml [[r2_buckets]]).
  // Separate buckets for production and the development Preview.
  RAM_FEEDS: R2Bucket;

  // Public vars (wrangler.toml [vars]).
  SHOPIFY_APP_URL: string;
  SHOPIFY_SCOPES: string;
  SHOPIFY_API_VERSION: string;
  ENVIRONMENT?: string;
  // The one store this app serves, e.g. "gpscity.myshopify.com" (production) or
  // the dev store's address (Preview). Not a secret. Empty → every store is
  // refused ("This app is only for GPS City's store."). See lib/shopify.ts.
  ALLOWED_SHOP_DOMAIN?: string;

  // Secrets — set with `wrangler secret put`, locally via .dev.vars. Never commit values.
  SHOPIFY_API_KEY: string;
  SHOPIFY_API_SECRET: string;
  // AES-GCM key material for encrypting Shopify tokens at rest (lib/token-crypto.ts).
  // Required: without it the app refuses to store tokens. Use a different value
  // per environment (production vs development Preview).
  TOKEN_ENC_KEY: string;
  // RAM Mounts feed API key (optional until GPS City shares it). Set with
  // `wrangler secret put RAM_API_KEY`. Never stored in the database, never
  // logged, never sent to the browser: the Settings screen only says set / not set.
  RAM_API_KEY?: string;
  // Only while the client secret is being rotated: the PREVIOUS secret, so app
  // proxy requests signed with it still pass (lib/app-proxy.ts). Remove after.
  SHOPIFY_API_SECRET_OLD?: string;

  // P7: Cloudflare's rate limit for storefront (app proxy) requests (wrangler.toml
  // [[ratelimits]]). Approximate, counted per Cloudflare location.
  PROXY_RATE_LIMIT?: RateLimit;
  // Security review fix: a lower limit for the check before add to cart.
  PROXY_CART_LIMIT?: RateLimit;
}

export type HonoEnv = {
  Bindings: Env;
  Variables: {
    // Set by middleware/session.ts after the session token is verified.
    shop?: ShopRow;
    shopId?: string;
    shopDomain?: string;
    // Shopify user ID of the staff member (session token `sub`), for "who did it".
    staffUserId?: string;
    // Set by routes/proxy.ts after Shopify's app proxy signature is verified.
    // customerId comes ONLY from the signed logged_in_customer_id (null = guest).
    proxy?: { shop: string; customerId: string | null; pathPrefix: string };
  };
};
