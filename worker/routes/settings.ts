// Admin API for the Settings screen (R12). Mounted under /api/settings, behind
// the App Bridge session-token check.
//
//   GET /api/settings   current settings (approved defaults where none saved)
//   PUT /api/settings   save any part of them (every value checked, audited)
//
// RAM's API key is a Cloudflare secret. This API only ever says whether it is
// set; the key is never stored in the database, logged or returned.

import { Hono } from "hono";
import type { HonoEnv } from "../env";
import { ENGINE_SETTINGS_KEY, mergeSettings, setting } from "../builder/engine-data";
import { DEFAULT_IMPORT_LIMITS, IMPORT_LIMITS_KEY, mergeLimits, type ImportLimits } from "../import/validate";
import { getLiveImportId } from "../import/write";
import { DEFAULT_RAM_VENDORS } from "../matching/bulk";
import { RAM_VENDORS_KEY } from "../matching/relink";
import { createRamClient, d1RamLimiter, RamApiError, type RamLimiter } from "../ram/client";
import type { EngineSettings, PathName } from "../../engine/types";

export const ALERT_EMAIL_KEY = "alert_email";

/** Paths approved for v1. The others stay off until the scope is confirmed. */
const IN_SCOPE_PATHS: PathName[] = ["device", "vehicle"];
const ALL_PATHS: Array<{ id: PathName; label: string }> = [
  { id: "device", label: "Device (the shopper chooses their phone, tablet, GPS…)" },
  { id: "vehicle", label: "Vehicle (the shopper chooses their vehicle)" },
  { id: "component", label: "Component" },
  { id: "push_to_talk", label: "Push-to-Talk" },
  { id: "other", label: "Other" },
];
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;

