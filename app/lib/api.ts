/**
 * Authenticated API client (pattern from Uncap Quotes, client/api.ts).
 *
 * Every request carries a fresh App Bridge session token (JWT) as a Bearer
 * header; the Worker verifies it and, on first call, installs the shop via
 * Token Exchange. Tokens for the Shopify Admin API never reach the browser.
 */

declare global {
  interface Window {
    /** App Bridge global, present only when the app runs inside Shopify admin. */
    shopify?: { idToken(): Promise<string> };
  }
}

export class ApiError extends Error {
  constructor(message: string, public status: number, public code?: string) {
    super(message);
    this.name = "ApiError";
  }
}

/** True when App Bridge is available (the app is open inside Shopify admin). */
export function inShopifyAdmin(): boolean {
  return typeof window !== "undefined" && typeof window.shopify?.idToken === "function";
}

async function getSessionToken(): Promise<string> {
  if (!inShopifyAdmin()) throw new ApiError("Open this app from the Shopify admin.", 0, "no_app_bridge");
  return window.shopify!.idToken();
}

const REQUEST_TIMEOUT_MS = 20_000;

/** GET /api{path} as JSON. Retries once with a fresh token after a 401. */
export async function apiGet<T>(path: string): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const token = await getSessionToken();
    const res = await fetch(`/api${path}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (res.status === 401 && attempt === 0) continue; // session token expired: get a new one
    const body = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
    if (!res.ok) throw new ApiError(body.message ?? `Request failed (${res.status})`, res.status, body.error);
    return body as T;
  }
}

export interface ShopResponse {
  shop: { id: string; domain: string; name: string | null; currency: string | null; planName: string | null };
  token: { hasToken: boolean; fresh: boolean; refreshable: boolean; expiresInSeconds: number | null };
}
