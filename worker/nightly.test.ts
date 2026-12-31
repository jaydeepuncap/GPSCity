import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import type { Env, HonoEnv } from "./env";
import { openLocalDb, type LocalDb } from "./test-support/local-db";
import type { AdminGql } from "./matching/bulk";
import { getLiveImportId } from "./import/write";
import { installedStores, isNightlyHour, NIGHTLY_LAST_KEY, runNightly as runNight, type NightlyDeps } from "./nightly";

/** Most tests here have at most one store: its result. */
const runNightly = async (env: Env, d: NightlyDeps) => {
  const all = await runNight(env, d);
  expect(all).toHaveLength(1);
  return all[0];
};

// Local D1 + R2, a SIMULATED RAM API and a simulated Shopify. Fake key.
const KEY = "fake-ram-key-for-tests";

function feed(n: number, title = "Mount") {
  const products = Array.from({ length: n }, (_, i) => ({ handle: `P-${i}U`, title: `${title} ${i}`, tags: [], variants: [{ sku: `P-${i}U`, barcode: `b${i}`, price: "1", metafields: [] }] }));
  return JSON.stringify({ metadata: { generated_at: "2026-12-18T02:00:00-08:00", total_products: n }, products });
}
/** A simulated RAM: serves `file` (name + body) and records requests. */
function fakeRam(state: { name: string; body: string; status?: number; etag?: string }) {
  const seen: string[] = [];
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    seen.push(`${req.url} ${req.headers.get("If-None-Match") ?? ""}`.trim());
    if (state.status) return new Response("{}", { status: state.status });
    if (req.url.endsWith("/info")) return Response.json({ json: { filename: state.name, generated_at: "2026-12-18T02:05:11.000-08:00", size_bytes: state.body.length } });
    if (state.etag && req.headers.get("If-None-Match") === state.etag) return new Response(null, { status: 304 });
    return new Response(state.body, { headers: { ETag: state.etag ?? '"e1"', "Content-Length": String(new TextEncoder().encode(state.body).length) } });
  }) as typeof fetch;
  return { fetchFn, seen };
}
const fakeShopify: AdminGql = async <T>(query: string) =>
  (query.includes("bulkOperationRunQuery")
    ? { bulkOperationRunQuery: { bulkOperation: { id: "gid://shopify/BulkOperation/1", status: "CREATED" }, userErrors: [] } }
    : { bulkOperation: { id: "gid://shopify/BulkOperation/1", status: "RUNNING", errorCode: null, objectCount: "0", url: null, partialDataUrl: null } }) as T;

let local: LocalDb;
let env: Env;
beforeAll(async () => {
  local = await openLocalDb();
  env = { DB: local.db, RAM_FEEDS: local.feeds, RAM_API_KEY: KEY } as unknown as Env;
}, 60_000);
afterAll(async () => {
  await local?.close();
});
// P4: RAM's 10-a-minute count is shared in the database. These tests run many
// nights within seconds (with an instant fake sleep), so each starts with an
// empty count, as a real night does.
beforeEach(async () => {
  await local.db.prepare("DELETE FROM ram_api_calls").run();
});
// The local stand-in for Cloudflare's R2 can't take a stream of declared length
// (FixedLengthStream is Workers-only), so tests save the small file in one go.
const storeFile = async (bucket: R2Bucket, key: string, body: ReadableStream<Uint8Array>) => {
  await bucket.put(key, await new Response(body).arrayBuffer());
};
const deps = (fetchFn: typeof fetch) => ({ fetchFn, sleep: async () => {}, gqlFor: () => fakeShopify, storeFile });

describe("when the nightly job runs", () => {
  test("only at 2 AM in Los Angeles, winter and summer", () => {
    expect(isNightlyHour(new Date("2026-12-18T10:30:00Z"))).toBe(true); // PST: 02:30
    expect(isNightlyHour(new Date("2026-12-18T09:30:00Z"))).toBe(false); // PST: 01:30
    expect(isNightlyHour(new Date("2027-07-01T09:30:00Z"))).toBe(true); // PDT: 02:30
    expect(isNightlyHour(new Date("2027-07-01T10:30:00Z"))).toBe(false); // PDT: 03:30
  });
});

