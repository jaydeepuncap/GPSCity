// Admin API for the Rules and ranking screen (R10). Mounted under /api/rules,
// behind the App Bridge session-token check.
//
//   GET    /api/rules              connection rules, ranking order, pins and hides
//   POST   /api/rules/preview      before vs after for proposed rules/ranking/pins (nothing saved);
//                                   { sample: false } skips the 20-device check
//   PUT    /api/rules              save connection rules and ranking order
//   POST   /api/rules/pins         pin (position 1–3) or hide a kit, everywhere or for one device
//   DELETE /api/rules/pins/:id     remove a pin or hide
//
// Every change is audited with the staff user. SKU is always the ranking's
// final tie-break, so results never shuffle.

import { Hono, type Context } from "hono";
import type { HonoEnv } from "../env";
import { getLiveImportId } from "../import/write";
import {
  CONNECTION_RULES_KEY,
  RANKING_KEY,
  loadPins,
  mergeRanking,
  mergeRules,
  runBuilder,
  setting,
  type BuilderOverrides,
} from "../builder/engine-data";
import { DEFAULT_RULES, RULE_LABELS, type ConnectionRules, type RuleId } from "../../engine/rules";
import { RANK_LABELS, type Answers, type PinHide, type RankCriterion } from "../../engine/types";
import { parseAnswers } from "./tester";
import { historyStatements } from "../history/record";

const RULE_IDS = Object.keys(DEFAULT_RULES) as RuleId[];
const RANK_STEPS = Object.keys(RANK_LABELS) as RankCriterion[];
const SAMPLE_DEVICES = 20;
const SKU = /^[A-Za-z0-9][A-Za-z0-9._\-/+]{0,200}$/;

export const RULE_DESCRIPTIONS: Record<RuleId, string> = {
  ball_size: "An arm joins a base, plate or holder when both have the same ball size (A, B, C, D, E or Snap-Link). Both sizes must be known.",
  hole_pattern: "A holder joins a plate or an arm when they share a screw-hole pattern (for example AMPS 4-Hole or 75 x 75 VESA).",
  holder_parts: "A holder joins the ball plate that RAM lists as one of the holder's own parts.",
};

const staff = (c: Context<HonoEnv>) => c.get("staffUserId") ?? "staff";

