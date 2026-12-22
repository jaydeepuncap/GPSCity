/**
 * P7: verify that a storefront request really came through GPS City's store
 * (Shopify's app proxy) and was not changed on the way.
 *
 * Follows Shopify's checks, in Shopify's order:
 * https://shopify.dev/docs/apps/build/online-store/app-proxies/authenticate-app-proxies
 *   0. no client secret configured → 500 (never verify with an empty secret)
 *   1. parse the RAW query string (split on "&", first "=", decode once, "+" = space)
 *   2. logged_in_customer_id / path_prefix / shop / timestamp at most once each
 *   3. timestamp: digits only, within 90 seconds of now
 *   4. exactly one "signature"
 *   5. signed string: drop "signature", join repeated values with ",",
 *      sort the "key=value" entries by UTF-8 bytes, concatenate
 *   6. refuse ambiguous signed strings
 *   7. HMAC-SHA256 (hex) with the client secret, compared in constant time;
 *      during a secret rotation the new secret is tried first, then the old one
 *   8. shop is a valid {shop}.myshopify.com; logged_in_customer_id empty or digits
 * Every failed check → 401.
 *
 * The customer ID returned here is the ONLY customer ID the app trusts on the
 * storefront: anything the browser sends (headers, body, other parameters) is
 * ignored. Pure: no database, no Shopify calls, no logging.
 */

export const PROXY_MAX_AGE_SECONDS = 90;
const SHOPIFY_PARAMS = ["logged_in_customer_id", "path_prefix", "shop", "timestamp"] as const;
const SHOP_DOMAIN = /^[a-zA-Z0-9][a-zA-Z0-9-]*\.myshopify\.com$/;
const SHOP_DOMAIN_AT_START = /^[a-zA-Z0-9][a-zA-Z0-9-]*\.myshopify\.com/;

export type ProxyCheck =
  | { ok: true; shop: string; customerId: string | null; pathPrefix: string; secretUsed: "current" | "old" }
  | { ok: false; status: 401 | 500; reason: string };

/** Step 1. Null when a part can't be decoded (bad % escape, invalid UTF-8). */
export function parseRawQuery(query: string): Map<string, string[]> | null {
  const params = new Map<string, string[]>();
  for (const pair of query.split("&")) {
    if (pair === "") continue;
    const at = pair.indexOf("=");
    const rawKey = at < 0 ? pair : pair.slice(0, at);
    const rawValue = at < 0 ? "" : pair.slice(at + 1);
    let key: string;
    let value: string;
    try {
      key = decodeURIComponent(rawKey.replace(/\+/g, " "));
      value = decodeURIComponent(rawValue.replace(/\+/g, " "));
    } catch {
      return null;
    }
    const list = params.get(key);
    if (list) list.push(value);
    else params.set(key, [value]);
  }
  return params;
}

const utf8 = new TextEncoder();
/** UTF-8 byte order; an entry that is a prefix of a longer one comes first. */
function byteOrder(a: string, b: string): number {
  const x = utf8.encode(a);
  const y = utf8.encode(b);
  const n = Math.min(x.length, y.length);
  for (let i = 0; i < n; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return x.length - y.length;
}

/** Step 5. */
export function signedString(params: Map<string, string[]>): string {
  const entries: string[] = [];
  for (const [k, v] of params) if (k !== "signature") entries.push(`${k}=${v.join(",")}`);
  return entries.sort(byteOrder).join("");
}

/** Step 6, a direct port of Shopify's shopify_params_unambiguous? helper. */
export function unambiguous(paramString: string, params: Map<string, string[]>): boolean {
  for (const n of SHOPIFY_PARAMS) if (!params.has(n) && paramString.includes(`${n}=`)) return false;
  const present = SHOPIFY_PARAMS.filter((n) => params.has(n));
  if (present.length === 0) return true;
  const shop = params.get("shop")?.[0];
  const onlyValidShops = !!shop && SHOP_DOMAIN.test(shop);
  const ways = [1, ...present.map(() => 0)];
  for (let pos = 0; pos < paramString.length; pos++) {
    const i = present.findIndex((n) => paramString.startsWith(`${n}=`, pos));
    if (i < 0) continue;
    if (present[i] === "shop" && onlyValidShops && !SHOP_DOMAIN_AT_START.test(paramString.slice(pos + "shop=".length))) continue;
    ways[i + 1] = Math.min(ways[i + 1] + ways[i], 2);
  }
  return ways[ways.length - 1] === 1;
}

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", utf8.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, utf8.encode(message)));
  return [...mac].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Constant-time comparison of the UTF-8 bytes; any input, never throws. */
function sameBytes(expected: string, actual: string): boolean {
  const a = utf8.encode(expected);
  const b = utf8.encode(actual);
  let diff = a.length ^ b.length;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ (i < b.length ? b[i] : 0);
  return diff === 0;
}

export async function verifyAppProxy(
  rawQuery: string,
  secrets: { current: string | undefined; old?: string | undefined },
  nowSeconds: number = Math.floor(Date.now() / 1000),
): Promise<ProxyCheck> {
  const fail = (reason: string): ProxyCheck => ({ ok: false, status: 401, reason });
  if (!secrets.current) return { ok: false, status: 500, reason: "The app's client secret isn't set." };

  const params = parseRawQuery(rawQuery);
  if (!params) return fail("unreadable query");
  if (SHOPIFY_PARAMS.some((n) => (params.get(n)?.length ?? 0) > 1)) return fail("repeated Shopify parameter");

  const timestamp = params.get("timestamp")?.[0];
  if (!timestamp || !/^[0-9]+$/.test(timestamp)) return fail("missing or bad timestamp");
  if (Math.abs(nowSeconds - Number(timestamp)) > PROXY_MAX_AGE_SECONDS) return fail("stale timestamp");

  const signatures = params.get("signature");
  if (!signatures || signatures.length !== 1) return fail("missing or repeated signature");

  const paramString = signedString(params);
  if (!unambiguous(paramString, params)) return fail("ambiguous signed string");

  let secretUsed: "current" | "old" | null = null;
  if (sameBytes(await hmacHex(secrets.current, paramString), signatures[0])) secretUsed = "current";
  else if (secrets.old && sameBytes(await hmacHex(secrets.old, paramString), signatures[0])) secretUsed = "old";
  if (!secretUsed) return fail("wrong signature");

  const shop = params.get("shop")?.[0];
  if (!shop || !SHOP_DOMAIN.test(shop)) return fail("missing or bad shop");
  const customer = params.get("logged_in_customer_id")?.[0] ?? "";
  if (!/^[0-9]*$/.test(customer)) return fail("bad customer ID");

  return { ok: true, shop: shop.toLowerCase(), customerId: customer || null, pathPrefix: params.get("path_prefix")?.[0] ?? "", secretUsed };
}
