import { Hono } from "hono";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import type { HonoEnv } from "../env";
import { addStore, openLocalDb, type LocalDb } from "../test-support/local-db";
import { createRamClient, d1RamLimiter } from "../ram/client";
import { settingsRoutes, testRamKey } from "./settings";

// P4: Settings → "Test key". RAM is SIMULATED (no network); the key is a fake test value.

const FAKE_KEY = "fake-ram-key-for-tests-0000";
const info = () =>
  Response.json({ feed_type: "shopify", json: { filename: "RAM-Shopify-Feed_20261218_020511.json", generated_at: "2026-12-18T02:05:11.000-08:00", format: "json", size_bytes: 1234 } });
function fakeRam(answer: () => Response | Promise<Response>) {
  const seen: Request[] = [];
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    seen.push(new Request(input, init));
    return answer();
  }) as typeof fetch;
  return { fetchFn, seen };
}

let local: LocalDb;
beforeAll(async () => {
  local = await openLocalDb();
  await addStore(local.db);
}, 60_000);
afterAll(async () => {
  await local?.close();
});
beforeEach(async () => {
  await local.db.prepare("DELETE FROM ram_api_calls").run();
});

describe("Test key: the four answers", () => {
  test("Working: RAM's latest file, and the key is sent only in X-API-Key", async () => {
    const ram = fakeRam(info);
    const r = await testRamKey(FAKE_KEY, d1RamLimiter(local.db), { fetchFn: ram.fetchFn });
    expect(r).toEqual({ result: "working", message: "RAM accepted the key.", latestFile: { name: "RAM-Shopify-Feed_20261218_020511.json", generatedAt: "2026-12-18T02:05:11.000-08:00" } });
    expect(ram.seen).toHaveLength(1);
    expect(ram.seen[0].url).toBe("https://ram-feed.rammount.com/api/v1/feeds/shopify/info");
    expect(ram.seen[0].headers.get("X-API-Key")).toBe(FAKE_KEY);
    expect(JSON.stringify(r)).not.toContain(FAKE_KEY);
  });

  test("Rejected: 401 (bad key) and 403 (key not allowed to read the feed)", async () => {
    const r401 = await testRamKey(FAKE_KEY, d1RamLimiter(local.db), { fetchFn: fakeRam(() => new Response("no", { status: 401 })).fetchFn });
    expect(r401).toEqual({ result: "rejected", message: "RAM rejected the key: it's missing or not valid." });
    const r403 = await testRamKey(FAKE_KEY, d1RamLimiter(local.db), { fetchFn: fakeRam(() => new Response("no", { status: 403 })).fetchFn });
    expect(r403.result).toBe("rejected");
  });

  test("Couldn't reach RAM: server error, 429 (no waiting), no file, network failure, timeout", async () => {
    const run = (answer: () => Response | Promise<Response>, timeoutMs?: number) => testRamKey(FAKE_KEY, d1RamLimiter(local.db), { fetchFn: fakeRam(answer).fetchFn, timeoutMs });
    expect(await run(() => new Response("x", { status: 503 }))).toEqual({ result: "unreachable", message: "Couldn't reach RAM: RAM's server had an error (HTTP 503)." });
    const ram429 = fakeRam(() => new Response("slow down", { status: 429, headers: { "Retry-After": "60" } }));
    const started = Date.now();
    expect((await testRamKey(FAKE_KEY, d1RamLimiter(local.db), { fetchFn: ram429.fetchFn })).result).toBe("unreachable");
    expect(ram429.seen).toHaveLength(1); // asked once, didn't wait for Retry-After
    expect(Date.now() - started).toBeLessThan(5_000);
    expect((await run(() => new Response("x", { status: 404 }))).message).toContain("has no Shopify file right now");
    expect(await run(() => Promise.reject(new TypeError("fetch failed")))).toEqual({ result: "unreachable", message: "Couldn't reach RAM: the connection failed." });
    const timeout = fakeRam(() => Promise.reject(Object.assign(new Error("timed out"), { name: "TimeoutError" })));
    expect((await testRamKey(FAKE_KEY, d1RamLimiter(local.db), { fetchFn: timeout.fetchFn })).message).toBe("Couldn't reach RAM: it didn't answer within 10 seconds.");
  });

  test("Not set: RAM isn't called", async () => {
    const ram = fakeRam(info);
    expect(await testRamKey(undefined, d1RamLimiter(local.db), { fetchFn: ram.fetchFn })).toEqual({ result: "not_set", message: "RAM's API key isn't set yet." });
    expect(await testRamKey("", d1RamLimiter(local.db), { fetchFn: ram.fetchFn })).toMatchObject({ result: "not_set" });
    expect(ram.seen).toHaveLength(0);
  });
});

