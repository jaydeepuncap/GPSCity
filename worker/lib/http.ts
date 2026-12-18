// Request-level helpers used by the Worker entry (worker/index.ts).
//
// They live here, not in index.ts, because the Workers runtime treats every
// named export of the entry module as an entrypoint: an exported constant
// such as API_MAX_BYTES stops the Worker from starting ("Incorrect type for
// map entry ... not of type 'function or ExportedHandler'"). Keep index.ts to
// its default export only.
import { bodyLimit } from "hono/body-limit";
import type { MiddlewareHandler } from "hono";

/**
 * Iframe (clickjacking) protection, required on every HTML response:
 * https://shopify.dev/docs/apps/build/security/app-server/set-up-iframe-protection
 * The admin UI may only be framed by the store's own admin and
 * admin.shopify.com. 10.4 (review N3): the store is the one in
 * ALLOWED_SHOP_DOMAIN, never the ?shop= value from the address (anyone can
 * change that); without the setting, admin.shopify.com alone (never a
 * *.myshopify.com wildcard).
 */
export function embeddedFrameAncestors(allowedShop: string | null): string {
  return allowedShop
    ? `frame-ancestors https://${allowedShop} https://admin.shopify.com;`
    : "frame-ancestors https://admin.shopify.com;";
}

/**
 * 10.4 (review S1): one log line per request with the method, the PATH only,
 * the result and the time. Never the part after "?": Shopify puts a short-lived
 * sign-in code (id_token) there when it opens the app, and staff searches go
 * there too.
 */
export const safeLogger = (print: (line: string) => void = console.log): MiddlewareHandler => async (c, next) => {
  const start = Date.now();
  await next();
  print(`${c.req.method} ${new URL(c.req.url).pathname} ${c.res.status} ${Date.now() - start}ms`);
};

/**
 * 10.4 (review S4): admin requests are small. The largest real edit (185
 * devices) is about 14 KB; an edit at the 1,000-device limit is about 74 KB.
 */
export const API_MAX_BYTES = 128 * 1024;
export const apiBodyLimit = bodyLimit({
  maxSize: API_MAX_BYTES,
  onError: (c) => c.json({ error: "too_large", message: "That's too much data for one request." }, 413),
});
