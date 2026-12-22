import { createHmac } from "node:crypto";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { Env } from "../env";
import worker from "../index";
import { parseRawQuery, signedString } from "../lib/app-proxy";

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

function env(over: Partial<Env> = {}): Env {
  return { SHOPIFY_API_SECRET: SECRET, ALLOWED_SHOP_DOMAIN: SHOP, ...over } as unknown as Env;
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

afterEach(() => vi.restoreAllMocks());

describe("signed requests from GPS City's store", () => {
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
    const message = { error: "unauthorized", message: "This request didn't come through GPS City's store." };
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

  test("another store, or no store set up: refused", async () => {
    const other = await call("/proxy/v1/ping", signedQuery({ shop: "someone-else.myshopify.com" }));
    expect([other.status, other.json.message]).toEqual([403, "This app is only for GPS City's store."]);
    const none = await call("/proxy/v1/ping", signedQuery(), {}, env({ ALLOWED_SHOP_DOMAIN: "" }));
    expect(none.status).toBe(403);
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
    const from = (ip: string) => call("/proxy/v1/ping", signedQuery(), { headers: { "X-Forwarded-For": `${ip}, 10.0.0.1` } }, e);
    expect((await from("203.0.113.7")).status).toBe(200);
    expect((await from("203.0.113.7")).status).toBe(200);
    const third = await from("203.0.113.7");
    expect([third.status, third.headers.get("retry-after"), third.json.message]).toEqual([429, "60", "Too many requests. Please wait a moment and try again."]);
    expect((await from("198.51.100.4")).status).toBe(200); // another shopper
    expect([...limiter.keys.keys()]).toEqual([`${SHOP}|203.0.113.7`, `${SHOP}|198.51.100.4`]);
    // Unsigned requests never reach the limit (they're refused first).
    await call("/proxy/v1/ping", "", {}, e);
    expect(limiter.keys.size).toBe(2);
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
