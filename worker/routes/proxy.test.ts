import { createHmac } from "node:crypto";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { Env } from "../env";
import worker from "../index";
import { parseRawQuery, signedString } from "../lib/app-proxy";
import { clearStoreIdCache } from "../lib/store";
import { shopperAddress } from "./proxy";

// P7 / acceptance tests 3 and 4 (first part): the storefront door, through the
// Worker's real entry point. Made-up store and secret.

const SECRET = "made-up-client-secret";
const SHOP = "made-up-store.myshopify.com";

function signedQuery(o: { shop?: string; customer?: string; extra?: string; secret?: string; at?: number } = {}): string {
  const ts = o.at ?? Math.floor(Date.now() / 1000);
  const q = `${o.extra ? `${o.extra}&` : ""}shop=${o.shop ?? SHOP}&logged_in_customer_id=${o.customer ?? ""}&path_prefix=%2Fapps%2Fram-builder&timestamp=${ts}`;
  return `${q}&signature=${createHmac("sha256", o.secret ?? SECRET).update(signedString(parseRawQuery(q)!)).digest("hex")}`;
}

/** A stand-in for Cloudflare's rate limit: allows `max` calls per key. */
function fakeLimiter(max: number) {
  const counts = new Map<string, number>();
  return {
    keys: counts,
    limit: async ({ key }: { key: string }) => {
      counts.set(key, (counts.get(key) ?? 0) + 1);
      return { success: counts.get(key)! <= max };
    },
  };
}

/** A stand-in database that knows one store with the app installed (or fails). */
const stores = (installed: string | null | Error) =>
  ({ prepare: () => ({ bind: (domain: string) => ({ first: async () => { if (installed instanceof Error) throw installed; return domain === installed ? { id: "1" } : null; } }) }) }) as unknown as D1Database;

function env(over: Partial<Env> = {}): Env {
  return { SHOPIFY_API_SECRET: SECRET, DB: stores(SHOP), ...over } as unknown as Env;
}
const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;

async function call(path: string, query: string, init: RequestInit = {}, e: Env = env()) {
  const res = await worker.fetch(new Request(`https://app.example.test${path}?${query}`, init), e, ctx);
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  return { status: res.status, headers: res.headers, json, text };
}

afterEach(() => {
  vi.restoreAllMocks();
  clearStoreIdCache();
});

describe("signed requests from an installed store", () => {
  test("a guest: the door answers, not cached", async () => {
    const r = await call("/proxy/v1/ping", signedQuery());
    expect([r.status, r.json]).toEqual([200, { ok: true, loggedIn: false }]);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(r.headers.get("x-robots-tag")).toBe("noindex");
  });

  test("a logged-in customer: the answer says logged in, never who", async () => {
    const r = await call("/proxy/v1/ping", signedQuery({ customer: "73019" }));
    expect(r.json).toEqual({ ok: true, loggedIn: true });
    expect(r.text).not.toContain("73019");
  });

  test("unknown addresses: plain 404 (after the signature check)", async () => {
    expect((await call("/proxy/v1/devices/search", signedQuery())).status).toBe(404);
    expect((await call("/proxy/anything", signedQuery())).json).toEqual({ error: "not_found", message: "Not found." });
  });
});

