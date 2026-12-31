// One Update with one reason (R.1, approved by Nil) for the Products page:
// several changes to ONE RAM product saved together, all or nothing.
//
// A single Update can:
//  - change correctable fields (a value), or put a field back to RAM's value (null);
//  - show it in the Builder again, or hide it everywhere ("Show in the Builder");
//  - change its GPS City product (a variant picked in Shopify's Resource Picker),
//    or remove that link.
//
// Rules:
//  - The reason is required and is saved with every change it covers.
//  - Every change gets its own history line; all lines share one update id.
//  - Everything is written in ONE D1 batch (one transaction): if a single step
//    fails, nothing is saved. Two staff saving at the same moment: the last
//    write wins and both are in the history.
//  - Linking (approved choice 1): the picked variant must be known from "Read
//    products from Shopify", not deleted, and from a RAM vendor (Settings).
//    Any OTHER GPS City product that was linked to this RAM SKU is marked "no
//    RAM match", so the SKU stays linked once (no "linked twice" problem). It
//    then shows under "GPS City only". Removing the link does the same.
//  - Hiding here is "everywhere". Hides for one device (Rules and ranking)
//    are left alone; "show" removes only the everywhere hide.

import { validCorrectionValue } from "../../engine/catalog";
import type { CorrectableField } from "../../engine/types";
import { FIELD_LABELS, correctionSummary, historyStatements, type HistoryEvent } from "../history/record";
import { getLiveImportId } from "../import/write";
import { ramVendors, relinkSafely } from "../matching/relink";
import { auditStmt } from "../lib/store";
import { CORRECTABLE, sizeProblem, tidy, valueInUse } from "./corrections";

export const VARIANT_ID = /^(gid:\/\/shopify\/ProductVariant\/\d{1,20}|csv:[a-z0-9][a-z0-9-]{0,254})$/;

export type LinkChange = { variantId: string } | { remove: true };
export interface UpdateRequest {
  reason: string;
  fields: Partial<Record<CorrectableField, unknown>>; // null = back to RAM's value
  showInBuilder?: boolean;
  link?: LinkChange;
}

export type UpdateResult = { ok: true; updateId: string; changes: string[]; linkChanged: boolean } | { ok: false; status: 400 | 404; message: string };

const bad = (message: string): UpdateResult => ({ ok: false, status: 400, message });

/** Check the shape of an Update before anything is read or written. */
export function parseUpdate(v: unknown): { request: UpdateRequest } | { error: string } {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return { error: "Send the update as JSON." };
  const b = v as Record<string, unknown>;
  const reason = typeof b.reason === "string" ? b.reason.trim().slice(0, 500) : "";
  if (!reason) return { error: "Please give a short reason. It is saved in the history." };

  const fields: UpdateRequest["fields"] = {};
  if (b.fields !== undefined) {
    if (typeof b.fields !== "object" || b.fields === null || Array.isArray(b.fields)) return { error: "fields must be an object." };
    for (const [key, raw] of Object.entries(b.fields)) {
      const field = key as CorrectableField;
      if (!CORRECTABLE.includes(field)) return { error: `fields can only be: ${CORRECTABLE.join(", ")}.` };
      if (raw === null) {
        fields[field] = null;
        continue;
      }
      const value = tidy(field, raw);
      const tooBig = sizeProblem(field, value);
      if (tooBig) return { error: tooBig };
      if (!validCorrectionValue(field, value)) return { error: `That value isn't valid for ${FIELD_LABELS[field] ?? field}.` };
      fields[field] = value;
    }
  }

  if (b.showInBuilder !== undefined && typeof b.showInBuilder !== "boolean") return { error: "showInBuilder must be true or false." };

  let link: LinkChange | undefined;
  if (b.link !== undefined) {
    const l = b.link as Record<string, unknown> | null;
    if (l && l.remove === true && l.variantId === undefined) link = { remove: true };
    else if (l && typeof l.variantId === "string" && VARIANT_ID.test(l.variantId) && l.remove === undefined) link = { variantId: l.variantId };
    else return { error: "link must be { variantId } (a Shopify product variant) or { remove: true }." };
  }

  return { request: { reason, fields, showInBuilder: b.showInBuilder as boolean | undefined, link } };
}

