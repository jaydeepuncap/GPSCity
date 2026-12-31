// Test helper: TWO made-up stores in one database, reached only through the
// app's real front doors (staff sign-in, Shopify webhooks, the storefront), so
// these tests keep working while the code behind the doors changes.
//
//  - Both stores sell the same RAM products, but every name, staff ID and
//    reason starts with ALPHA/alpha or BRAVO/bravo: one store's word in the
//    other store's answer is a leak.
//  - Shopify is a pretend one, on this computer. It knows each store by its own
//    access token and knows nothing about the other store's products or reads,
//    like the real one.
//  - TWO_STORES_SEPARATE=1 gives each store its own database and memory. The
//    checks of two-stores.test.ts must then ALL hold: it proves that a check
//    fails because the stores are mixed, not because it can never hold.
// Used by automated tests only; never shipped in the Worker.

import { clearStoreIdCache } from "../lib/store";
import { createHmac } from "node:crypto";
import { setAbstractFetchFunc } from "@shopify/shopify-api/runtime";
import { expect, vi } from "vitest";
import type { Env } from "../env";
import worker from "../index";
import { clearEngineCache } from "../builder/engine-data";
import { clearPartSearchCache } from "../builder/part-search-data";
import { clearFactsCache } from "../builder/question-facts-data";
import { clearQuestionFlowCache } from "../builder/question-flow-store";
import { runImport } from "../import/run";
import { parseRawQuery, signedString } from "../lib/app-proxy";
import { encryptToken } from "../lib/token-crypto";
import { openLocalDb, type LocalDb } from "./local-db";

const SECRET = "made-up-secret-for-tests";
const KEY = "made-up-client-id";
const APP = "https://app.example.test";

export interface PretendProduct {
  n: number;
  mpn: string;
}
export interface Store {
  id: string;
  /** "alpha" or "bravo": in everything this store owns */
  mark: string;
  domain: string;
  staff: string;
  token: string;
  /** What this store sells (Shopify IDs are never the same in two stores). */
  products: PretendProduct[];
}
export const ALPHA: Store = {
  id: "1001",
  mark: "alpha",
  domain: "alpha-made-up.myshopify.com",
  staff: "alpha-staff-1",
  token: "made-up-token-alpha",
  products: [{ n: 101, mpn: "KIT-1" }, { n: 102, mpn: "KIT-2" }, { n: 103, mpn: "LATE-KIT" }, { n: 104, mpn: "KIT-5" }, { n: 105, mpn: "KIT-7" }, { n: 106, mpn: "KIT-8" }, { n: 107, mpn: "HOLDER-1" }, { n: 108, mpn: "ARM-1" }, { n: 109, mpn: "BASE-1" }, { n: 110, mpn: "ARM-2" }],
};
export const BRAVO: Store = {
  id: "2002",
  mark: "bravo",
  domain: "bravo-made-up.myshopify.com",
  staff: "bravo-staff-1",
  token: "made-up-token-bravo",
  products: [{ n: 201, mpn: "KIT-1" }, { n: 202, mpn: "KIT-3" }, { n: 203, mpn: "LATE-KIT" }, { n: 204, mpn: "KIT-6" }, { n: 205, mpn: "KIT-9" }, { n: 206, mpn: "KIT-10" }, { n: 207, mpn: "HOLDER-1" }, { n: 208, mpn: "ARM-1" }, { n: 209, mpn: "BASE-1" }],
};
/** A third store that hasn't installed the app. */
export const STRANGER: Store = { id: "3003", mark: "stranger", domain: "stranger-made-up.myshopify.com", staff: "stranger-staff-1", token: "made-up-token-stranger", products: [] };
const STORES = [ALPHA, BRAVO, STRANGER];

export const variantId = (n: number) => `gid://shopify/ProductVariant/${n}`;
const productId = (n: number) => `gid://shopify/Product/${n}`;

/** In Shopify, but the app hasn't heard of it yet. */
export const NEW_PRODUCT: Record<string, PretendProduct> = { alpha: { n: 150, mpn: "KIT-4" }, bravo: { n: 250, mpn: "KIT-4" } };

