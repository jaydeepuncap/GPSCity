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

/** The product list's last address (search, filters, page), for "‹ Products". */
export const LIST_ADDRESS_KEY = "products:list-address";
const STORE_KEY = "store";
/** The address left by an earlier page load. One page load only ever shows one store. */
const addressAtStart = (() => {
  try {
    return sessionStorage.getItem(LIST_ADDRESS_KEY);
  } catch {
    return null; // private mode
  }
})();

/**
 * This browser tab may show several stores, one after the other. What it
 * remembers for one store (a search) is forgotten when another store is opened.
 * The store is the token's "dest" (https://shopify.dev/docs/apps/build/authentication-authorization/session-tokens).
 * Convenience only: what a store may see is decided on the server.
 */
function forgetOtherStore(token: string) {
  try {
    const { dest } = JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))) as { dest?: unknown };
    if (typeof dest !== "string" || sessionStorage.getItem(STORE_KEY) === dest) return;
    // An address saved since this page loaded is this store's own: keep it.
    if (sessionStorage.getItem(STORE_KEY) !== null && sessionStorage.getItem(LIST_ADDRESS_KEY) === addressAtStart) sessionStorage.removeItem(LIST_ADDRESS_KEY);
    sessionStorage.setItem(STORE_KEY, dest);
  } catch {
    /* private mode, or not a readable token: nothing to forget */
  }
}

async function getSessionToken(): Promise<string> {
  if (!inShopifyAdmin()) throw new ApiError("Open this app from the Shopify admin.", 0, "no_app_bridge");
  try {
    const token = await window.shopify!.idToken();
    forgetOtherStore(token);
    return token;
  } catch (err) {
    console.error("[api] session token failed:", err);
    throw new ApiError(PLAIN_ERRORS.signIn, 0, "session_token");
  }
}

const REQUEST_TIMEOUT_MS = 20_000;

/** Plain sentences for failures that have no message from our server (never the browser's own technical text). */
export const PLAIN_ERRORS = {
  offline: "Couldn't reach the app. Check your connection and try again.",
  timeout: "That took too long. Try again.",
  unknown: "Something went wrong. Try again.",
  signIn: "Couldn't confirm your Shopify sign-in. Reload the page and try again.",
} as const;

/**
 * fetch, with the browser's own failures ("Failed to fetch", "signal timed out")
 * turned into plain sentences. The original error is kept in the browser console
 * for the developer.
 */
async function plainFetch(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch (err) {
    throw plainError(err);
  }
}

/** The browser's own failure, as a plain sentence (the original is kept in the console). */
function plainError(err: unknown): ApiError {
  console.error("[api] request failed:", err);
  const name = (err as { name?: string } | null)?.name;
  if (name === "TimeoutError" || name === "AbortError") return new ApiError(PLAIN_ERRORS.timeout, 0, "timeout");
  return new ApiError(PLAIN_ERRORS.offline, 0, "network");
}