describe("RAM's 10 requests a minute, shared", () => {
  test("the 11th call in a minute waits; a minute later there is room again", async () => {
    let t = 1_000_000;
    const lim = d1RamLimiter(local.db, () => t);
    for (let i = 0; i < 10; i++) expect(await lim.take()).toBe(0);
    const wait = await lim.take();
    expect(wait).toBeGreaterThan(59_000);
    expect(wait).toBeLessThanOrEqual(60_050);
    t += 60_001;
    expect(await lim.take()).toBe(0);
    // Old rows are cleared, so the table stays tiny.
    expect((await local.db.prepare("SELECT count(*) AS n FROM ram_api_calls").first<{ n: number }>())?.n).toBe(1);
  });

  test("Test key never waits: a full minute answers 'busy' without calling RAM", async () => {
    const lim = d1RamLimiter(local.db);
    for (let i = 0; i < 10; i++) await lim.take();
    const ram = fakeRam(info);
    const r = await testRamKey(FAKE_KEY, lim, { fetchFn: ram.fetchFn });
    expect(r.result).toBe("busy");
    expect(r.message).toMatch(/^RAM allows 10 requests a minute and they're used up\. Try again in \d+ seconds\.$/);
    expect(ram.seen).toHaveLength(0);
  });

  test("the nightly client waits for the shared count instead of going over it", async () => {
    let t = 2_000_000;
    const lim = d1RamLimiter(local.db, () => t);
    for (let i = 0; i < 10; i++) await lim.take(); // e.g. ten Test key presses
    const slept: number[] = [];
    const ram = fakeRam(info);
    const client = createRamClient({
      apiKey: FAKE_KEY,
      fetchFn: ram.fetchFn,
      now: () => t,
      limiter: lim,
      sleep: async (ms) => {
        slept.push(ms);
        t += ms;
      },
    });
    await client.info("shopify");
    expect(slept).toHaveLength(1);
    expect(slept[0]).toBeGreaterThan(59_000);
    expect(ram.seen).toHaveLength(1);
  });
});

describe("POST /api/settings/ram-key-test", () => {
  let app: Hono<HonoEnv>;
  beforeAll(() => {
    app = new Hono<HonoEnv>();
    app.use("*", async (c, next) => {
      c.set("staffUserId", "staff-42");
      c.set("shopId", "1");
      await next();
    });
    app.route("/api/settings", settingsRoutes);
  });
  const post = async (key: string | undefined) => {
    const r = await app.request("/api/settings/ram-key-test", { method: "POST" }, { DB: local.db, RAM_API_KEY: key } as unknown as HonoEnv["Bindings"]);
    return { status: r.status, text: await r.text() };
  };

  test("no key: 'Not set'; the outcome (never a key) goes in the activity log", async () => {
    const r = await post(undefined);
    expect(r.status).toBe(200);
    expect(JSON.parse(r.text)).toEqual({ result: "not_set", message: "RAM's API key isn't set yet." });
    const log = await local.db.prepare("SELECT actor, details_json FROM audit_log WHERE action = 'settings.ram_key_test' ORDER BY at DESC LIMIT 1").first<{ actor: string; details_json: string }>();
    expect(log).toEqual({ actor: "staff-42", details_json: '{"result":"not_set"}' });
  });

  test("a full minute: 'busy', and the key is never in the answer or the log", async () => {
    const lim = d1RamLimiter(local.db);
    for (let i = 0; i < 10; i++) await lim.take();
    const r = await post(FAKE_KEY);
    expect(JSON.parse(r.text).result).toBe("busy");
    expect(r.text).not.toContain(FAKE_KEY);
    const logs = await local.db.prepare("SELECT details_json FROM audit_log WHERE action = 'settings.ram_key_test'").all<{ details_json: string }>();
    expect(logs.results.every((l) => !l.details_json.includes(FAKE_KEY))).toBe(true);
  });
});