/** RAM's made-up file: the same for both stores. LATE-KIT isn't in it yet: both stores have a product without a match. */
const mf = (key: string, value: unknown) => ({ namespace: key.startsWith("@") ? "variant_attrs" : "ss_context", key: key.replace("@", ""), value });
const kit = (n: number, model: string) => ({
  handle: `KIT-${n}`,
  title: `Kit ${n}`,
  tags: [],
  variants: [
    {
      sku: `KIT-${n}`,
      barcode: String(500 + n),
      price: "1",
      metafields: [mf("solution_type", "Complete kits"), mf("device_make_model", `Phone>Acme>${model}`), mf("vehicle", "Car & Truck>Windshield"), mf("mount_function", "Suction Cup")],
    },
  ],
});
// Each store sells more than 3 kits, or the Builder would show them without asking anything.
const ball = (length?: string) => mf("@ball_and_arm", length ? { ball_size: "B", socket_arm_length: length } : { ball_size: "B" });
const ramProduct = (sku: string, n: number, metafields: unknown[]) => ({ handle: sku, title: sku, tags: [], variants: [{ sku, barcode: String(700 + n), price: "1", metafields }] });
const PHONE_13 = [mf("device_make_model", "Phone>Acme>Phone 13")];
const SUCTION = [mf("vehicle", "Car & Truck>Windshield"), mf("mount_function", "Suction Cup")];
const RAM_PRODUCTS = [
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => kit(n, n <= 3 ? "Phone 11" : "Phone 12")),
  // Sold only as their parts. Both stores sell the parts of KIT-P1; only Alpha sells the longer arm of KIT-P2.
  ramProduct("KIT-P1", 1, [mf("solution_type", "Complete kits"), ...PHONE_13, ...SUCTION, mf("components", { "HOLDER-1": 1, "ARM-1": 2, "BASE-1": 3 })]),
  ramProduct("KIT-P2", 2, [mf("solution_type", "Complete kits"), ...PHONE_13, ...SUCTION, mf("components", { "HOLDER-1": 1, "ARM-2": 2, "BASE-1": 3 })]),
  ramProduct("HOLDER-1", 3, [mf("solution_type", "Holders"), ...PHONE_13, ball()]),
  ramProduct("ARM-1", 4, [mf("solution_type", "Components"), mf("part_type", "Socket Arm"), ball("Short")]),
  ramProduct("ARM-2", 5, [mf("solution_type", "Components"), mf("part_type", "Socket Arm"), ball("Long")]),
  ramProduct("BASE-1", 6, [mf("solution_type", "Components"), mf("part_type", "Base"), ball(), ...SUCTION]),
];
const feedText = (products: unknown[], day: number) => JSON.stringify({ metadata: { generated_at: `2026-12-${day}T02:00:00-08:00`, total_products: products.length }, products });
/** RAM's next file: KIT-1, which both stores sell, is gone, and LATE-KIT is new. */
export const NEXT_RAM_FILE = feedText([...RAM_PRODUCTS.slice(1), ramProduct("LATE-KIT", 7, [mf("solution_type", "Complete kits"), mf("device_make_model", "Phone>Acme>Phone 12"), ...SUCTION])], 19);

/** Tables with RAM's own data, common to every store. Everything else belongs to a store. */
const SHARED_TABLES = new Set(["feed_imports", "import_products", "ram_products", "ram_product_versions", "ram_api_calls"]);
const isShared = (t: string) => SHARED_TABLES.has(t) || t.startsWith("ram_version_") || t.startsWith("sqlite_") || t.startsWith("_cf_") || t.startsWith("d1_");

export interface Answer {
  status: number;
  text: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  json: any;
}
type Call = { body?: unknown; method?: string };
type Rows = Array<{ table: string; row: Record<string, unknown> }>;

export class TwoStores {
  local!: LocalDb;
  private background: Promise<unknown>[] = [];
  /** Product reads each store's Shopify is running: operation ID → products in the file */
  private reads = new Map<string, { token: string; url: string; done: boolean; products: PretendProduct[] }>();
  private nextRead = 1;
  /** The databases' rows in each starting situation, saved the first time so the next tests are quick. */
  private saved = new Map<string, Rows[]>();
  private second: LocalDb | null = null;
  readonly separate = process.env.TWO_STORES_SEPARATE === "1";
  private restoreFetch = () => {};

