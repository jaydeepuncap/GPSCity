// Who gets in, and what Shopify's messages may change (security review M2 + S3):
// a store with the app installed sees and changes only its own records; any other
// is refused or ignored; and "erase my data" (shop/redact) removes the rest of the
// shop's records. Goes through the real sign-in check and the real webhook route
// (signature check included), on a local database with MADE-UP stores, staff and
// secret. https://shopify.dev/docs/apps/build/compliance/privacy-law-compliance
import { Hono } from "hono";
import { setAbstractFetchFunc } from "@shopify/shopify-api/runtime";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import type { Env, HonoEnv } from "../env";
import { runImport } from "../import/run";
import { sessionAuth } from "../middleware/session";
import { webhookRoutes } from "../routes/webhooks";
import { openLocalDb, type LocalDb } from "../test-support/local-db";

const GPS = "gpscity-test.myshopify.com";
const OTHER = "other-store.myshopify.com"; // has the app too
const NEVER = "never-installed.myshopify.com";
const SECRET = "made-up-secret-for-tests";
const KEY = "made-up-client-id";

let local: LocalDb;
let env: Env;
const fakeCtx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;

// --- A Shopify session token (HS256 JWT signed with the app secret), as App Bridge sends it.
const b64url = (b: ArrayBuffer | Uint8Array | string) =>
  Buffer.from(typeof b === "string" ? b : b instanceof Uint8Array ? b : new Uint8Array(b)).toString("base64url");
