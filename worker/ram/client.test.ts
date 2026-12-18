import { describe, expect, test } from "vitest";
import { createRamClient, RamApiError, retryAfterMs } from "./client";

// A SIMULATED RAM API (no network). The key below is a fake test value.
const KEY = "fake-ram-key-for-tests";

function fakeRam(responses: Array<(req: Request) => Response>) {
  const seen: Request[] = [];
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    seen.push(req);
    const next = responses[Math.min(seen.length - 1, responses.length - 1)];
    return next(req);
  }) as typeof fetch;
  return { fetchFn, seen };
}
const info = () => Response.json({ feed_type: "shopify", json: { filename: "RAM-Shopify-Feed_20261218_020511.json", generated_at: "2026-12-18T02:05:11.000-08:00", format: "json", feed_type: "shopify", size_bytes: 1234 }, xml: null });

describe("RAM API client", () => {
  test("info: reads file name, date and size; sends the key only in X-API-Key", async () => {
    const ram = fakeRam([info]);
    const c = createRamClient({ apiKey: KEY, fetchFn: ram.fetchFn, sleep: async () => {} });
    expect(await c.info("shopify")).toEqual({ filename: "RAM-Shopify-Feed_20261218_020511.json", generatedAt: "2026-12-18T02:05:11.000-08:00", sizeBytes: 1234 });
    expect(ram.seen[0].url).toBe("https://ram-feed.rammount.com/api/v1/feeds/shopify/info");
    expect(ram.seen[0].headers.get("X-API-Key")).toBe(KEY);
    expect(ram.seen[0].url).not.toContain(KEY);
  });

  test("download: streams the body; sends If-None-Match; 304 means not modified", async () => {
    const ram = fakeRam([() => new Response("{}", { headers: { ETag: '"abc"', "Content-Length": "2" } }), () => new Response(null, { status: 304 })]);
    const c = createRamClient({ apiKey: KEY, fetchFn: ram.fetchFn, sleep: async () => {} });
    const d = await c.download("shopify");
    expect(d.notModified).toBe(false);
    if (!d.notModified) {
      expect(await new Response(d.body).text()).toBe("{}");
      expect([d.etag, d.contentLength]).toEqual(['"abc"', 2]);
    }
    expect(await c.download("shopify", '"abc"')).toEqual({ notModified: true });
    expect(ram.seen[1].headers.get("If-None-Match")).toBe('"abc"');
  });

  test("429: waits for Retry-After, then retries", async () => {
    const waits: number[] = [];
    const ram = fakeRam([() => new Response("{}", { status: 429, headers: { "Retry-After": "7" } }), info]);
    const c = createRamClient({ apiKey: KEY, fetchFn: ram.fetchFn, sleep: async (ms) => void waits.push(ms) });
    await c.info("shopify");
    expect(waits).toEqual([7000]);
    expect(ram.seen).toHaveLength(2);
  });

  test("never more than 10 requests a minute", async () => {
    let t = 0;
    const waits: number[] = [];
    const ram = fakeRam([info]);
    const c = createRamClient({ apiKey: KEY, fetchFn: ram.fetchFn, now: () => t, sleep: async (ms) => { waits.push(ms); t += ms; } });
    for (let i = 0; i < 11; i++) await c.info("shopify");
    expect(waits).toHaveLength(1);
    expect(waits[0]).toBeGreaterThanOrEqual(60_000);
  });

  test("errors in plain English, without the key", async () => {
    const msg = async (status: number) => {
      const c = createRamClient({ apiKey: KEY, fetchFn: fakeRam([() => new Response("{}", { status })]).fetchFn, sleep: async () => {} });
      try {
        await c.info("shopify");
        return "no error";
      } catch (e) {
        expect(e).toBeInstanceOf(RamApiError);
        expect((e as Error).message).not.toContain(KEY);
        return (e as Error).message;
      }
    };
    expect(await msg(401)).toBe("RAM rejected the API key (missing or not valid). Check the RAM_API_KEY secret.");
    expect(await msg(403)).toBe("RAM's API key isn't allowed to read the Shopify feed.");
    expect(await msg(404)).toBe("RAM has no Shopify file available right now.");
    expect(await msg(500)).toBe("RAM's server had an error (HTTP 500).");
    expect(await msg(429)).toBe("RAM is limiting requests right now. The import will try again next night.");
  });

  test("Retry-After as seconds or as a date, capped at 2 minutes", () => {
    expect(retryAfterMs("5", 0)).toBe(5000);
    expect(retryAfterMs(new Date(30_000).toUTCString(), 0)).toBe(30_000);
    expect(retryAfterMs("9999", 0)).toBe(120_000);
    expect(retryAfterMs(null, 0)).toBe(60_000);
  });
});