  get db(): D1Database {
    return this.local.db;
  }
  private get dbs(): D1Database[] {
    return this.second ? [this.local.db, this.second.db] : [this.local.db];
  }
  dbOf(store: Store | null): D1Database {
    return this.second && store === BRAVO ? this.second.db : this.local.db;
  }

  env(store: Store | null): Env {
    return {
      DB: this.dbOf(store),
      RAM_FEEDS: this.local.feeds,
      SHOPIFY_API_KEY: KEY,
      SHOPIFY_API_SECRET: SECRET,
      SHOPIFY_APP_URL: APP,
      SHOPIFY_SCOPES: "read_products",
      SHOPIFY_API_VERSION: "2026-10",
      TOKEN_ENC_KEY: "made-up-encryption-key",
    } as unknown as Env;
  }

  async open(): Promise<void> {
    this.local = await openLocalDb();
    if (this.separate) this.second = await openLocalDb();
    for (const db of this.dbs) {
      const r = await runImport(db, new Response(feedText(RAM_PRODUCTS, 18)).body as ReadableStream<Uint8Array>, { feedType: "shopify", source: "file", startedBy: "schedule" });
      if (r.status !== "live") throw new Error(`the made-up RAM file didn't go live: ${r.status}`);
    }
    const real = globalThis.fetch;
    const pretend = (input: RequestInfo | URL, init?: RequestInit) => this.shopify(new Request(input, init), real);
    vi.stubGlobal("fetch", pretend);
    // Shopify's library keeps the fetch it saw when it was loaded: replace that one too, so nothing goes out to the internet.
    setAbstractFetchFunc(pretend as typeof fetch);
    this.restoreFetch = () => {
      vi.unstubAllGlobals();
      setAbstractFetchFunc(real);
    };
  }

  async close(): Promise<void> {
    await this.settle();
    this.restoreFetch();
    this.forget();
    await this.local?.close();
    await this.second?.close();
  }

  /** Forget what the Worker keeps in memory. Between tests, or to ask as if another Cloudflare machine answers. */
  forget() {
    clearEngineCache();
    clearFactsCache();
    clearQuestionFlowCache();
    clearPartSearchCache();
    clearStoreIdCache();
  }

  /** The tables that hold stores' data (RAM's own tables left out). */
  private async storeTables(db: D1Database): Promise<string[]> {
    return (await db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all<{ name: string }>()).results.map((t) => t.name).filter((t) => !isShared(t));
  }
  private async rows(db: D1Database): Promise<Rows> {
    const out: Rows = [];
    for (const table of await this.storeTables(db)) {
      // The live RAM import's marker is kept among the settings; it isn't a store's.
      const rows = (await db.prepare(`SELECT * FROM "${table}"${table === "settings" ? " WHERE key NOT LIKE 'live_import:%'" : ""}`).all<Record<string, unknown>>()).results;
      out.push(...rows.map((row) => ({ table, row })));
    }
    return out;
  }
  private async put(db: D1Database, rows: Rows): Promise<void> {
    const wipe = (await this.storeTables(db)).map((t) => db.prepare(t === "settings" ? "DELETE FROM settings WHERE key NOT LIKE 'live_import:%'" : `DELETE FROM "${t}"`));
    const add = rows.map(({ table, row }) => {
      const cols = Object.keys(row);
      return db.prepare(`INSERT INTO "${table}" (${cols.map((c) => `"${c}"`).join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`).bind(...Object.values(row));
    });
    await db.batch([db.prepare("PRAGMA defer_foreign_keys = ON"), ...wipe, ...add]);
  }

  /** Every saved row that carries this store's mark, per table. */
  async rowsOf(store: Store): Promise<string[]> {
    const all = (await Promise.all(this.dbs.map((db) => this.rows(db)))).flat();
    return all.map(({ table, row }) => `${table}: ${JSON.stringify(row)}`).filter((r) => r.toLowerCase().includes(store.mark)).sort();
  }

  /** Every saved row with this store's ID, per table (including what it left in the store list). */
  async rowsWithId(store: Store): Promise<string[]> {
    return (await this.rows(this.dbOf(store))).filter(({ table, row }) => (table === "shops" ? row.id : row.shop_id) === store.id).map(({ table, row }) => `${table}: ${JSON.stringify(row)}`).sort();
  }