async function audit(db: D1Database, actor: string, action: string, target: string | null, details: unknown) {
  await db
    .prepare("INSERT INTO audit_log (id, actor, action, target, details_json, at) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(crypto.randomUUID(), actor, action, target, JSON.stringify(details), Date.now())
    .run();
}

async function saveSetting(db: D1Database, key: string, value: unknown, actor: string) {
  await db
    .prepare(
      `INSERT INTO settings (key, value_json, updated_by, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
    )
    .bind(key, JSON.stringify(value), actor, Date.now())
    .run();
}

/** Check proposed rules: only known rules, only true/false. */
export function parseRules(v: unknown, base: ConnectionRules): { rules: ConnectionRules } | { error: string } {
  if (v === undefined) return { rules: base };
  if (typeof v !== "object" || v === null || Array.isArray(v)) return { error: "rules must be an object of on/off values." };
  const out = { ...base };
  for (const [k, val] of Object.entries(v)) {
    if (!RULE_IDS.includes(k as RuleId)) return { error: `Unknown connection rule: ${k}.` };
    if (typeof val !== "boolean") return { error: `${RULE_LABELS[k as RuleId]} must be on or off.` };
    out[k as RuleId] = val;
  }
  return { rules: out };
}

/** Check a proposed ranking order: known steps, no repeats, at least one. */
export function parseRanking(v: unknown, base: RankCriterion[]): { ranking: RankCriterion[] } | { error: string } {
  if (v === undefined) return { ranking: base };
  if (!Array.isArray(v) || v.length === 0) return { error: "The ranking needs at least one step." };
  for (const step of v) if (!RANK_STEPS.includes(step as RankCriterion)) return { error: `Unknown ranking step: ${String(step)}.` };
  if (new Set(v).size !== v.length) return { error: "Each ranking step can appear only once." };
  return { ranking: v as RankCriterion[] };
}

/** True when the SKU is a complete kit in RAM's live data (a SKU no longer in the data counts as a kit, as before). */
async function isLiveKit(db: D1Database, sku: string): Promise<boolean> {
  const importId = await getLiveImportId(db, "shopify");
  if (!importId) return true;
  const row = await db
    .prepare("SELECT v.solution_type AS st FROM import_products i JOIN ram_product_versions v ON v.hash = i.hash WHERE i.import_id = ? AND i.sku = ?")
    .bind(importId, sku)
    .first<{ st: string | null }>();
  return !row || row.st === "Complete kits";
}

function parsePin(v: unknown): { pin: Omit<PinHide, "id"> & { reason: string } } | { error: string } {
  if (typeof v !== "object" || v === null) return { error: "Send the pin or hide as JSON." };
  const b = v as Record<string, unknown>;
  const kitSku = typeof b.kitSku === "string" ? b.kitSku.trim() : "";
  if (!SKU.test(kitSku)) return { error: "kitSku must be a RAM SKU." };
  if (b.action !== "pin" && b.action !== "hide") return { error: "action must be pin or hide." };
  let device: PinHide["device"] = null;
  if (b.device != null) {
    const d = b.device as Record<string, unknown>;
    const make = typeof d.make === "string" ? d.make.trim() : "";
    const model = typeof d.model === "string" ? d.model.trim() : "";
    if (!make || !model || make.length > 100 || model.length > 150) return { error: "device needs a brand (make) and a model, or leave it out for everywhere." };
    device = { make, model };
  }
  let position: number | undefined;
  if (b.action === "pin") {
    position = b.position === undefined ? 1 : Number(b.position);
    if (!Number.isInteger(position) || position < 1 || position > 3) return { error: "A pin's position must be 1, 2 or 3." };
  }
  const reason = typeof b.reason === "string" ? b.reason.trim().slice(0, 500) : "";
  if (!reason) return { error: "Please give a short reason." };
  return { pin: { kitSku, action: b.action, device, position, reason } };
}

export const rulesRoutes = new Hono<HonoEnv>();

rulesRoutes.get("/", async (c) => {
  const db = c.env.DB;
  const storedRules = await setting<Partial<ConnectionRules>>(db, CONNECTION_RULES_KEY);
  const storedRanking = await setting<unknown>(db, RANKING_KEY);
  const rules = mergeRules(storedRules);
  const ranking = mergeRanking(storedRanking);
  const importId = await getLiveImportId(db, "shopify");
  const pins = (
    await db
      .prepare(
        `SELECT p.id AS id, p.kit_sku AS kit_sku, p.action AS action, p.device_make AS device_make, p.device_model AS device_model,
                p.position AS position, p.reason AS reason, p.created_by AS created_by, p.created_at AS created_at,
                (SELECT v.title FROM import_products i JOIN ram_product_versions v ON v.hash = i.hash WHERE i.import_id = ?1 AND i.sku = p.kit_sku) AS title,
                (SELECT v.solution_type FROM import_products i JOIN ram_product_versions v ON v.hash = i.hash WHERE i.import_id = ?1 AND i.sku = p.kit_sku) AS st
         FROM pins_hides p ORDER BY p.created_at DESC, p.rowid DESC`,
      )
      .bind(importId ?? "")
      .all<{ id: string; kit_sku: string; action: string; device_make: string | null; device_model: string | null; position: number | null; reason: string | null; created_by: string; created_at: number; title: string | null; st: string | null }>()
  ).results;
  return c.json({
    rules: RULE_IDS.map((id) => ({ id, label: RULE_LABELS[id], description: RULE_DESCRIPTIONS[id], on: rules[id] })),
    ranking: ranking.map((id) => ({ id, label: RANK_LABELS[id] })),
    rankingSteps: RANK_STEPS.map((id) => ({ id, label: RANK_LABELS[id] })),
    rankingIsDefault: storedRanking === null,
    rankingNote: "The default order is a proposal from the project brief and isn't yet approved by GPS City. SKU is always the final tie-break.",
    pins: pins.map((p) => ({
      id: p.id,
      kitSku: p.kit_sku,
      kitTitle: p.title,
      inRamData: p.title !== null,
      /** A part (not a complete kit): hiding it also hides every kit that uses it. */
      isPart: p.title !== null && p.st !== "Complete kits",
      action: p.action,
      device: p.device_make && p.device_model ? { make: p.device_make, model: p.device_model } : null,
      position: p.position,
      reason: p.reason,
      by: p.created_by,
      at: p.created_at,
    })),
  });
});

rulesRoutes.post("/preview", async (c) => {
  const db = c.env.DB;
  const body = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  const currentRules = mergeRules(await setting<Partial<ConnectionRules>>(db, CONNECTION_RULES_KEY));
  const currentRanking = mergeRanking(await setting<unknown>(db, RANKING_KEY));
  const currentPins = await loadPins(db);

  const r = parseRules(body.rules, currentRules);
  if ("error" in r) return c.json({ error: "bad_request", message: r.error }, 400);
  const k = parseRanking(body.ranking, currentRanking);
  if ("error" in k) return c.json({ error: "bad_request", message: k.error }, 400);
  const proposedPins: PinHide[] = [...currentPins];
  if (Array.isArray(body.addPins)) {
    for (const [i, raw] of body.addPins.entries()) {
      const p = parsePin({ reason: "preview", ...(raw as object) });
      if ("error" in p) return c.json({ error: "bad_request", message: p.error }, 400);
      proposedPins.push({ id: `preview-${i}`, kitSku: p.pin.kitSku, action: p.pin.action, device: p.pin.device, position: p.pin.position });
    }
  }
  if (Array.isArray(body.removePinIds)) {
    const remove = new Set(body.removePinIds.filter((x): x is string => typeof x === "string"));
    for (let i = proposedPins.length - 1; i >= 0; i--) if (remove.has(proposedPins[i].id)) proposedPins.splice(i, 1);
  }
  const after: BuilderOverrides = { rules: r.rules, ranking: k.ranking, pins: proposedPins };

  // One set of answers, if given (same checks as the Kit tester).
  let single: unknown = null;
  if (body.answers !== undefined) {
    const parsed = parseAnswers(body.answers);
    if ("error" in parsed) return c.json({ error: "bad_request", message: parsed.error }, 400);
    const before = await runBuilder(db, parsed.answers, "tester");
    const now = await runBuilder(db, parsed.answers, "tester", after);
    const top = (x: typeof before) => x.options.map((o) => ({ label: o.label, sku: o.sku, title: o.title }));
    single = { answers: parsed.answers, before: top(before), after: top(now), changed: JSON.stringify(top(before)) !== JSON.stringify(top(now)) };
  }

  // The devices with the most kits: how many top-3 results would change.
  // Skipped with { sample: false } (the one-shopper check on the Rules page).
  const importId = body.sample === false ? null : await getLiveImportId(db, "shopify");
  const sample = importId
    ? (
        await db
          .prepare(
            `SELECT d.make AS make, d.model AS model, count(DISTINCT i.sku) AS kits
             FROM import_products i JOIN ram_version_devices d ON d.hash = i.hash JOIN ram_product_versions v ON v.hash = i.hash
             WHERE i.import_id = ? AND v.solution_type = 'Complete kits' AND d.listed = 1
             GROUP BY d.make, d.model ORDER BY kits DESC, d.make, d.model LIMIT ?`,
          )
          .bind(importId, SAMPLE_DEVICES)
          .all<{ make: string; model: string; kits: number }>()
      ).results
    : [];
  type Top = Array<{ label: string; sku: string; title: string }>;
  const changes: Array<{ device: string; before: string[]; after: string[]; beforeTop: Top; afterTop: Top }> = [];
  for (const d of sample) {
    const a: Answers = { path: "device", device: { make: d.make, model: d.model }, market: "US" };
    const top = (x: Awaited<ReturnType<typeof runBuilder>>): Top => x.options.map((o) => ({ label: o.label, sku: o.sku, title: o.title }));
    const beforeTop = top(await runBuilder(db, a, "tester"));
    const afterTop = top(await runBuilder(db, a, "tester", after));
    const before = beforeTop.map((o) => o.sku);
    const now = afterTop.map((o) => o.sku);
    if (JSON.stringify(before) !== JSON.stringify(now)) changes.push({ device: `${d.make} ${d.model}`, before, after: now, beforeTop, afterTop });
  }

  return c.json({ single, sample: body.sample === false ? null : { devicesChecked: sample.length, changed: changes.length, changes } });
});

rulesRoutes.put("/", async (c) => {
  const db = c.env.DB;
  const body = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  if (body.rules === undefined && body.ranking === undefined) return c.json({ error: "bad_request", message: "Send rules, ranking or both." }, 400);
  const beforeRules = mergeRules(await setting<Partial<ConnectionRules>>(db, CONNECTION_RULES_KEY));
  const beforeRanking = mergeRanking(await setting<unknown>(db, RANKING_KEY));
  const r = parseRules(body.rules, beforeRules);
  if ("error" in r) return c.json({ error: "bad_request", message: r.error }, 400);
  const k = parseRanking(body.ranking, beforeRanking);
  if ("error" in k) return c.json({ error: "bad_request", message: k.error }, 400);
  const who = staff(c);
  if (body.rules !== undefined) await saveSetting(db, CONNECTION_RULES_KEY, r.rules, who);
  if (body.ranking !== undefined) await saveSetting(db, RANKING_KEY, k.ranking, who);
  await audit(db, who, "rules.save", null, { before: { rules: beforeRules, ranking: beforeRanking }, after: { rules: r.rules, ranking: k.ranking } });
  return c.json({ rules: r.rules, ranking: k.ranking });
});

rulesRoutes.post("/pins", async (c) => {
  const db = c.env.DB;
  const parsed = parsePin(await c.req.json().catch(() => null));
  if ("error" in parsed) return c.json({ error: "bad_request", message: parsed.error }, 400);
  const p = parsed.pin;
  const importId = await getLiveImportId(db, "shopify");
  const kit = importId
    ? await db
        .prepare("SELECT v.solution_type AS st FROM import_products i JOIN ram_product_versions v ON v.hash = i.hash WHERE i.import_id = ? AND i.sku = ?")
        .bind(importId, p.kitSku)
        .first<{ st: string | null }>()
    : null;
  if (!kit) return c.json({ error: "not_found", message: `${p.kitSku} isn't in RAM's live data.` }, 404);
  // Kits can be pinned or hidden. A part can be hidden (P.5, option A: that also
  // hides every kit and Builder combination that uses it), but not pinned.
  const isKit = kit.st === "Complete kits";
  if (!isKit && p.action === "pin") return c.json({ error: "bad_request", message: `${p.kitSku} is a part, not a complete kit. Only kits can be pinned; a part can be hidden.` }, 400);
  const id = crypto.randomUUID();
  const who = staff(c);
  const now = Date.now();
  const forDevice = p.device ? ` for ${p.device.make} ${p.device.model}` : "";
  await db.batch([
    db
      .prepare("INSERT INTO pins_hides (id, kit_sku, action, device_make, device_model, position, reason, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(id, p.kitSku, p.action, p.device?.make ?? null, p.device?.model ?? null, p.position ?? null, p.reason, who, now),
    ...historyStatements(db, [
      {
        at: now,
        kind: p.action === "pin" ? "pinned" : "hidden",
        ramSku: p.kitSku,
        actor: who,
        summary:
          p.action === "pin"
            ? `Staff pinned this kit${p.position ? ` at position ${p.position}` : ""}${forDevice}`
            : isKit
              ? `Staff hid this kit${forDevice}`
              : `Staff hid this part${forDevice}, and every kit that uses it`,
        details: { pinId: id, device: p.device ?? null, position: p.position ?? null, reason: p.reason },
      },
    ]),
  ]);
  await audit(db, who, `rules.${p.action}`, p.kitSku, { id, device: p.device, position: p.position, reason: p.reason });
  return c.json({ id });
});

rulesRoutes.delete("/pins/:id", async (c) => {
  const id = c.req.param("id");
  if (!/^[A-Za-z0-9-]{1,64}$/.test(id)) return c.json({ error: "not_found" }, 404);
  const db = c.env.DB;
  const row = await db.prepare("SELECT kit_sku, action, device_make, device_model, position, reason FROM pins_hides WHERE id = ?").bind(id).first();
  if (!row) return c.json({ error: "not_found", message: "That pin or hide doesn't exist." }, 404);
  const removed = row as { kit_sku: string; action: string; device_make: string | null; device_model: string | null };
  const forDevice = removed.device_make ? ` for ${removed.device_make} ${removed.device_model}` : "";
  const what = removed.action === "hide" && !(await isLiveKit(db, removed.kit_sku)) ? "part" : "kit";
  await db.batch([
    db.prepare("DELETE FROM pins_hides WHERE id = ?").bind(id),
    ...historyStatements(db, [
      {
        at: Date.now(),
        kind: removed.action === "pin" ? "unpinned" : "unhidden",
        ramSku: removed.kit_sku,
        actor: staff(c),
        summary: removed.action === "pin" ? `Staff removed the pin${forDevice}` : `Staff unhid this ${what}${forDevice}`,
        details: { pinId: id },
      },
    ]),
  ]);
  await audit(db, staff(c), "rules.unpin", String((row as { kit_sku: string }).kit_sku), { id, removed: row });
  return c.json({ removed: true });
});

