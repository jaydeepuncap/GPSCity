// 10.3 (security review S2): renewing Shopify access, following Shopify's rules
// for refresh-token rotation
// (https://shopify.dev/docs/apps/build/authentication-authorization/access-tokens).
// A PRETEND Shopify stands in at the Shopify library's web-request layer, so the
// real renewal code runs end to end. Made-up store, codes and secret; no real
// store is contacted.
import { setAbstractFetchFunc } from "@shopify/shopify-api/runtime";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { ensureInstalled } from "../auth";
import type { Env } from "../env";
import { makeAdminGql } from "../matching/bulk";
import { openLocalDb, type LocalDb } from "../test-support/local-db";
import { getDb } from "./db";
import type { ShopRow } from "./schema";
import { decryptToken, encryptToken } from "./token-crypto";
import { getValidOfflineSession, tokenLockKey, tokenStatus, TokenExpiredError } from "./tokens";
import { handleWebhook } from "./webhook-handlers";

const SHOP = "gpscity-test.myshopify.com";
const SECRET = "made-up-secret-for-tests";
const KEY = "made-up-client-id";
const QUERY = "query { shop { name } }";

// ---------- The pretend Shopify ----------
// Shopify's rotation rules, simplified: each refresh issues a new pair and
// retires the previous access token; a refresh token stays usable until a
// NEWER one is presented; Token Exchange retires every other pair.
const fake = {
  gen: 0,
  access: "A0",
  usableRefresh: new Map<string, number>(), // refresh token → generation
  refreshCalls: 0,
  exchangeCalls: 0,
  presented: [] as string[],
  failNext: [] as Array<number | "network">,
  final: false,
  refreshDelayMs: 0,
  reset() {
    this.gen = 0;
    this.access = "A0";
    this.usableRefresh = new Map([["R0", 0]]);
    this.refreshCalls = 0;
    this.exchangeCalls = 0;
    this.presented = [];
    this.failNext = [];
    this.final = false;
    this.refreshDelayMs = 0;
  },
  issue() {
    this.gen += 1;
    this.access = `A${this.gen}`;
    this.usableRefresh.set(`R${this.gen}`, this.gen);
    return { access_token: this.access, scope: "read_products", expires_in: 3600, refresh_token: `R${this.gen}`, refresh_token_expires_in: 7_776_000 };
  },
};
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

async function pretendShopify(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const req = new Request(input, init);
  const url = new URL(req.url);
  if (url.host !== SHOP) throw new Error(`unexpected host ${url.host}`);
  if (url.pathname === "/admin/oauth/access_token") {
    const body = (await req.json()) as Record<string, string>;
    if (body.grant_type === "refresh_token") {
      fake.refreshCalls += 1;
      fake.presented.push(body.refresh_token);
      if (fake.refreshDelayMs) await new Promise((r) => setTimeout(r, fake.refreshDelayMs));
      const fail = fake.failNext.shift();
      if (fail === "network") throw new TypeError("fetch failed");
      if (fail) return json(fail, { errors: "busy" });
      const g = fake.usableRefresh.get(body.refresh_token);
      if (fake.final || g === undefined) return json(401, { error: "invalid_request", error_description: "This request requires an active refresh_token" });
      for (const [t, tg] of fake.usableRefresh) if (tg < g) fake.usableRefresh.delete(t); // presenting a newer one retires older ones
      return json(200, fake.issue());
    }
    // Token Exchange: retires every other pair.
    fake.exchangeCalls += 1;
    fake.usableRefresh.clear();
    fake.final = false;
    return json(200, fake.issue());
  }
  if (url.pathname.endsWith("/graphql.json")) {
    if (req.headers.get("X-Shopify-Access-Token") !== fake.access) return json(401, { errors: "[API] Invalid API key or access token (unrecognized login or wrong password)" });
    if ((await req.text()).includes("ShopInfo")) {
      await new Promise((r) => setTimeout(r, 1000)); // long enough for a second request to look again (every 400 ms)
      return json(req.headers.get("X-Shopify-Access-Token") === fake.access ? 200 : 401, { data: { shop: { id: "gid://shopify/Shop/1", name: "Test store" } } });
    }
    return json(200, { data: { shop: { name: "Test store" } } });
  }
  throw new Error(`unexpected path ${url.pathname}`);
}

// ---------- Set-up ----------
let local: LocalDb;
let env: Env;
const noSleep = { sleep: async () => {} };