  /** Back to a starting situation; `build` makes it the first time, with nothing installed. */
  async situation(name: string, build: () => Promise<void>): Promise<void> {
    await this.settle();
    this.forget();
    this.reads.clear();
    this.readQueries.length = 0;
    this.holdReads = false;
    const saved = this.saved.get(name);
    for (const [i, db] of this.dbs.entries()) await this.put(db, saved ? saved[i] : []);
    if (saved) return;
    await build();
    await this.settle();
    this.forget();
    this.saved.set(name, await Promise.all(this.dbs.map((db) => this.rows(db))));
  }
  /** Installed, with its products saved and linked. */
  async install(...stores: Store[]): Promise<void> {
    for (const s of stores) {
      await this.dbOf(s)
        .prepare("INSERT INTO shops (id, domain, access_token, token_expires_at, scope, is_active) VALUES (?, ?, ?, ?, 'read_products', 1)")
        .bind(s.id, s.domain, await encryptToken(this.env(s), s.token), Date.now() + 24 * 3600_000)
        .run();
    }
    for (const s of stores) for (const p of s.products) await this.webhook(s, "products/create", { id: p.n, vendor: "RAM Mount" });
  }
  /** Both stores freshly installed, and nothing else. */
  reset(): Promise<void> {
    return this.situation("both stores", () => this.install(ALPHA, BRAVO));
  }

  private ctx(): ExecutionContext {
    return { waitUntil: (p: Promise<unknown>) => void this.background.push(p), passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
  }
  /** Wait for work the Worker carries on with after it has answered. */
  private async settle() {
    while (this.background.length) await Promise.all(this.background.splice(0));
  }
  private async send(req: Request, store: Store | null): Promise<Answer> {
    if (this.separate) this.forget(); // separate memory too
    const res = await worker.fetch(req, this.env(store), this.ctx());
    const text = await res.text();
    await this.settle();
    let json: unknown = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* a CSV file or plain text */
    }
    return { status: res.status, text, json };
  }
  private init(o: Call): RequestInit {
    return o.body === undefined ? { method: o.method ?? "GET" } : { method: o.method ?? "POST", body: JSON.stringify(o.body), headers: { "Content-Type": "application/json" } };
  }

  /** A staff member of this store uses the app inside the Shopify admin. */
  async staff(store: Store, path: string, o: Call = {}): Promise<Answer> {
    const now = Math.floor(Date.now() / 1000);
    const part = (x: unknown) => Buffer.from(JSON.stringify(x)).toString("base64url");
    const unsigned = `${part({ alg: "HS256", typ: "JWT" })}.${part({ iss: `https://${store.domain}/admin`, dest: `https://${store.domain}`, aud: KEY, sub: store.staff, exp: now + 60, nbf: now - 5, iat: now - 5, jti: crypto.randomUUID(), sid: "s" })}`;
    const token = `${unsigned}.${createHmac("sha256", SECRET).update(unsigned).digest("base64url")}`;
    const req = new Request(`${APP}${path}`, this.init(o));
    req.headers.set("Authorization", `Bearer ${token}`);
    return this.send(req, store);
  }

  /** A shopper on this store's website (signed by Shopify's app proxy). */
  async shopper(store: Store, path: string, o: Call & { query?: string } = {}): Promise<Answer> {
    const q = `${o.query ? `${o.query}&` : ""}shop=${store.domain}&logged_in_customer_id=&path_prefix=%2Fapps%2Fram-builder&timestamp=${Math.floor(Date.now() / 1000)}`;
    const signature = createHmac("sha256", SECRET).update(signedString(parseRawQuery(q)!)).digest("hex");
    return this.send(new Request(`${APP}/proxy/v1${path}?${q}&signature=${signature}`, this.init(o)), store);
  }

  /** Shopify tells the app that something happened in this store. */
  async webhook(store: Store, topic: string, payload: unknown = {}): Promise<Answer> {
    const raw = JSON.stringify(payload);
    const headers = {
      "Content-Type": "application/json",
      "X-Shopify-Hmac-Sha256": createHmac("sha256", SECRET).update(raw).digest("base64"),
      "X-Shopify-Topic": topic,
      "X-Shopify-Shop-Domain": store.domain,
      "X-Shopify-API-Version": "2026-10",
      "X-Shopify-Webhook-Id": crypto.randomUUID(),
      "X-Shopify-Event-Id": crypto.randomUUID(),
    };
    const r = await this.send(new Request(`${APP}/webhooks`, { method: "POST", body: raw, headers }), store);
    if (r.status !== 200) throw new Error(`webhook ${topic} for ${store.mark} answered ${r.status}: ${r.text}`);
    return r;
  }