describe("refused", () => {
  test("acceptance test 3: a wrong or missing signature is refused before any route runs", async () => {
    const message = { error: "unauthorized", message: "This request didn't come through the store." };
    for (const q of [
      "",
      signedQuery().replace(/&signature=.*$/, ""),
      signedQuery({ secret: "someone-elses-secret" }),
      signedQuery({ at: Math.floor(Date.now() / 1000) - 600 }),
      signedQuery().replace("logged_in_customer_id=", "logged_in_customer_id=5"),
    ]) {
      const r = await call("/proxy/v1/ping", q);
      expect([r.status, r.json]).toEqual([401, message]);
    }
    expect((await call("/proxy/v1/devices/search", "")).status).toBe(401); // unknown address: still the signature first
  });

  test("acceptance test 4 (first part): a customer ID from the browser is ignored", async () => {
    // Sent as a header, as another (signed) parameter, or in the body: still a guest.
    const asParam = await call("/proxy/v1/ping", signedQuery({ extra: "customer_id=999&customerId=999" }), {
      headers: { "X-Customer-Id": "999", "X-Shopify-Customer-Id": "999" },
    });
    expect(asParam.json).toEqual({ ok: true, loggedIn: false });
    // Added to the query beside Shopify's: refused (a repeated Shopify parameter).
    const added = await call("/proxy/v1/ping", `logged_in_customer_id=999&${signedQuery()}`);
    expect(added.status).toBe(401);
  });

  test("a store without the app: refused", async () => {
    const other = await call("/proxy/v1/ping", signedQuery({ shop: "someone-else.myshopify.com" }));
    expect([other.status, other.json]).toEqual([403, { error: "not_installed", message: "This app isn't installed on this store." }]);
  });

  test("the database can't say which stores are installed: \"try again\", never let in", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await call("/proxy/v1/ping", signedQuery(), {}, env({ DB: stores(new Error("made-up failure")) }));
    expect([r.status, r.json]).toEqual([503, { error: "try_again", message: "Something went wrong. Please try again." }]);
  });

  test("no client secret configured: a plain error, nothing verified", async () => {
    const r = await call("/proxy/v1/ping", signedQuery(), {}, env({ SHOPIFY_API_SECRET: "" }));
    expect([r.status, r.json]).toEqual([500, { error: "internal_error", message: "Something went wrong." }]);
  });

  test("wrong method, too long, too large", async () => {
    const put = await call("/proxy/v1/ping", signedQuery(), { method: "PUT" });
    expect([put.status, put.headers.get("allow")]).toEqual([405, "GET, POST"]);
    expect((await call("/proxy/v1/ping", signedQuery({ extra: `q=${"a".repeat(5000)}` }))).status).toBe(414);
    const big = await call("/proxy/v1/ping", signedQuery(), { method: "POST", body: "x".repeat(17 * 1024), headers: { "Content-Type": "application/json" } });
    expect([big.status, big.json.error]).toEqual([413, "too_large"]);
  });

  test("the speed limit: per shopper, with a plain message and Retry-After", async () => {
    const limiter = fakeLimiter(2);
    const e = env({ PROXY_RATE_LIMIT: limiter as unknown as RateLimit });
    // As requests really arrive: Shopify writes the shopper's address, Cloudflare
    // adds Shopify's (10.0.0.1, also in CF-Connecting-IP). Each request has its own signature.
    let n = 0;
    const from = (ip: string) =>
      call("/proxy/v1/ping", signedQuery({ extra: `n=${n++}` }), { headers: { "X-Forwarded-For": `${ip}, 10.0.0.1`, "CF-Connecting-IP": "10.0.0.1" } }, e);
    expect((await from("203.0.113.7")).status).toBe(200);
    expect((await from("203.0.113.7")).status).toBe(200);
    const third = await from("203.0.113.7");
    expect([third.status, third.headers.get("retry-after"), third.json.message]).toEqual([429, "60", "Too many requests. Please wait a moment and try again."]);
    expect((await from("198.51.100.4")).status).toBe(200); // another shopper
    const shopperKeys = () => [...limiter.keys.keys()].filter((k) => !k.startsWith("sig|"));
    expect(shopperKeys()).toEqual([`${SHOP}|203.0.113.7`, `${SHOP}|198.51.100.4`]);
    // Unsigned requests never reach the limit (they're refused first).
    const before = limiter.keys.size;
    await call("/proxy/v1/ping", "", {}, e);
    expect(limiter.keys.size).toBe(before);
  });

  test("security fix: a shopper can't get a new speed-limit bucket by faking addresses", async () => {
    // Shopify's entry is the last before Cloudflare's; anything in front is the shopper's own text.
    expect(shopperAddress("1.1.1.1, 2.2.2.2, 203.0.113.7, 10.0.0.1", "10.0.0.1")).toBe("203.0.113.7");
    expect(shopperAddress("203.0.113.7", "10.0.0.1")).toBe("203.0.113.7"); // Cloudflare added nothing
    expect(shopperAddress("203.0.113.7", "203.0.113.7")).toBe("203.0.113.7"); // a direct call
    expect(shopperAddress(undefined, "10.0.0.1")).toBe("");
    const limiter = fakeLimiter(2);
    const e = env({ PROXY_RATE_LIMIT: limiter as unknown as RateLimit });
    let n = 0;
    const faked = (fake: string) =>
      call("/proxy/v1/ping", signedQuery({ extra: `n=${n++}` }), { headers: { "X-Forwarded-For": `${fake}, 203.0.113.7, 10.0.0.1`, "CF-Connecting-IP": "10.0.0.1" } }, e);
    expect((await faked("1.1.1.1")).status).toBe(200);
    expect((await faked("2.2.2.2")).status).toBe(200);
    expect((await faked("3.3.3.3")).status).toBe(429);
  });

  test("security fix: one signed request address can't be replayed without end", async () => {
    const limiter = fakeLimiter(2);
    const e = env({ PROXY_RATE_LIMIT: limiter as unknown as RateLimit });
    const q = signedQuery();
    const as = (ip: string) => call("/proxy/v1/ping", q, { headers: { "X-Forwarded-For": ip, "CF-Connecting-IP": ip } }, e);
    expect((await as("203.0.113.1")).status).toBe(200);
    expect((await as("203.0.113.2")).status).toBe(200);
    expect((await as("203.0.113.3")).status).toBe(429); // same signature, a third time
  });

  test("security fix: the check before add to cart has its own lower limit", async () => {
    const general = fakeLimiter(100);
    const cart = fakeLimiter(1);
    const e = env({ PROXY_RATE_LIMIT: general as unknown as RateLimit, PROXY_CART_LIMIT: cart as unknown as RateLimit });
    let n = 0;
    const post = (path: string) =>
      call(`/proxy/v1/${path}`, signedQuery({ extra: `n=${n++}` }), { method: "POST", body: "{}", headers: { "Content-Type": "application/json", "X-Forwarded-For": "203.0.113.7" } }, e);
    expect((await post("cart/check")).status).toBe(400); // counted, then refused as a bad request
    expect((await post("cart/check")).status).toBe(429);
    expect((await call("/proxy/v1/ping", signedQuery({ extra: "n=x" }), { headers: { "X-Forwarded-For": "203.0.113.7" } }, e)).status).toBe(200); // other addresses unaffected
    expect([...cart.keys.keys()]).toEqual([`${SHOP}|203.0.113.7`]);
  });

  test("logs say why, never the query (customer ID, signature)", async () => {
    const lines: string[] = [];
    vi.spyOn(console, "warn").mockImplementation((...a) => void lines.push(a.join(" ")));
    vi.spyOn(console, "log").mockImplementation((...a) => void lines.push(a.join(" ")));
    const q = signedQuery({ customer: "73019", secret: "wrong" });
    await call("/proxy/v1/ping", q);
    await call("/proxy/v1/ping", signedQuery({ customer: "73019" }));
    expect(lines.join("\n")).toContain("[proxy] refused (401): wrong signature");
    expect(lines.join("\n")).not.toMatch(/73019|signature=|logged_in_customer_id/);
  });
});