/** The store row as a job would hold it at its start. */
const shopRow = async () => (await getDb(env).query.shops.findFirst()) as ShopRow;
/** Store the given pair; expiresInMs < 0 = the access token has run out. */
async function store(access: string, refresh: string | null, expiresInMs: number) {
  await local.db
    .prepare("UPDATE shops SET access_token = ?, refresh_token = ?, token_expires_at = ?, refresh_token_expires_at = ?, is_active = 1")
    .bind(await encryptToken(env, access), refresh ? await encryptToken(env, refresh) : null, Date.now() + expiresInMs, refresh ? Date.now() + 86_400_000 : null)
    .run();
}
const stored = async () => {
  const r = await shopRow();
  return { access: await decryptToken(env, r.accessToken), refresh: await decryptToken(env, r.refreshToken) };
};

// A Shopify session token (HS256 JWT signed with the app secret), as App Bridge sends it.
async function sessionToken(): Promise<string> {
  const b64 = (b: ArrayBuffer | string) => Buffer.from(typeof b === "string" ? b : new Uint8Array(b)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const head = b64(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const body = b64(JSON.stringify({ iss: `https://${SHOP}/admin`, dest: `https://${SHOP}`, aud: KEY, sub: "42", exp: now + 60, nbf: now - 5, iat: now - 5, jti: crypto.randomUUID(), sid: "s" }));
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return `${head}.${body}.${b64(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(`${head}.${body}`)))}`;
}

beforeAll(async () => {
  local = await openLocalDb();
  env = {
    DB: local.db,
    SHOPIFY_API_KEY: KEY,
    SHOPIFY_API_SECRET: SECRET,
    SHOPIFY_APP_URL: "https://app.example.test",
    SHOPIFY_SCOPES: "read_products",
    SHOPIFY_API_VERSION: "2026-10",
    TOKEN_ENC_KEY: "made-up-encryption-key-for-tests",
  } as unknown as Env;
  await local.db.prepare("INSERT INTO shops (id, domain, access_token, scope, is_active) VALUES ('1', ?, 'x', 'read_products', 1)").bind(SHOP).run();
  setAbstractFetchFunc(pretendShopify as typeof fetch);
}, 60_000);
afterAll(async () => {
  setAbstractFetchFunc(fetch);
  await local?.close();
});
beforeEach(async () => {
  fake.reset();
  await store("A0", "R0", -60_000); // access ran out a minute ago; refresh code R0 is good
  await local.db.prepare("DELETE FROM settings WHERE key LIKE 'token_lock:%'").run();
});

// ---------- Tests ----------
describe("renewing within one job", () => {
  test("a job whose access ran out makes 5 calls: ONE renewal, every call works", async () => {
    const gql = makeAdminGql(env, await shopRow());
    for (let i = 0; i < 5; i++) expect(await gql(QUERY)).toEqual({ shop: { name: "Test store" } });
    expect(fake.refreshCalls).toBe(1);
    expect(await stored()).toEqual({ access: "A1", refresh: "R1" });
  });

  test("a second job started with the OLD copy of the store record doesn't renew again", async () => {
    const old = await shopRow();
    await makeAdminGql(env, old)(QUERY);
    expect(await makeAdminGql(env, old)(QUERY)).toEqual({ shop: { name: "Test store" } });
    expect(fake.refreshCalls).toBe(1);
  });
});

describe("one renewal at a time", () => {
  test("two jobs at the same moment: ONE renewal, both work", async () => {
    fake.refreshDelayMs = 300;
    const [a, b] = await Promise.all([makeAdminGql(env, await shopRow())(QUERY), makeAdminGql(env, await shopRow())(QUERY)]);
    expect([a, b]).toEqual([{ shop: { name: "Test store" } }, { shop: { name: "Test store" } }]);
    expect(fake.refreshCalls).toBe(1);
    expect(await local.db.prepare("SELECT count(*) AS n FROM settings WHERE key = ?").bind(tokenLockKey(SHOP)).first()).toEqual({ n: 0 }); // marker released
  });

  test("a staff member opening the app during a renewal waits and uses the renewed access (no second new pass)", async () => {
    fake.refreshDelayMs = 300;
    const job = makeAdminGql(env, await shopRow())(QUERY);
    await new Promise((r) => setTimeout(r, 50)); // the job has taken the marker
    const row = await ensureInstalled(env, SHOP, await sessionToken());
    expect(await job).toEqual({ shop: { name: "Test store" } });
    expect(fake.exchangeCalls).toBe(0);
    expect(fake.refreshCalls).toBe(1);
    expect(await decryptToken(env, row.accessToken)).toBe("A1");
  });

  test("a marker left by a renewal that hung (over 30 s old) is taken over", async () => {
    await local.db.prepare("INSERT INTO settings (key, value_json, updated_by, updated_at) VALUES (?, '\"someone\"', 'system', ?)").bind(tokenLockKey(SHOP), Date.now() - 31_000).run();
    expect(await makeAdminGql(env, await shopRow())(QUERY)).toEqual({ shop: { name: "Test store" } });
    expect(fake.refreshCalls).toBe(1);
  });

  test("a marker that stays taken: a plain 'try again' message after waiting, and no renewal", async () => {
    await local.db.prepare("INSERT INTO settings (key, value_json, updated_by, updated_at) VALUES (?, '\"someone\"', 'system', ?)").bind(tokenLockKey(SHOP), Date.now()).run();
    let t = Date.now();
    const clock = { now: () => t, sleep: async (ms: number) => void (t += ms) }; // pretend time, so the test doesn't wait 15 s
    await expect(getValidOfflineSession(env, await shopRow(), clock)).rejects.toThrow("Shopify access is being renewed by another request. Try again in a moment.");
    expect(fake.refreshCalls).toBe(0);
  });
});

describe("Shopify's answers", () => {
  test("access that looked valid but was rejected: renewed once, the call retried once, then it works", async () => {
    fake.access = "A0-retired-elsewhere";
    await store("A0", "R0", 3_600_000); // looks fresh for an hour
    expect(await makeAdminGql(env, await shopRow())(QUERY)).toEqual({ shop: { name: "Test store" } });
    expect(fake.refreshCalls).toBe(1);
  });

  test("a network hiccup and a 'busy' reply: retried with the SAME refresh code, then it works", async () => {
    fake.failNext = ["network", 503];
    expect(await makeAdminGql(env, await shopRow(), noSleep)(QUERY)).toEqual({ shop: { name: "Test store" } });
    expect(fake.presented).toEqual(["R0", "R0", "R0"]);
    expect(await stored()).toEqual({ access: "A1", refresh: "R1" });
  });

  test("still failing after 3 tries: the error is passed on and the stored pair is kept for next time", async () => {
    fake.failNext = [503, 503, 503];
    await expect(makeAdminGql(env, await shopRow(), noSleep)(QUERY)).rejects.toThrow();
    expect(fake.refreshCalls).toBe(3);
    expect(await stored()).toEqual({ access: "A0", refresh: "R0" });
  });

  test("'finished for good' (401): pair cleared, 'open the app' error, Settings no longer says it renews; opening the app reconnects", async () => {
    fake.final = true;
    await expect(makeAdminGql(env, await shopRow(), noSleep)(QUERY)).rejects.toBeInstanceOf(TokenExpiredError);
    expect(fake.refreshCalls).toBe(1); // final: not retried
    const status = tokenStatus(await shopRow());
    expect(status).toMatchObject({ fresh: false, refreshable: false });
    // A staff member opens the app: a new pass by Token Exchange, and jobs work again.
    const row = await ensureInstalled(env, SHOP, await sessionToken());
    expect(fake.exchangeCalls).toBe(1);
    expect(tokenStatus(row)).toMatchObject({ fresh: true, refreshable: true });
    expect(await makeAdminGql(env, row)(QUERY)).toEqual({ shop: { name: "Test store" } });
  });

  test("a new store's first open sends two requests at once: connected once, both get in, the saved access works", async () => {
    await local.db.prepare("DELETE FROM shops").run();
    const [a, b] = await Promise.all([ensureInstalled(env, SHOP, await sessionToken()), ensureInstalled(env, SHOP, await sessionToken())]);
    expect(fake.exchangeCalls).toBe(1);
    expect([a.id, b.id]).toEqual(["1", "1"]);
    expect(await stored()).toEqual({ access: "A1", refresh: "R1" });
    expect(await makeAdminGql(env, b)(QUERY)).toEqual({ shop: { name: "Test store" } });
  });

  test("an uninstalled store still says 'open the app' straight away, without asking Shopify", async () => {
    await local.db.prepare("UPDATE shops SET is_active = 0").run();
    await expect(getValidOfflineSession(env, await shopRow())).rejects.toBeInstanceOf(TokenExpiredError);
    expect(fake.refreshCalls).toBe(0);
  });
});

describe("'erase my data'", () => {
  test("also removes a renewal marker", async () => {
    await local.db.prepare("INSERT INTO settings (key, value_json, updated_by, updated_at) VALUES (?, '\"someone\"', 'system', ?)").bind(tokenLockKey(SHOP), Date.now()).run();
    await handleWebhook(getDb(env), "SHOP_REDACT", await shopRow());
    expect(await local.db.prepare("SELECT count(*) AS n FROM settings WHERE key LIKE 'token_lock:%'").first()).toEqual({ n: 0 });
  });
});