async function save(db: D1Database, key: string, value: unknown, actor: string) {
  await db
    .prepare(
      `INSERT INTO settings (key, value_json, updated_by, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
    )
    .bind(key, JSON.stringify(value), actor, Date.now())
    .run();
}

async function current(db: D1Database) {
  const vendors = await setting<unknown>(db, RAM_VENDORS_KEY);
  return {
    builder: mergeSettings(await setting<Partial<EngineSettings>>(db, ENGINE_SETTINGS_KEY)),
    importLimits: mergeLimits(await setting<unknown>(db, IMPORT_LIMITS_KEY)),
    alertEmail: (await setting<string>(db, ALERT_EMAIL_KEY)) ?? "",
    ramVendors: Array.isArray(vendors) && vendors.length && vendors.every((v) => typeof v === "string") ? (vendors as string[]) : DEFAULT_RAM_VENDORS,
  };
}

type Current = Awaited<ReturnType<typeof current>>;

/** Check a partial update against the current values. Returns the new values or a plain-English error. */
export function applyUpdate(cur: Current, body: unknown): { next: Current } | { error: string } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return { error: "Send the settings as JSON." };
  const b = body as Record<string, unknown>;
  for (const k of Object.keys(b)) if (!["builder", "importLimits", "alertEmail", "ramVendors"].includes(k)) return { error: `Unknown setting: ${k}.` };
  const next: Current = { builder: { ...cur.builder }, importLimits: { ...cur.importLimits }, alertEmail: cur.alertEmail, ramVendors: [...cur.ramVendors] };

  if (b.builder !== undefined) {
    if (typeof b.builder !== "object" || b.builder === null) return { error: "builder must be an object." };
    const s = b.builder as Record<string, unknown>;
    for (const [k, v] of Object.entries(s)) {
      switch (k) {
        case "enabledPaths": {
          if (!Array.isArray(v) || !v.length) return { error: "Switch on at least one path." };
          for (const p of v) {
            if (!ALL_PATHS.some((x) => x.id === p)) return { error: `Unknown path: ${String(p)}.` };
            if (!IN_SCOPE_PATHS.includes(p as PathName)) return { error: `The ${ALL_PATHS.find((x) => x.id === p)!.label} path stays off until its scope is confirmed (OUT OF SCOPE – needs Nil's approval).` };
          }
          next.builder.enabledPaths = [...new Set(v as PathName[])];
          break;
        }
        case "hideLegacy":
        case "nearDuplicateByArm":
          if (typeof v !== "boolean") return { error: `${k} must be on or off.` };
          next.builder[k] = v;
          break;
        case "specialOrder":
          if (v !== "show" && v !== "hide") return { error: "Special-order products must be shown or hidden." };
          next.builder.specialOrder = v;
          break;
        case "assembledKits":
          if (v !== "off" && v !== "tester_only" && v !== "live") return { error: "Assembled kits must be off, Kit tester only, or shown to shoppers." };
          next.builder.assembledKits = v;
          break;
        case "drillMethods":
          if (!Array.isArray(v) || !v.every((m) => typeof m === "string" && m.trim() && m.length <= 60)) return { error: "What counts as drilling must be a list of mounting methods." };
          next.builder.drillMethods = [...new Set(v.map((m: string) => m.trim()))];
          break;
        default:
          return { error: `Unknown Builder setting: ${k}.` };
      }
    }
  }

  if (b.importLimits !== undefined) {
    if (typeof b.importLimits !== "object" || b.importLimits === null) return { error: "importLimits must be an object." };
    const ranges: Record<keyof ImportLimits, [number, number, boolean, string]> = {
      maxDropPercent: [0, 100, false, "The largest allowed drop must be between 0 and 100%."],
      maxBadProductPercent: [0, 100, false, "The largest share of unreadable products must be between 0 and 100%."],
      maxBrokenRefIncrease: [0, 100000, true, "The extra missing kit parts allowed must be a whole number, 0 or more."],
      keepImports: [1, 60, true, "Imports kept must be a whole number from 1 to 60."],
    };
    for (const [k, v] of Object.entries(b.importLimits as Record<string, unknown>)) {
      const r = ranges[k as keyof ImportLimits];
      if (!r) return { error: `Unknown import limit: ${k}.` };
      const n = typeof v === "number" ? v : Number.NaN;
      if (!Number.isFinite(n) || n < r[0] || n > r[1] || (r[2] && !Number.isInteger(n))) return { error: r[3] };
      next.importLimits[k as keyof ImportLimits] = n;
    }
  }

  if (b.alertEmail !== undefined) {
    const e = typeof b.alertEmail === "string" ? b.alertEmail.trim() : null;
    if (e === null || (e !== "" && (e.length > 254 || !EMAIL.test(e)))) return { error: "The alert email doesn't look like an email address." };
    next.alertEmail = e;
  }

  if (b.ramVendors !== undefined) {
    const v = b.ramVendors;
    if (!Array.isArray(v) || !v.length || v.length > 10 || !v.every((x) => typeof x === "string" && x.trim() && x.length <= 100)) {
      return { error: "Give between 1 and 10 vendor names, e.g. RAM Mount." };
    }
    next.ramVendors = [...new Set(v.map((x: string) => x.trim()))];
  }
  return { next };
}

export const settingsRoutes = new Hono<HonoEnv>();

settingsRoutes.get("/", async (c) => {
  const db = c.env.DB;
  const importId = await getLiveImportId(db, "shopify");
  const methods = importId
    ? (
        await db
          .prepare(
            `SELECT j.value AS method, count(DISTINCT i.sku) AS products
             FROM import_products i JOIN ram_product_versions v ON v.hash = i.hash, json_each(v.data_json, '$.mountMethods') j
             WHERE i.import_id = ? GROUP BY j.value ORDER BY products DESC, j.value`,
          )
          .bind(importId)
          .all<{ method: string; products: number }>()
      ).results
    : [];
  return c.json({
    ...(await current(db)),
    defaults: { importLimits: DEFAULT_IMPORT_LIMITS, ramVendors: DEFAULT_RAM_VENDORS },
    paths: ALL_PATHS.map((p) => ({ ...p, inScope: IN_SCOPE_PATHS.includes(p.id) })),
    mountMethods: methods,
    // Only whether it's set. The key itself is never returned.
    ramApiKeySet: typeof c.env.RAM_API_KEY === "string" && c.env.RAM_API_KEY.length > 0,
  });
});

