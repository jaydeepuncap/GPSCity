import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import type { Env } from "../env";
import { openLocalDb, type LocalDb } from "../test-support/local-db";
import { readFeed } from "../import/read-feed";
import { IMPORT_STOPPED, runImport } from "../import/run";
import { checkProductExport, EXPORT_FAILED, startProductExport, type AdminGql } from "../matching/bulk";
import { runNightly } from "../nightly";

// 10.5 (S5): when something breaks, staff see a plain sentence and the
// technical detail goes to the server log only. Every failure below carries a
// made-up "technical" text; it must reach the log and never a staff message.
// Made-up data only; fake keys.

const TECH = "D1_ERROR: SQLITE_CONSTRAINT xyz-technical-detail-123";
const KEY = "fake-ram-key-for-tests";
const SHOP = "gpscity-dev.myshopify.com";

let local: LocalDb;
let logged: string[];
beforeAll(async () => {
  local = await openLocalDb();
}, 60_000);
afterAll(async () => {
  await local?.close();
});
const spyLog = () => {
  logged = [];
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    logged.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
  });
};
afterEach(() => {
  vi.restoreAllMocks();
});

function feed(n: number): string {
  const products = Array.from({ length: n }, (_, i) => ({ handle: `T-${i}U`, title: `Test mount ${i}`, tags: [], variants: [{ sku: `T-${i}U`, barcode: `b${i}`, price: "1", metafields: [] }] }));
  return JSON.stringify({ metadata: { generated_at: "2026-12-18T02:00:00-08:00", total_products: n }, products });
}
const stream = (text: string) => new Response(text).body as ReadableStream<Uint8Array>;