  /* ---------------- the pretend Shopify ---------------- */

  /** The next product reads finish at once, or stay running until finishReads(). */
  holdReads = false;
  finishReads() {
    for (const r of this.reads.values()) r.done = true;
  }
  /** The product reads asked of Shopify, in order: which store, and the question itself (it names the vendors). */
  readonly readQueries: Array<{ store: string; query: string }> = [];
  readsStartedBy(store: Store): number {
    return [...this.reads.values()].filter((r) => r.token === store.token).length;
  }

  private product(store: Store, p: PretendProduct) {
    const name = store.mark.toUpperCase();
    return { id: productId(p.n), handle: `${store.mark}-${p.n}`, title: `${name} product ${p.n}`, vendor: "RAM Mount", status: "ACTIVE", mpn: { value: p.mpn }, availability: null };
  }
  private variant(store: Store, p: PretendProduct) {
    return { id: variantId(p.n), sku: `${store.mark.toUpperCase()}-SKU-${p.n}`, barcode: null, availableForSale: true, updatedAt: "2026-12-16T10:00:00Z", priceUs: { price: { amount: "20.00" } }, priceCa: { price: { amount: "25.00" } } };
  }

  private async shopify(req: Request, real: typeof fetch): Promise<Response> {
    const url = new URL(req.url);
    const file = [...this.reads.values()].find((r) => r.url === req.url);
    if (file) {
      const store = STORES.find((s) => s.token === file.token)!;
      return new Response(file.products.flatMap((p) => [this.product(store, p), { ...this.variant(store, p), __parentId: productId(p.n) }]).map((x) => JSON.stringify(x)).join("\n"));
    }
    if (url.hostname === "127.0.0.1" || url.hostname === "localhost") return real(req); // the local database
    const store = STORES.find((s) => s.domain === url.hostname);
    if (store && url.pathname === "/admin/oauth/access_token") {
      // Staff open the app and Shopify gives it access to their store (install or reinstall).
      return Response.json({ access_token: store.token, scope: "read_products", expires_in: 3600, refresh_token: `refresh-${store.mark}`, refresh_token_expires_in: 7_776_000 });
    }
    if (!store || !url.pathname.endsWith("/graphql.json")) throw new Error(`the pretend Shopify has no such address: ${url.hostname}${url.pathname}`);
    if (req.headers.get("X-Shopify-Access-Token") !== store.token) return new Response("{}", { status: 401 });
    const { query, variables = {} } = (await req.json()) as { query: string; variables?: Record<string, unknown> };
    return Response.json({ data: this.answer(store, query, variables) });
  }

  private answer(store: Store, query: string, v: Record<string, unknown>): unknown {
    if (query.includes("query ShopInfo")) {
      return { shop: { id: `gid://shopify/Shop/${store.id}`, name: `${store.mark} shop`, contactEmail: `${store.mark}@example.test`, currencyCode: "USD", shopAddress: { countryCodeV2: "US" }, plan: { publicDisplayName: "Plus" } } };
    }
    if (query.includes("bulkOperationRunQuery")) {
      this.readQueries.push({ store: store.mark, query: String(v.query) });
      // Like the real one: only the vendors asked for.
      const asked = String(v.query).includes("vendor:'RAM Mount'");
      const id = `gid://shopify/BulkOperation/${store.id}${this.nextRead++}`;
      this.reads.set(id, { token: store.token, url: `https://files.example.test/${id.split("/").pop()}`, done: !this.holdReads, products: asked ? store.products : [] });
      return { bulkOperationRunQuery: { bulkOperation: { id, status: "CREATED" }, userErrors: [] } };
    }
    if (query.includes("ProductExportStatus")) {
      const r = this.reads.get(String(v.id));
      if (!r || r.token !== store.token) return { bulkOperation: null }; // another store's read
      return { bulkOperation: { id: v.id, status: r.done ? "COMPLETED" : "RUNNING", errorCode: null, objectCount: String(r.products.length * 2), url: r.done ? r.url : null, partialDataUrl: null } };
    }
    if (query.includes("ProductForMatching")) {
      const p = [...store.products, NEW_PRODUCT[store.mark]].find((x) => x && productId(x.n) === v.id);
      return { product: p ? { ...this.product(store, p), image: null, variants: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [this.variant(store, p)] } } : null };
    }
    if (query.includes("CartCheck")) {
      const own = new Set(store.products.map((p) => variantId(p.n)));
      return { nodes: (v.ids as string[]).map((id) => (own.has(id) ? { id, availableForSale: true, product: { status: "ACTIVE" } } : null)) };
    }
    throw new Error(`the pretend Shopify doesn't know this question: ${query.slice(0, 80)}`);
  }
}

