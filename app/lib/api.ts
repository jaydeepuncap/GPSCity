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
  return apiRequest<T>("GET", path);
}

/**
 * POST / PUT / DELETE /api{path} with a JSON body. Long jobs (e.g. "Run import
 * now") pass a longer timeout.
 */
export async function apiSend<T>(method: "POST" | "PUT" | "DELETE", path: string, body?: unknown, timeoutMs = REQUEST_TIMEOUT_MS): Promise<T> {
  return apiRequest<T>(method, path, body, timeoutMs);
}

async function apiRequest<T>(method: string, path: string, body?: unknown, timeoutMs = REQUEST_TIMEOUT_MS): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const token = await getSessionToken();
    const res = await fetch(`/api${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status === 401 && attempt === 0) continue; // session token expired: get a new one
    const json = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
    if (!res.ok) throw new ApiError(json.message ?? `Request failed (${res.status})`, res.status, json.error);
    return json as T;
  }
}

/**
 * Download a file from GET /api{path} (e.g. the products CSV), signed with the
 * session token like every other request. Returns the file, its name from the
 * server, and the row count the server reports (X-Row-Count), if any.
 */
export async function apiDownload(path: string, timeoutMs = 60_000): Promise<{ blob: Blob; filename: string; rows: number | null }> {
  for (let attempt = 0; ; attempt++) {
    const token = await getSessionToken();
    const res = await fetch(`/api${path}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(timeoutMs) });
    if (res.status === 401 && attempt === 0) continue; // session token expired: get a new one
    if (!res.ok) {
      const json = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
      throw new ApiError(json.message ?? `Download failed (${res.status})`, res.status, json.error);
    }
    const name = /filename="([^"]+)"/.exec(res.headers.get("Content-Disposition") ?? "")?.[1] ?? "download.csv";
    const rows = res.headers.get("X-Row-Count");
    return { blob: await res.blob(), filename: name, rows: rows === null ? null : Number(rows) };
  }
}

/** A short message at the bottom of the admin (App Bridge toast); a no-op outside the admin. */
export function toast(message: string, isError = false): void {
  const s = (typeof window !== "undefined" ? window.shopify : undefined) as { toast?: { show(m: string, o?: { isError?: boolean }): void } } | undefined;
  s?.toast?.show(message, { isError });
}

export interface ShopResponse {
  shop: { id: string; domain: string; name: string | null; currency: string | null; planName: string | null };
  token: { hasToken: boolean; fresh: boolean; refreshable: boolean; expiresInSeconds: number | null };
}