async function sessionToken(shop: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const body = b64url(JSON.stringify({ iss: `https://${shop}/admin`, dest: `https://${shop}`, aud: KEY, sub: "42", exp: now + 60, nbf: now - 5, iat: now - 5, jti: crypto.randomUUID(), sid: "s" }));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${header}.${body}`));
  return `${header}.${body}.${b64url(sig)}`;
}

// --- The admin API behind the real sign-in check.
const api = new Hono<HonoEnv>();
api.use("/api/*", sessionAuth);
api.get("/api/ping", (c) => c.json({ shop: c.get("shopDomain"), staff: c.get("staffUserId") }));
const signIn = async (shop: string, e: Partial<Env> = {}) =>
  api.request("/api/ping", { headers: { Authorization: `Bearer ${await sessionToken(shop)}` } }, { ...env, ...e }, fakeCtx);

// --- A Shopify webhook, signed like Shopify signs it.
const hooks = new Hono<HonoEnv>();
hooks.route("/webhooks", webhookRoutes);
async function webhook(shop: string, topic: string, body: unknown = {}, triggeredAt?: number) {
  const raw = JSON.stringify(body);
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const hmac = Buffer.from(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(raw))).toString("base64");
  return hooks.request(
    "/webhooks",
    {
      method: "POST",
      body: raw,
      headers: {
        "Content-Type": "application/json",
        "X-Shopify-Hmac-Sha256": hmac,
        "X-Shopify-Topic": topic,
        "X-Shopify-Shop-Domain": shop,
        "X-Shopify-API-Version": "2026-10",
        "X-Shopify-Webhook-Id": crypto.randomUUID(),
        "X-Shopify-Event-Id": crypto.randomUUID(),
        ...(triggeredAt ? { "X-Shopify-Triggered-At": new Date(triggeredAt).toISOString() } : {}),
      },
    },
    env,
    fakeCtx,
  );
}

const one = async <T>(sql: string, ...b: unknown[]) => (await local.db.prepare(sql).bind(...b).first<T>())!;
const all = async <T>(sql: string, ...b: unknown[]) => (await local.db.prepare(sql).bind(...b).all<T>()).results;
const count = async (table: string) => (await one<{ n: number }>(`SELECT count(*) AS n FROM ${table}`)).n;

beforeAll(async () => {
  local = await openLocalDb();
  env = {
    DB: local.db,
    RAM_FEEDS: local.feeds,
    SHOPIFY_API_KEY: KEY,
    SHOPIFY_API_SECRET: SECRET,
    SHOPIFY_APP_URL: "https://app.example.test",
    SHOPIFY_SCOPES: "read_products",
    SHOPIFY_API_VERSION: "2026-10",
  } as unknown as Env;

  // RAM data (a staff member started this RAM update).
  const products = [{ handle: "KIT-1", title: "Kit", tags: [], variants: [{ sku: "KIT-1", barcode: "bc-1", price: "1", metafields: [{ namespace: "ss_context", key: "solution_type", value: "Complete kits" }] }] }];
  const feed = JSON.stringify({ metadata: { generated_at: "2026-12-18T02:00:00-08:00", total_products: 1 }, products });
  await runImport(local.db, new Response(feed).body as ReadableStream<Uint8Array>, { feedType: "shopify", source: "file", startedBy: "staff-7" });

  // Both stores are installed with a fresh token, so sign-in needs no call to Shopify.
  const fresh = Date.now() + 24 * 3600_000;
  for (const [id, domain] of [["1", GPS], ["2", OTHER]]) {
    await local.db.prepare("INSERT INTO shops (id, domain, access_token, token_expires_at, scope, is_active) VALUES (?, ?, 'not-a-real-token', ?, 'read_products', 1)").bind(id, domain, fresh).run();
  }

  // The shop's other records that "erase my data" must deal with.
  // (The RAM update above wrote its own activity line; start the log from a known state.)
  await local.db.prepare("DELETE FROM audit_log").run();
  const s = (key: string, value: unknown, by: string) => local.db.prepare("INSERT OR REPLACE INTO settings (shop_id, key, value_json, updated_by, updated_at) VALUES ('1', ?, ?, ?, 1)").bind(key, JSON.stringify(value), by).run();
  await s("alert_email", "alerts@example.test", "staff-7");
  await s("nightly_last", { products: { message: "Store products re-checked" } }, "schedule");
  await s("matching_summary", { linked: 3 }, "system");
  await s("engine_settings", { maxResults: 3 }, "staff-7");
  await s("ranking", ["sold"], "system");
  const a = (id: string, actor: string, action: string, details: unknown) =>
    local.db.prepare("INSERT INTO audit_log (shop_id, id, actor, action, target, details_json, at) VALUES ('1', ?, ?, ?, 'KIT-1', ?, 1)").bind(id, actor, action, JSON.stringify(details)).run();
  await a("a1", "staff-7", "matching.manual_link", { ramSku: "KIT-1", reason: "same part" });
  await a("a2", "staff-7", "settings.save", { after: { alertEmail: "alerts@example.test" } });
  await a("a3", "schedule", "nightly.run", { products: { message: "Store products re-checked" } });
  await a("a4", "staff-7", "products.update", { reason: "box photo", changes: ["linked"], request: { reason: "box photo", fields: {}, link: { variantId: "gid://shopify/ProductVariant/9" } } });
  await a("a5", "staff-8", "correction.add", { field: "ballSize", value: "C", reason: "box photo" });
  await a("a6", "schedule", "import.live", { feedType: "shopify" });
  await local.db.prepare("INSERT INTO corrections (shop_id, id, sku, field, value_json, reason, created_by, created_at, undone_by, undone_at) VALUES ('1', 'c1', 'KIT-1', 'ballSize', '\"C\"', 'box photo', 'staff-7', 1, 'staff-8', 2)").run();
  await local.db.prepare("INSERT INTO webhook_events (id, shop_id, topic, status) VALUES ('w-orphan', NULL, 'products/update', 'processed')").run();
}, 60_000);
afterAll(async () => {
  await local?.close();
});

describe("signing in (M2)", () => {
  test("every store with the app installed gets in, as itself", async () => {
    for (const shop of [GPS, OTHER]) {
      const r = await signIn(shop);
      expect(r.status).toBe(200);
      expect(await r.json()).toEqual({ shop, staff: "42" });
    }
  });

  test("a store Shopify gives no access to (it can't install the app) stays out, and nothing is stored for it", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const calls: string[] = [];
    setAbstractFetchFunc((async (input: RequestInfo | URL) => {
      calls.push(new Request(input).url);
      return Response.json({ error: "invalid_client" }, { status: 401 });
    }) as typeof fetch);
    const before = await count("shops");
    const r = await signIn(NEVER);
    setAbstractFetchFunc(fetch);
    vi.restoreAllMocks();
    expect(calls).toEqual([`https://${NEVER}/admin/oauth/access_token`]);
    expect([r.status, await r.json()]).toEqual([500, { error: "install_failed", message: "Installation failed." }]);
    expect(await count("shops")).toBe(before);
  });

  test("a token signed with the wrong secret is still refused first (401), as before", async () => {
    const r = await api.request("/api/ping", { headers: { Authorization: `Bearer ${await sessionToken(GPS)}` } }, { ...env, SHOPIFY_API_SECRET: "other" }, fakeCtx);
    expect(r.status).toBe(401);
  });
});