settingsRoutes.put("/", async (c) => {
  const db = c.env.DB;
  const before = await current(db);
  const r = applyUpdate(before, await c.req.json().catch(() => null));
  if ("error" in r) return c.json({ error: "bad_request", message: r.error }, 400);
  const who = c.get("staffUserId") ?? "staff";
  const next = r.next;
  if (JSON.stringify(next.builder) !== JSON.stringify(before.builder)) await save(db, ENGINE_SETTINGS_KEY, next.builder, who);
  if (JSON.stringify(next.importLimits) !== JSON.stringify(before.importLimits)) await save(db, IMPORT_LIMITS_KEY, next.importLimits, who);
  if (next.alertEmail !== before.alertEmail) await save(db, ALERT_EMAIL_KEY, next.alertEmail, who);
  if (JSON.stringify(next.ramVendors) !== JSON.stringify(before.ramVendors)) await save(db, RAM_VENDORS_KEY, next.ramVendors, who);
  await db
    .prepare("INSERT INTO audit_log (id, actor, action, target, details_json, at) VALUES (?, ?, 'settings.save', NULL, ?, ?)")
    .bind(crypto.randomUUID(), who, JSON.stringify({ before, after: next }), Date.now())
    .run();
  return c.json(next);
});

// ---- P4: "Test key" ----

export type RamKeyTest =
  | { result: "not_set"; message: string }
  | { result: "working"; message: string; latestFile: { name: string; generatedAt: string } }
  | { result: "rejected"; message: string }
  | { result: "unreachable"; message: string }
  | { result: "busy"; message: string; retryInSeconds: number };

/**
 * Ask RAM's info address once with the stored key. The key itself is never
 * returned, logged or put in a message. Uses the 10-a-minute limit shared with
 * the nightly import, and never waits: a full minute answers "busy".
 */
export async function testRamKey(
  apiKey: string | undefined,
  limiter: RamLimiter,
  deps: { fetchFn?: typeof fetch; timeoutMs?: number } = {},
): Promise<RamKeyTest> {
  if (!apiKey) return { result: "not_set", message: "RAM's API key isn't set yet." };
  const wait = await limiter.take();
  if (wait > 0) {
    const secs = Math.ceil(wait / 1000);
    return { result: "busy", retryInSeconds: secs, message: `RAM allows 10 requests a minute and they're used up. Try again in ${secs} seconds.` };
  }
  // Already counted above; the client must not count or wait again.
  const client = createRamClient({ apiKey, fetchFn: deps.fetchFn, limiter: { take: async () => 0 }, max429Retries: 0, timeoutMs: deps.timeoutMs ?? 10_000 });
  try {
    const info = await client.info("shopify");
    return { result: "working", message: "RAM accepted the key.", latestFile: { name: info.filename, generatedAt: info.generatedAt } };
  } catch (err) {
    if (err instanceof RamApiError && (err.status === 401 || err.status === 403)) {
      return {
        result: "rejected",
        message: err.status === 401 ? "RAM rejected the key: it's missing or not valid." : "RAM knows the key but doesn't allow it to read the Shopify feed.",
      };
    }
    if (err instanceof RamApiError && err.status === 404) {
      return { result: "unreachable", message: "RAM answered but has no Shopify file right now, so the key couldn't be confirmed. Try again later." };
    }
    if (err instanceof RamApiError) return { result: "unreachable", message: `Couldn't reach RAM: ${err.message}` };
    const timedOut = (err as Error)?.name === "TimeoutError";
    return { result: "unreachable", message: timedOut ? "Couldn't reach RAM: it didn't answer within 10 seconds." : "Couldn't reach RAM: the connection failed." };
  }
}

settingsRoutes.post("/ram-key-test", async (c) => {
  const r = await testRamKey(c.env.RAM_API_KEY, d1RamLimiter(c.env.DB));
  // The outcome only (never the key), for the activity log.
  await c.env.DB.prepare("INSERT INTO audit_log (id, actor, action, target, details_json, at) VALUES (?, ?, 'settings.ram_key_test', NULL, ?, ?)")
    .bind(crypto.randomUUID(), c.get("staffUserId") ?? "staff", JSON.stringify({ result: r.result }), Date.now())
    .run();
  return c.json(r);
});