const MANUAL_UPSERT = `INSERT INTO manual_links (variant_id, shop_id, ram_sku, reason, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)
  ON CONFLICT(variant_id) DO UPDATE SET ram_sku = excluded.ram_sku, reason = excluded.reason, created_by = excluded.created_by, created_at = excluded.created_at
  WHERE manual_links.shop_id = excluded.shop_id`;

/** Apply one store's Update to a RAM product. */
export async function updateRamProduct(db: D1Database, shopId: string, sku: string, req: UpdateRequest, who: string): Promise<UpdateResult> {
  const importId = await getLiveImportId(db, "shopify");
  const product = importId
    ? await db
        .prepare("SELECT v.solution_type AS st FROM import_products i JOIN ram_product_versions v ON v.hash = i.hash WHERE i.import_id = ? AND i.sku = ?")
        .bind(importId, sku)
        .first<{ st: string | null }>()
    : null;
  if (!importId || !product) return { ok: false, status: 404, message: `${sku} isn't in RAM's live data.` };

  const updateId = crypto.randomUUID();
  const now = Date.now();
  const reason = req.reason;
  const statements: D1PreparedStatement[] = [];
  const events: HistoryEvent[] = [];
  const changes: string[] = [];
  const event = (e: Omit<HistoryEvent, "at" | "actor" | "ramSku"> & { ramSku?: string | null }, details: Record<string, unknown>) =>
    events.push({ at: now, actor: who, ramSku: sku, ...e, details: { ...details, reason, updateId } });

  // 1. Fields.
  for (const field of CORRECTABLE) {
    if (!(field in req.fields)) continue;
    const value = req.fields[field];
    const label = FIELD_LABELS[field] ?? field;
    const active = await db
      .prepare("SELECT id FROM corrections WHERE shop_id = ? AND sku = ? AND field = ? AND undone_at IS NULL ORDER BY created_at DESC LIMIT 1")
      .bind(shopId, sku, field)
      .first<{ id: string }>();
    if (value === null) {
      if (!active) continue; // already RAM's value
      statements.push(db.prepare("UPDATE corrections SET undone_at = ?, undone_by = ? WHERE shop_id = ? AND sku = ? AND field = ? AND undone_at IS NULL").bind(now, who, shopId, sku, field));
      event({ kind: "correction_undone", summary: `Staff undid the edit to ${label}` }, { correctionId: active.id, field });
      changes.push(`${field}: back to RAM's value`);
      continue;
    }
    const before = await valueInUse(db, shopId, importId, sku, field);
    if (JSON.stringify(before ?? null) === JSON.stringify(value)) continue; // no change
    const id = crypto.randomUUID();
    statements.push(
      // The previous correction of this field is replaced (kept in the history).
      db.prepare("UPDATE corrections SET undone_at = ?, undone_by = ? WHERE shop_id = ? AND sku = ? AND field = ? AND undone_at IS NULL").bind(now, who, shopId, sku, field),
      db.prepare("INSERT INTO corrections (id, shop_id, sku, field, value_json, reason, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").bind(id, shopId, sku, field, JSON.stringify(value), reason, who, now),
    );
    event({ kind: "correction_added", summary: correctionSummary(field, before, value) }, { correctionId: id, field, from: before, to: value });
    changes.push(`${field}: changed`);
  }

  // 2. Show in the Builder.
  if (req.showInBuilder !== undefined) {
    const what = product.st === "Complete kits" ? "kit" : "part";
    const everywhere = (
      await db.prepare("SELECT id FROM pins_hides WHERE shop_id = ? AND kit_sku = ? AND action = 'hide' AND device_make IS NULL").bind(shopId, sku).all<{ id: string }>()
    ).results;
    if (req.showInBuilder === false && everywhere.length === 0) {
      const id = crypto.randomUUID();
      statements.push(
        db
          .prepare("INSERT INTO pins_hides (id, shop_id, kit_sku, action, device_make, device_model, position, reason, created_by, created_at) VALUES (?, ?, ?, 'hide', NULL, NULL, NULL, ?, ?, ?)")
          .bind(id, shopId, sku, reason, who, now),
      );
      event({ kind: "hidden", summary: what === "kit" ? "Staff hid this kit" : "Staff hid this part, and every kit that uses it" }, { pinId: id, device: null, position: null });
      changes.push("hidden");
    } else if (req.showInBuilder === true && everywhere.length > 0) {
      for (const h of everywhere) {
        statements.push(db.prepare("DELETE FROM pins_hides WHERE id = ? AND shop_id = ?").bind(h.id, shopId));
        event({ kind: "unhidden", summary: `Staff unhid this ${what}` }, { pinId: h.id });
      }
      changes.push("shown");
    }
  }

  // 3. GPS City product.
  let linkChanged = false;
  if (req.link) {
    const current = (
      await db
        .prepare("SELECT l.variant_id FROM product_links l JOIN shopify_variants sv ON sv.variant_id = l.variant_id AND sv.deleted = 0 WHERE l.shop_id = ? AND l.ram_sku = ? ORDER BY l.variant_id")
        .bind(shopId, sku)
        .all<{ variant_id: string }>()
    ).results.map((r) => r.variant_id);
    let keep: string | null = null;
    if ("variantId" in req.link) {
      const picked = await db
        .prepare(
          `SELECT p.vendor, p.title, l.ram_sku AS linked_to FROM shopify_variants sv JOIN shopify_products p ON p.id = sv.product_id
           LEFT JOIN product_links l ON l.variant_id = sv.variant_id WHERE sv.shop_id = ? AND sv.variant_id = ? AND sv.deleted = 0`,
        )
        .bind(shopId, req.link.variantId)
        .first<{ vendor: string | null; title: string | null; linked_to: string | null }>();
      if (!picked) return bad("The app doesn't know that store product yet, or it was deleted. Run “Read products from Shopify”, then try again.");
      const vendors = await ramVendors(db, shopId);
      const vendor = (picked.vendor ?? "").trim();
      if (!vendors.some((v) => v.trim().toLowerCase() === vendor.toLowerCase())) {
        return bad(`That product's vendor is “${vendor || "empty"}”. Only products from a RAM vendor (${vendors.join(", ")}) can be linked.`);
      }
      keep = req.link.variantId;
      if (!(current.length === 1 && current[0] === keep)) {
        statements.push(db.prepare(MANUAL_UPSERT).bind(keep, shopId, sku, reason, who, now));
        event(
          { kind: "manual_link", variantId: keep, summary: `Staff linked this product to ${sku}` },
          { before: picked.linked_to && picked.linked_to !== sku ? { ramSku: picked.linked_to } : null },
        );
        changes.push("linked");
        linkChanged = true;
      }
    }
    for (const v of current) {
      if (v === keep) continue;
      statements.push(db.prepare(MANUAL_UPSERT).bind(v, shopId, null, reason, who, now));
      event({ kind: "manual_link", variantId: v, summary: `Staff removed this product's link to ${sku}: no RAM match now` }, { before: { ramSku: sku } });
      changes.push("unlinked");
      linkChanged = true;
    }
  }

  if (!changes.length) return bad("Nothing changed, so there is nothing to update.");

  await db.batch([...statements, ...historyStatements(db, shopId, events)]);
  await auditStmt(db, shopId, who, "products.update", sku, { updateId, reason, changes, request: req }).run();
  // Links are recomputed from the staff choices; a failure here is logged and
  // the nightly check repairs it, the saved choices stay.
  if (linkChanged) await relinkSafely(db, shopId, who);
  return { ok: true, updateId, changes, linkChanged };
}