/** The local database, except that its first big write (the products) breaks with a technical error. */
function dbThatBreaksOnce(db: D1Database): D1Database {
  let broken = false;
  return new Proxy(db, {
    get(target, key) {
      if (key === "batch") {
        return async (stmts: D1PreparedStatement[]) => {
          if (!broken && stmts.length > 2) {
            broken = true;
            throw new Error(TECH);
          }
          return target.batch(stmts);
        };
      }
      const value = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/** A made-up RAM that serves one file. */
function fakeRam(name: string, body: string) {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    if (req.url.endsWith("/info")) return Response.json({ json: { filename: name, generated_at: "2026-12-18T02:05:11.000-08:00", size_bytes: body.length } });
    return new Response(body, { headers: { ETag: '"e1"', "Content-Length": String(new TextEncoder().encode(body).length) } });
  }) as typeof fetch;
}
const storeFile = async (bucket: R2Bucket, key: string, body: ReadableStream<Uint8Array>) => {
  await bucket.put(key, await new Response(body).arrayBuffer());
};

describe("plain error messages for staff, detail in the server log (10.5)", () => {
  test("a damaged RAM file: plain problem with the product count; the parser's text only in the log", async () => {
    spyLog();
    const text = feed(3);
    const result = await readFeed(stream(text.slice(0, Math.floor(text.length * 0.6))), () => {});
    const shown = result.problems.join(" ");
    expect(shown).toMatch(/^The file is incomplete or not valid JSON \(it stopped after \d products\)\. Nothing was changed\./);
    expect(shown).not.toMatch(/Unexpected|position|token|parser/i);
    expect(logged.join("\n")).toMatch(/\[feed file\]/);
  });

  test("an import that breaks part-way: staff see one plain sentence; the technical error is in the log only", async () => {
    spyLog();
    const r = await runImport(dbThatBreaksOnce(local.db), stream(feed(30)), { feedType: "shopify", source: "file", startedBy: "test" });
    expect(r.status).toBe("failed");
    const row = await local.db.prepare("SELECT status, problems_json FROM feed_imports WHERE id = ?").bind(r.importId).first<{ status: string; problems_json: string }>();
    expect(row?.status).toBe("failed");
    expect(JSON.parse(row!.problems_json)).toEqual([IMPORT_STOPPED]);
    expect(row!.problems_json).not.toContain("xyz-technical-detail");
    expect(logged.join("\n")).toContain("xyz-technical-detail-123");
  });

  test("nightly: an import that breaks, and a product re-check that breaks, give plain messages for Overview", async () => {
    await local.db.prepare("INSERT INTO shops (id, domain, access_token) VALUES ('1', ?, 'v1:test')").bind(SHOP).run();
    const env = { DB: dbThatBreaksOnce(local.db), RAM_FEEDS: local.feeds, RAM_API_KEY: KEY, ALLOWED_SHOP_DOMAIN: SHOP } as unknown as Env;
    spyLog();
    const r = await runNightly(env, {
      fetchFn: fakeRam("RAM-Shopify-Feed_9.json", feed(30)),
      sleep: async () => {},
      storeFile,
      gqlFor: () => {
        throw new Error(`GraphQL Client: ${TECH}`);
      },
    });
    expect(r.ram).toMatchObject({
      status: "failed",
      message:
        "RAM's new file (RAM-Shopify-Feed_9.json) didn't finish importing. Yesterday's data is still live, and it will try again tomorrow night. If this keeps happening, tell your developer.",
    });
    expect(r.products).toEqual({ status: "error", message: "Products couldn't be re-checked tonight. They will be re-checked on the next run." });
    const saved = JSON.stringify(r);
    expect(saved).not.toContain("xyz-technical-detail");
    expect(logged.join("\n")).toMatch(/\[nightly products\].*xyz-technical-detail-123/);
  });

  test("nightly: an unexpected failure while saving RAM's file gives a plain message", async () => {
    const env = { DB: local.db, RAM_FEEDS: local.feeds, RAM_API_KEY: KEY, ALLOWED_SHOP_DOMAIN: "" } as unknown as Env;
    spyLog();
    const r = await runNightly(env, {
      fetchFn: fakeRam("RAM-Shopify-Feed_10.json", feed(30)),
      sleep: async () => {},
      storeFile: async () => {
        throw new Error(TECH);
      },
    });
    expect(r.ram).toEqual({
      status: "error",
      message: "The nightly RAM update didn't finish. Yesterday's data is still live, and it will try again tomorrow night. If this keeps happening, tell your developer.",
    });
    expect(logged.join("\n")).toMatch(/\[nightly import\].*xyz-technical-detail-123/);
  });

  test("Shopify's product export ends in failure: plain message saved; the status code only in the log", async () => {
    const gql: AdminGql = async <T>(query: string) =>
      (query.includes("bulkOperationRunQuery")
        ? { bulkOperationRunQuery: { bulkOperation: { id: "gid://shopify/BulkOperation/9", status: "CREATED" }, userErrors: [] } }
        : { bulkOperation: { id: "gid://shopify/BulkOperation/9", status: "FAILED", errorCode: "ACCESS_DENIED", objectCount: "0", url: null, partialDataUrl: null } }) as T;
    spyLog();
    const { syncId } = await startProductExport(local.db, gql, { startedBy: "staff-1" });
    const r = await checkProductExport(local.db, gql, syncId);
    expect(r).toEqual({ status: "failed", message: EXPORT_FAILED });
    const row = await local.db.prepare("SELECT error FROM product_syncs WHERE id = ?").bind(syncId).first<{ error: string }>();
    expect(row?.error).toBe(EXPORT_FAILED);
    expect(row?.error).not.toMatch(/FAILED|ACCESS_DENIED/);
    expect(logged.join("\n")).toMatch(/\[product export\].*FAILED \(ACCESS_DENIED\)/);
  });

  test("the export's result file can't be downloaded: same plain message; the HTTP code only in the log", async () => {
    const gql: AdminGql = async <T>(query: string) =>
      (query.includes("bulkOperationRunQuery")
        ? { bulkOperationRunQuery: { bulkOperation: { id: "gid://shopify/BulkOperation/10", status: "CREATED" }, userErrors: [] } }
        : { bulkOperation: { id: "gid://shopify/BulkOperation/10", status: "COMPLETED", errorCode: null, objectCount: "1", url: "https://storage.example/result.jsonl", partialDataUrl: null } }) as T;
    spyLog();
    const { syncId } = await startProductExport(local.db, gql, { startedBy: "staff-1" });
    const r = await checkProductExport(local.db, gql, syncId, (async () => new Response("gone", { status: 403 })) as typeof fetch);
    expect(r).toEqual({ status: "failed", message: EXPORT_FAILED });
    expect(r.message).not.toMatch(/HTTP|403/);
    expect(logged.join("\n")).toMatch(/\[product export\].*HTTP 403/);
  });
});