describe("webhooks (M2)", () => {
  test("from a store without the app: acknowledged and ignored, nothing is changed or recorded", async () => {
    for (const topic of ["shop/redact", "app/uninstalled", "products/update"]) expect((await webhook(NEVER, topic, { shop_domain: NEVER, id: 1 })).status).toBe(200);
    expect(await count("shops WHERE is_active = 1")).toBe(2);
    expect(await count("settings WHERE key = 'alert_email'")).toBe(1);
    expect(await count("audit_log")).toBe(6);
    expect(await one("SELECT created_by FROM corrections")).toEqual({ created_by: "staff-7" });
    expect(await count("webhook_events")).toBe(1); // only the old orphan; the ignored deliveries aren't recorded
  });

  test("the store named INSIDE a message is never used: only the store Shopify says sent it", async () => {
    expect((await webhook(NEVER, "shop/redact", { shop_domain: GPS, shop_id: 1 })).status).toBe(200);
    expect(await count("shops")).toBe(2);
    expect(await count("audit_log")).toBe(6);
  });

  test("an old uninstall message that arrives after the store installed the app again changes nothing; a new one works", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const now = Date.now();
    const active = async () => (await one<{ is_active: number }>("SELECT is_active FROM shops WHERE domain = ?", OTHER)).is_active;
    const connect = (refresh: string | null) =>
      local.db.prepare("UPDATE shops SET is_active = 1, access_token = 'not-a-real-token', refresh_token = ?, updated_at = ? WHERE domain = ?").bind(refresh, now, OTHER).run();
    await connect("made-up-refresh");
    await webhook(OTHER, "app/uninstalled", {}, now - 3600_000);
    expect(await active()).toBe(1);
    await webhook(OTHER, "app/uninstalled", {}, now + 1000);
    expect(await active()).toBe(0);
    // Shopify had already refused its access (cleared after it left): really gone.
    await connect(null);
    await webhook(OTHER, "app/uninstalled", {}, now - 3600_000);
    expect(await active()).toBe(0);
    await connect("made-up-refresh");
    vi.restoreAllMocks();
  });

  test("another store's uninstall switches off only that store", async () => {
    expect((await webhook(OTHER, "app/uninstalled")).status).toBe(200);
    expect(await all("SELECT domain, is_active FROM shops ORDER BY id")).toEqual([{ domain: GPS, is_active: 1 }, { domain: OTHER, is_active: 0 }]);
    await local.db.prepare("DELETE FROM webhook_events WHERE shop_id = '2'").run(); // the tests below count GPS City's
  });

  test("a wrong signature is still refused first (401)", async () => {
    const r = await hooks.request("/webhooks", { method: "POST", body: "{}", headers: { "X-Shopify-Hmac-Sha256": "bad", "X-Shopify-Topic": "shop/redact", "X-Shopify-Shop-Domain": GPS, "X-Shopify-API-Version": "2026-10", "X-Shopify-Webhook-Id": "x" } }, env, fakeCtx);
    expect(r.status).toBe(401);
  });
});

describe("'erase my data' from GPS City's store (S3)", () => {
  test("removes the shop's records, removes staff IDs, keeps RAM's data and the staff reasons", async () => {
    expect((await webhook(GPS, "shop/redact", { shop_domain: GPS })).status).toBe(200);

    // The store itself and leftover webhook records.
    expect(await all("SELECT domain FROM shops")).toEqual([{ domain: OTHER }]);
    expect(await count("webhook_events")).toBe(0);

    // Settings: the alert email and status notes go; Builder settings stay without staff IDs.
    expect(await all("SELECT key, updated_by FROM settings WHERE key IN ('alert_email', 'nightly_last', 'matching_summary', 'engine_settings', 'ranking') ORDER BY key")).toEqual([
      { key: "engine_settings", updated_by: "removed" },
      { key: "ranking", updated_by: "system" },
    ]);

    // Activity log: entries with the shop's data go; RAM entries stay, no staff IDs, no picked GPS City product.
    const log = await all<{ id: string; actor: string; action: string; details_json: string }>("SELECT id, actor, action, details_json FROM audit_log ORDER BY id");
    expect(log.map((l) => [l.id, l.actor, l.action])).toEqual([
      ["a4", "removed", "products.update"],
      ["a5", "removed", "correction.add"],
      ["a6", "schedule", "import.live"],
    ]);
    const a4 = JSON.parse(log[0].details_json);
    expect(a4.request.link).toBeUndefined();
    expect(a4.reason).toBe("box photo");
    expect(JSON.stringify(log)).not.toMatch(/staff-|alerts@|ProductVariant/);

    // Staff corrections to RAM's data stay with their reasons (Nil's choice), without staff IDs.
    expect(await all("SELECT sku, reason, created_by, undone_by FROM corrections")).toEqual([{ sku: "KIT-1", reason: "box photo", created_by: "removed", undone_by: "removed" }]);

    // Who started a RAM update, and RAM's own data.
    expect(await all("SELECT DISTINCT started_by FROM feed_imports")).toEqual([{ started_by: "removed" }]);
    expect(await count("ram_products")).toBe(1);
    expect(await count("import_products")).toBe(1);
    expect((await local.db.prepare("PRAGMA foreign_key_check").all()).results).toEqual([]);
  });

  test("a second delivery of the same request does nothing more", async () => {
    expect((await webhook(GPS, "shop/redact", { shop_domain: GPS })).status).toBe(200);
    expect(await count("audit_log")).toBe(3);
    expect(await count("corrections")).toBe(1);
  });
});
