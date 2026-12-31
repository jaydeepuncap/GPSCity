// Several stores of one organization share this app and its database (Nil,
// 30 Dec 2026): each sees and changes only its own data. Everything that reads,
// saves or deletes a store's rows takes the store's ID (shops.id) as a required
// argument. The ID comes from Shopify's signed request, never from the browser.

import type { Context } from "hono";
import type { HonoEnv } from "../env";
import { logFailure } from "./log";

/** settings.shop_id for the whole app: RAM's data and token-renewal markers. */
export const APP_WIDE = "";

/** The store this request is for (set after Shopify's signature is checked). */
export function shopIdOf(c: Context<HonoEnv>): string {
  const id = c.get("shopId");
  if (!id) throw new Error("No store on this request");
  return id;
}

/** One of a store's own settings (or, with APP_WIDE, one of the whole app's). */
export async function storeSetting<T>(db: D1Database, shopId: string | null, key: string): Promise<T | null> {
  const row = await db.prepare("SELECT value_json FROM settings WHERE shop_id = ? AND key = ?").bind(shopId, key).first<{ value_json: string }>();
  if (!row) return null;
  try {
    return JSON.parse(row.value_json) as T;
  } catch {
    return null;
  }
}

export function saveSettingStmt(db: D1Database, shopId: string, key: string, value: unknown, actor: string, at: number = Date.now()): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO settings (shop_id, key, value_json, updated_by, updated_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(shop_id, key) DO UPDATE SET value_json = excluded.value_json, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
    )
    .bind(shopId, key, JSON.stringify(value), actor, at);
}

/** One line in the activity log. `shopId` null = done automatically, for no store in particular (a RAM update). */
export function auditStmt(db: D1Database, shopId: string | null, actor: string, action: string, target: string | null, details: unknown): D1PreparedStatement {
  return db
    .prepare("INSERT INTO audit_log (id, shop_id, actor, action, target, details_json, at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(crypto.randomUUID(), shopId, actor, action, target, JSON.stringify(details), Date.now());
}

/** Everyone else is a staff ID. The same words as who() in app/lib/format.ts. */
const NOT_STAFF = /^(schedule|system|webhook|test|staff|removed|cli.*)$/;
const isStaffId = (actor: string) => !NOT_STAFF.test(actor);
/** Shown instead of the staff ID of another store. app/lib/format.ts who() has the words. */
export const OTHER_STORE = "other-store";

/**
 * RAM's updates are common to every store, but the staff IDs on them belong to
 * one store. Gives what this store may see for each: its own staff (named in its
 * activity log) and automatic actors as they are, anyone else as OTHER_STORE.
 */
export async function shownStaff(db: D1Database, shopId: string, actors: Array<string | null>): Promise<(actor: string) => string> {
  const ids = [...new Set(actors.filter((a): a is string => a !== null && isStaffId(a)))];
  if (!ids.length) return (a) => a;
  const own = await db
    .prepare(
      `SELECT value AS id FROM json_each(?2) WHERE EXISTS (SELECT 1 FROM audit_log WHERE shop_id = ?1 AND actor = value)
          OR NOT EXISTS (SELECT 1 FROM shops WHERE id <> ?1)`,
    )
    .bind(shopId, JSON.stringify(ids))
    .all<{ id: string }>();
  const known = new Set(own.results.map((r) => r.id));
  return (a) => (isStaffId(a) && !known.has(a) ? OTHER_STORE : a);
}

const STORE_ID_CACHE_MS = 30_000;
const storeIds = new Map<string, { id: string; readAt: number }>();
/** For tests: forget the stores in memory. */
export function clearStoreIdCache() {
  storeIds.clear();
}

/**
 * The ID of the store with this address, or null when it doesn't have the app
 * installed (never did, or uninstalled it). For shoppers' requests, so it is kept
 * in memory for 30 seconds, and a short database failure doesn't stop the Builder:
 * the last known ID is used. Throws when the database fails and nothing is known.
 */
export async function installedStoreId(db: D1Database, domain: string, now: number = Date.now()): Promise<string | null> {
  const known = storeIds.get(domain);
  if (known && now - known.readAt < STORE_ID_CACHE_MS) return known.id;
  try {
    const row = await db.prepare("SELECT id FROM shops WHERE domain = ? AND is_active = 1").bind(domain).first<{ id: string }>();
    if (row) storeIds.set(domain, { id: row.id, readAt: now });
    else storeIds.delete(domain);
    return row?.id ?? null;
  } catch (err) {
    logFailure("store-id:read", err);
    if (known) return known.id;
    throw err;
  }
}