/** Our server's own message when it sent one; otherwise a plain sentence (never "Request failed (500)"). */
function failureMessage(json: { message?: unknown }): string {
  return typeof json.message === "string" && json.message.trim() ? json.message : PLAIN_ERRORS.unknown;
}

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
    const res = await plainFetch(`/api${path}`, {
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
    if (!res.ok) throw new ApiError(failureMessage(json), res.status, json.error);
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
    const res = await plainFetch(`/api${path}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(timeoutMs) });
    if (res.status === 401 && attempt === 0) continue; // session token expired: get a new one
    if (!res.ok) {
      const json = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
      throw new ApiError(failureMessage(json), res.status, json.error);
    }
    const name = /filename="([^"]+)"/.exec(res.headers.get("Content-Disposition") ?? "")?.[1] ?? "download.csv";
    const rows = res.headers.get("X-Row-Count");
    const blob = await res.blob().catch((err: unknown) => Promise.reject(plainError(err))); // the connection can drop mid-download
    return { blob, filename: name, rows: rows === null ? null : Number(rows) };
  }
}

/** A short message at the bottom of the admin (App Bridge toast); a no-op outside the admin. */
export function toast(message: string, isError = false): void {
  const s = (typeof window !== "undefined" ? window.shopify : undefined) as { toast?: { show(m: string, o?: { isError?: boolean }): void } } | undefined;
  s?.toast?.show(message, { isError });
}

type ShopifyGlobal = {
  resourcePicker?: (options: Record<string, unknown>) => Promise<unknown>;
  saveBar?: { show(id: string): Promise<void>; hide(id: string): Promise<void> };
};
const shopifyGlobal = () => (typeof window !== "undefined" ? (window.shopify as ShopifyGlobal | undefined) : undefined);

/** Is Shopify's product picker available (inside the admin)? */
export const hasResourcePicker = () => typeof shopifyGlobal()?.resourcePicker === "function";

/** Shown when staff tick more than one variant (or a whole product with several variants) in the picker. */
export const PICK_ONE_VARIANT = "Choose one variant only: tick the one variant under its product, then Select.";

/**
 * Shopify's product picker (Resource Picker API, App Home v2.0) in PRODUCT mode
 * with variants shown (approved: "show the product and variant both"): each
 * product by name with its picture, its variants listed under it. One variant
 * is linked. `query` filters what it shows (Shopify search syntax, e.g.
 * vendor:'RAM Mount'). Returns null when staff close it without choosing.
 */
export async function pickVariant(query: string): Promise<PickedVariant | null> {
  const picker = shopifyGlobal()?.resourcePicker;
  if (!picker) throw new ApiError("Shopify's product picker only works inside the Shopify admin.", 0, "no_app_bridge");
  const picked = await picker({ type: "product", action: "select", multiple: false, filter: { query, variants: true } });
  return variantFromPicked(picked);
}

export interface PickedVariant {
  variantId: string;
  /** "Product title – variant title" (just the product title for a one-variant product). */
  title: string;
  sku: string | null;
}

/**
 * The one chosen variant from the product picker's answer (Product[], each with
 * the chosen variants). Docs: with type "product", staff can still tick several
 * variants of one product even when multiple is false, so anything but exactly
 * one variant is refused with PICK_ONE_VARIANT.
 */
export function variantFromPicked(picked: unknown): PickedVariant | null {
  if (!Array.isArray(picked) || picked.length === 0) return null;
  const variants = picked.flatMap((p: Record<string, any>) => (Array.isArray(p?.variants) ? p.variants.map((v: Record<string, any>) => ({ p, v })) : []));
  if (picked.length !== 1 || variants.length !== 1) throw new ApiError(PICK_ONE_VARIANT, 0, "pick_one_variant");
  const { p, v } = variants[0];
  if (!v || typeof v.id !== "string" || !v.id.startsWith("gid://shopify/ProductVariant/")) throw new ApiError(PICK_ONE_VARIANT, 0, "pick_one_variant");
  const productTitle = typeof p.title === "string" && p.title ? p.title : null;
  const variantTitle = typeof v.title === "string" && v.title && v.title !== "Default Title" ? v.title : null;
  return {
    variantId: v.id,
    title: [productTitle, variantTitle].filter(Boolean).join(" – ") || (typeof v.displayName === "string" ? v.displayName : v.id),
    sku: typeof v.sku === "string" && v.sku ? v.sku : null,
  };
}

type IntentAnswer = { code?: string; message?: string; data?: { ids?: unknown } };
type Intents = { invoke?: (query: string, options?: { data: Record<string, unknown> }) => Promise<{ complete: Promise<IntentAnswer> }> };

/**
 * Shopify's own file picker (Intents API, "pick:shopify/File"): one picture from
 * the store's Files. `current` opens with that picture ticked. Returns the
 * file's id, or null when staff close it without choosing. The picker gives no
 * address: GET /question-flow/picture reads it.
 */
export async function pickPictureId(current?: string): Promise<string | null> {
  const intents = (shopifyGlobal() as { intents?: Intents } | undefined)?.intents;
  if (typeof intents?.invoke !== "function") throw new ApiError("Shopify's file picker only works inside the Shopify admin.", 0, "no_app_bridge");
  let answer: IntentAnswer;
  try {
    const activity = await intents.invoke("pick:shopify/File", { data: { mediaTypes: ["MediaImage"], multiSelect: false, ...(current ? { selectedFiles: [current] } : {}) } });
    answer = await activity.complete;
  } catch (err) {
    console.error("[api] file picker failed:", err);
    throw new ApiError("Shopify's file picker couldn't be opened. Try again.", 0, "file_picker");
  }
  if (answer?.code === "closed") return null;
  if (answer?.code !== "ok") {
    console.error("[api] file picker failed:", answer);
    throw new ApiError("Shopify's file picker couldn't be opened. Try again.", 0, "file_picker");
  }
  const ids = answer.data?.ids;
  return Array.isArray(ids) && typeof ids[0] === "string" ? ids[0] : null;
}

/** Shopify's save bar (Save Bar API, App Home v2.0). False when it isn't available (outside the admin). */
export function showSaveBar(id: string, visible: boolean): boolean {
  const bar = shopifyGlobal()?.saveBar;
  if (!bar) return false;
  void (visible ? bar.show(id) : bar.hide(id)).catch(() => {});
  return true;
}

export interface ShopResponse {
  shop: { id: string; domain: string; name: string | null; currency: string | null; planName: string | null };
  token: { hasToken: boolean; fresh: boolean; refreshable: boolean; expiresInSeconds: number | null };
}