describe("nightly job (simulated RAM and Shopify)", () => {
  test("no API key: skipped and said so; nothing downloaded", async () => {
    const ram = fakeRam({ name: "F1.json", body: feed(30) });
    const r = await runNightly({ ...env, RAM_API_KEY: undefined } as Env, deps(ram.fetchFn));
    expect(r.ram).toEqual({ status: "no_key", message: "RAM's API key isn't set yet, so the nightly import was skipped. Use “Run import now” with an uploaded file." });
    expect(ram.seen).toEqual([]);
    expect(r.products.status).toBe("no_shop");
  });

  test("a new file is downloaded into storage and goes live; the key never reaches the database", async () => {
    const ram = fakeRam({ name: "RAM-Shopify-Feed_1.json", body: feed(30) });
    const r = await runNightly(env, deps(ram.fetchFn));
    expect(r.ram.status).toBe("live");
    expect(r.ram.message).toMatch(/^RAM's new file \(RAM-Shopify-Feed_1.json\) is live: 30 added/);
    expect(await getLiveImportId(local.db, "shopify")).toBe(r.ram.importId);
    const row = await local.db.prepare("SELECT source, started_by, file_name FROM feed_imports WHERE id = ?").bind(r.ram.importId).first();
    expect(row).toEqual({ source: "api", started_by: "schedule", file_name: "RAM-Shopify-Feed_1.json" });
    const files = await local.feeds.list({ prefix: "feeds/shopify/api/" });
    expect(files.objects).toHaveLength(1);
    const dump = JSON.stringify((await local.db.prepare("SELECT key, value_json FROM settings").all()).results) + JSON.stringify((await local.db.prepare("SELECT details_json FROM audit_log").all()).results);
    expect(dump).not.toContain(KEY);
  });

  test("the same file again is skipped after one cheap info call", async () => {
    const ram = fakeRam({ name: "RAM-Shopify-Feed_1.json", body: feed(30) });
    const r = await runNightly(env, deps(ram.fetchFn));
    expect(r.ram).toEqual({ status: "unchanged", message: "RAM's file (RAM-Shopify-Feed_1.json) hasn't changed since the last import." });
    expect(ram.seen).toEqual(["https://ram-feed.rammount.com/api/v1/feeds/shopify/info"]);
  });

  test("a new name but the same ETag (304) is skipped too", async () => {
    const ram = fakeRam({ name: "RAM-Shopify-Feed_2.json", body: feed(30), etag: '"e1"' });
    const r = await runNightly(env, deps(ram.fetchFn));
    expect(r.ram.status).toBe("unchanged");
    expect(ram.seen[1]).toBe('https://ram-feed.rammount.com/api/v1/feeds/shopify.json "e1"');
  });

  test("a cut-off download is rejected and yesterday's data stays live", async () => {
    const before = await getLiveImportId(local.db, "shopify");
    const ram = fakeRam({ name: "RAM-Shopify-Feed_3.json", body: feed(30, "Changed").slice(0, 400), etag: '"e3"' });
    const r = await runNightly(env, deps(ram.fetchFn));
    expect(r.ram.status).toBe("rejected");
    expect(r.ram.message).toMatch(/^RAM's new file \(RAM-Shopify-Feed_3.json\) was rejected: The file is incomplete/);
    expect(r.ram.message).toMatch(/Yesterday's data is still live\.$/);
    expect(await getLiveImportId(local.db, "shopify")).toBe(before);
  });

  test("RAM errors (bad key, server error) leave yesterday's data live, in plain English", async () => {
    const before = await getLiveImportId(local.db, "shopify");
    const bad = await runNightly(env, deps(fakeRam({ name: "x", body: "", status: 401 }).fetchFn));
    expect(bad.ram).toEqual({ status: "error", message: "RAM rejected the API key (missing or not valid). Check the RAM_API_KEY secret. Yesterday's data is still live." });
    const down = await runNightly(env, deps(fakeRam({ name: "x", body: "", status: 503 }).fetchFn));
    expect(down.ram.message).toBe("RAM's server had an error (HTTP 503). Yesterday's data is still live.");
    expect(await getLiveImportId(local.db, "shopify")).toBe(before);
  });

  test("with the app installed: starts the product re-check, then checks it the next night; result saved for Overview", async () => {
    await local.db.prepare("INSERT INTO shops (id, domain, access_token) VALUES ('1', 'gpscity-dev.myshopify.com', 'v1:test')").run();
    const ram = fakeRam({ name: "RAM-Shopify-Feed_1.json", body: feed(30) });
    const first = await runNightly(env, deps(ram.fetchFn));
    expect(first.products).toEqual({ status: "started", message: "A product re-check from Shopify was started." });
    const second = await runNightly(env, deps(ram.fetchFn));
    expect(second.products).toEqual({ status: "checked", message: "A product read from Shopify is still running." });
    const saved = await local.db.prepare("SELECT value_json FROM settings WHERE shop_id = '1' AND key = ?").bind(NIGHTLY_LAST_KEY).first<{ value_json: string }>();
    expect(JSON.parse(saved!.value_json).products.status).toBe("checked");
    expect(await local.db.prepare("SELECT count(*) n FROM audit_log WHERE action = 'nightly.run'").first()).toEqual({ n: 9 }); // 9 runs in this file
  });
});

describe("Overview shows last night's result", () => {
  test("a failed nightly import appears under Needs attention", async () => {
    const { Hono } = await import("hono");
    const { overviewRoutes } = await import("./routes/overview");
    await runNightly(env, deps(fakeRam({ name: "x", body: "", status: 401 }).fetchFn));
    const app = new Hono<HonoEnv>();
    app.use("*", async (c, next) => (c.set("shopId", "1"), next()));
    app.route("/api/overview", overviewRoutes as never);
    const r = (await (await app.request("/api/overview", {}, env)).json()) as { attention: Array<{ level: string; text: string }>; nightly: { ram: { status: string } } };
    expect(r.nightly.ram.status).toBe("error");
    expect(r.attention[0]).toEqual({
      level: "critical",
      text: "Last night's RAM import: RAM rejected the API key (missing or not valid). Check the RAM_API_KEY secret. Yesterday's data is still live.",
      screen: "imports",
    });
  });
});

describe("several stores", () => {
  const night = async (id: string) =>
    JSON.parse((await local.db.prepare("SELECT value_json FROM settings WHERE shop_id = ? AND key = ?").bind(id, NIGHTLY_LAST_KEY).first<{ value_json: string }>())!.value_json).products;
  const info = () => fakeRam({ name: "RAM-Shopify-Feed_1.json", body: feed(30) });
  beforeAll(async () => {
    for (const id of ["2", "3"]) await local.db.prepare("INSERT INTO shops (id, domain, access_token) VALUES (?, ?, 'v1:test')").bind(id, `store-${id}.myshopify.com`).run();
  });
  beforeEach(async () => {
    await local.db.prepare("DELETE FROM product_syncs").run();
    await local.db.prepare("DELETE FROM settings WHERE key = ?").bind(NIGHTLY_LAST_KEY).run();
  });

  test("one RAM update for all of them; a store that breaks is told so, and the others still get their turn", async () => {
    const ram = info();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await runNight(env, {
      ...deps(ram.fetchFn),
      gqlFor: (s) => (s.id === "2" ? ((async () => { throw new Error("made-up Shopify failure"); }) as AdminGql) : fakeShopify),
    });
    log.mockRestore();
    expect(ram.seen).toHaveLength(1);
    expect(r.map((x) => x.products.status)).toEqual(["started", "error", "started"]);
    expect([(await night("1")).status, (await night("2")).status, (await night("3")).status]).toEqual(["started", "error", "started"]);
    expect(await local.db.prepare("SELECT count(DISTINCT shop_id) n FROM audit_log WHERE action = 'nightly.run' AND shop_id IN ('1', '2', '3')").first()).toEqual({ n: 3 });
  });

  test("a night cut off during one store: it says so, and the stores that were skipped go first next time", async () => {
    const order = await installedStores(env);
    let begun = () => {};
    const started = new Promise<void>((r) => (begun = r));
    // This store's Shopify call never answers: the night ends there, as when Cloudflare stops it.
    void runNight(env, { ...deps(info().fetchFn), gqlFor: () => (() => (begun(), new Promise(() => {}))) as AdminGql });
    await started;
    expect(await night(order[0])).toEqual({ status: "error", message: "The product re-check started but didn't finish. It will be tried again on the next run." });
    expect(await installedStores(env)).toEqual([order[1], order[2], order[0]]);
  });

  test("a store that uninstalls while another is being read is left alone, and nothing is saved for it", async () => {
    const seen: string[] = [];
    const r = await runNight(env, {
      ...deps(info().fetchFn),
      gqlFor: (s) => {
        seen.push(s.id);
        return (async (q: string) => {
          if (s.id === "1") await local.db.prepare("UPDATE shops SET is_active = 0 WHERE id = '2'").run();
          return fakeShopify(q);
        }) as AdminGql;
      },
    });
    expect(seen).toEqual(["1", "3"]);
    expect(r).toHaveLength(2);
    expect((await local.db.prepare("SELECT shop_id FROM settings WHERE key = ? ORDER BY shop_id").bind(NIGHTLY_LAST_KEY).all()).results).toEqual([{ shop_id: "1" }, { shop_id: "3" }]);
  });

  test("Shopify access renewed while another store is being read is used", async () => {
    await local.db.prepare("UPDATE shops SET is_active = 1").run();
    const used: string[] = [];
    await runNight(env, {
      ...deps(info().fetchFn),
      gqlFor: (s) => {
        used.push(s.accessToken);
        return (async (q: string) => {
          if (s.id === "1") await local.db.prepare("UPDATE shops SET access_token = 'v1:renewed' WHERE id = '2'").run();
          return fakeShopify(q);
        }) as AdminGql;
      },
    });
    expect(used).toEqual(["v1:test", "v1:renewed", "v1:test"]);
  });

  test("the database refusing one store's result doesn't stop the next store", async () => {
    await local.db.prepare("UPDATE shops SET is_active = 1").run();
    await local.db.prepare("CREATE TRIGGER refuse_two BEFORE INSERT ON audit_log WHEN NEW.shop_id = '2' BEGIN SELECT RAISE(ABORT, 'made-up'); END").run();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await runNight(env, { ...deps(info().fetchFn) });
      expect(log.mock.calls.flat().join(" ")).toMatch(/\[nightly store\]/);
    } finally {
      log.mockRestore();
      await local.db.prepare("DROP TRIGGER refuse_two").run();
    }
    expect((await night("3")).status).toBe("started");
  });
});