/* ---------------- what staff do ---------------- */

export const ok = (a: Answer): Answer => {
  if (a.status !== 200) throw new Error(`answered ${a.status}: ${a.text.slice(0, 300)}`);
  return a;
};

/** One store's staff at work: every save carries the store's name in its reason. */
export class Staff {
  constructor(
    private two: TwoStores,
    private s: Store,
  ) {}
  private get reason() {
    return `${this.s.mark} reason`;
  }
  ask = (path: string, o: Call = {}) => this.two.staff(this.s, path, o);
  settings = (body: unknown) => this.ask("/api/settings", { method: "PUT", body });
  rules = (body: unknown) => this.ask("/api/rules", { method: "PUT", body });
  pin = (kitSku: string, action: "pin" | "hide") => this.ask("/api/rules/pins", { body: { kitSku, action, reason: this.reason } });
  correct = (sku: string, field: string, value: unknown) => this.ask(`/api/parts/${sku}/corrections`, { body: { field, value, reason: this.reason } });
  link = (n: number, ramSku: string | null) => this.ask("/api/matching/manual-link", { body: { variantId: variantId(n), ramSku, reason: this.reason } });
  update = (sku: string, change: object) => this.ask(`/api/products/ram/${sku}/update`, { body: { reason: this.reason, ...change } });
  revision = async (): Promise<number> => ok(await this.ask("/api/question-flow")).json.draftRevision;
  /** Save a question list draft in which the "model" question carries the store's name. */
  draft = async () => {
    const now = ok(await this.ask("/api/question-flow")).json;
    const flow = structuredClone(now.draft?.flow ?? now.live.flow);
    flow.paths.find((p: { id: string }) => p.id === "device").questions.find((q: { id: string }) => q.id === "model").title = { en: `${this.s.mark} question ${now.draftRevision}` };
    return this.ask("/api/question-flow/draft", { method: "PUT", body: { flow, expectedRevision: now.draftRevision } });
  };
  publish = async () => this.ask("/api/question-flow/publish", { body: { expectedRevision: await this.revision() } });
  /** Everything staff can save, once. */
  everything = async () => {
    ok(await this.draft());
    ok(await this.publish());
    ok(await this.draft());
    ok(await this.pin("KIT-2", "pin"));
    ok(await this.pin("KIT-3", "hide"));
    ok(await this.correct("KIT-1", "ballSize", "C"));
    ok(await this.correct("KIT-10", "devices", [{ make: "Acme", model: "Phone 99" }]));
    ok(await this.link(this.s.products[2].n, "KIT-4"));
    ok(await this.rules({ rules: { [ok(await this.ask("/api/rules")).json.rules[0].id]: false }, ranking: ["lower_price", "source"] }));
    ok(await this.settings({ ramVendors: ["RAM Mount", `${this.s.mark} vendor`], builder: { enabledPaths: ["vehicle"], specialOrder: "hide", assembledKits: "live" } }));
    ok(await this.ask("/api/question-flow/check", { body: {} }));
  };
}

const step = (chosen: unknown[]) => ({ path: "device", market: "US", chosen });
const model = (id: string) => [{ question: "model", option: id }];
/** What staff and shoppers can look at. The same questions for either store. */
export const PAGES: Array<[string, (two: TwoStores, s: Store) => Promise<Answer>]> = [
  ...[
    "/api/overview",
    "/api/matching/summary",
    "/api/matching/products",
    "/api/matching/products?search=alpha",
    "/api/products",
    "/api/products?search=alpha",
    "/api/products?attention=hidden",
    "/api/products/export",
    "/api/products/ram/KIT-1",
    "/api/products/ram/KIT-2",
    "/api/products/ram/KIT-3",
    "/api/products/ram/ARM-2/hide-impact",
    "/api/products/history?ramSku=KIT-1",
    "/api/parts",
    "/api/parts?view=corrected",
    "/api/parts/KIT-1",
    "/api/rules",
    "/api/settings",
    "/api/question-flow",
    "/api/question-flow/history",
    "/api/question-flow/check",
    "/api/question-flow/answers?path=device&question=model",
    "/api/question-flow/component-types",
    "/api/tester/choices",
  ].map((path): [string, (two: TwoStores, s: Store) => Promise<Answer>] => [`staff: ${path}`, (two, s) => two.staff(s, path)]),
  ["staff: Kit tester", (two, s) => two.staff(s, "/api/tester/run", { body: { path: "device", market: "US", device: { make: "Acme", model: "Phone 13" } } })],
  ["staff: Kit tester, step by step", (two, s) => two.staff(s, "/api/tester/step", { body: step(model("phone-11")) })],
  ["staff: rules preview", (two, s) => two.staff(s, "/api/rules/preview", { body: {} })],
  ["shopper: the ways to start", (two, s) => two.shopper(s, "/builder/paths")],
  ["shopper: the first question", (two, s) => two.shopper(s, "/builder/step", { body: step([]) })],
  ["shopper: kits for Phone 11", (two, s) => two.shopper(s, "/builder/step", { body: step(model("phone-11")) })],
  ["shopper: kits for Phone 12", (two, s) => two.shopper(s, "/builder/step", { body: step(model("phone-12")) })],
  ["shopper: a kit sold as its parts", (two, s) => two.shopper(s, "/builder/step", { body: step(model("phone-13")) })],
  ["shopper: other options for a part", (two, s) => two.shopper(s, "/builder/options", { body: { ...step(model("phone-13")), kit: "KIT-P1", part: "ARM-1" } })],
  ...["KIT-1", "KIT-2", "KIT-3", "ALPHA-SKU-101", "ARM-1", "ARM-2"].map((q): [string, (two: TwoStores, s: Store) => Promise<Answer>] => [`shopper: search ${q}`, (two, s) => two.shopper(s, "/parts/search", { query: `q=${q}` })]),
  ["shopper: KIT-1 to the cart", (two, s) => two.shopper(s, "/cart/check", { body: { kind: "part", sku: "KIT-1" } })],
  ["shopper: a kit in parts to the cart", (two, s) => two.shopper(s, "/cart/check", { body: { ...step(model("phone-13")), kind: "kit", kit: "KIT-P1" } })],
];

/** An answer without what differs every time: times and made-up IDs. */
export const steady = (a: Answer): string =>
  `${a.status} ${a.text}`.replace(/"_kit_id":"[^"]*"/g, '"_kit_id":"ID"').replace(/"(tookMs|ms)":\d+/g, '"$1":0').replace(/\b1[789]\d{11}\b/g, "TIME").replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "ID");
/** Where two answers start to differ, both sides; null when they are the same. */
export function difference(is: string, should: string): string | null {
  if (is === should) return null;
  let i = 0;
  while (is[i] === should[i]) i++;
  const near = (t: string) => t.slice(Math.max(0, i - 60), i + 60);
  return `...${near(is)}... instead of ...${near(should)}...`;
}
/** Every page of one store. */
export async function look(two: TwoStores, s: Store): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const [name, get] of PAGES) out.set(name, steady(await get(two, s)));
  return out;
}

/* ---------------- naming a mix-up ---------------- */

/** The message for a failure that shows the stores are mixed. */
export const mixed = (what: string) => `MIXED: ${what}`;
/** The answer must be `good`. Only `bad`, the answer a mix-up gives, counts as MIXED; anything else is some other error. */
export function expectStatus(a: Answer, good: number, bad: number, what: string) {
  if (a.status !== good && a.status !== bad) throw new Error(`answered ${a.status}: ${a.text.slice(0, 300)}`);
  expect(a.status, mixed(what)).toBe(good);
}
