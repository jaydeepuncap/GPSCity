// Admin API for the Kit tester screen (R11). Mounted under /api/tester, behind
// the App Bridge session-token check.
//
//   GET  /api/tester/choices  → what the form offers, from RAM's live import:
//                               devices (brand + model), device types, vehicles,
//                               locations, each with how many products/kits
//   POST /api/tester/run      → run the engine as the Kit tester (assembled kits
//                               visible): options, full ranked list, near-
//                               duplicates, rejections with reasons, counts, notes
//   POST /api/tester/step     → "Question by question" (R4a/R11): the next question
//                               of the published list, its answers with counts,
//                               the breadcrumb, why questions were skipped or
//                               answered automatically, and at the end the
//                               Builder's results limited to the kits left
//                               (Component path: the matching loose parts).
//                               flow: "draft" uses the saved draft instead (admin
//                               screen 9). byQuestion { questionId: answerId }
//                               instead of chosen: the answers are applied in the
//                               order this list asks its questions, so the same
//                               answers can be tried on the live list and the draft.

import { Hono } from "hono";
import type { HonoEnv } from "../env";
import { shopIdOf } from "../lib/store";
import { getLiveImportId } from "../import/write";
import { runBuilder } from "../builder/engine-data";
import { getFactsData } from "../builder/question-facts-data";
import { getDraft, getPublishedFlow } from "../builder/question-flow-store";
import { otherOptionsFor, stepResults } from "../builder/shopper-view";
import { MAX_ANSWERS, nextStep, type ChosenAnswer } from "../../engine/questions/next-step";
import type { Answers, Market, PathName } from "../../engine/types";

const PATHS: PathName[] = ["device", "vehicle", "component", "push_to_talk", "other"];
const MARKETS: Market[] = ["US", "CA"];

const text = (v: unknown, max: number): string | null => (typeof v === "string" && v.trim() && v.trim().length <= max ? v.trim() : null);

/** Check and clean the tester's answers. Returns a plain-English error instead of guessing. */
export function parseAnswers(body: unknown): { answers: Answers } | { error: string } {
  if (typeof body !== "object" || body === null) return { error: "Send the answers as JSON." };
  const b = body as Record<string, unknown>;
  if (!PATHS.includes(b.path as PathName)) return { error: `path must be one of: ${PATHS.join(", ")}.` };
  if (!MARKETS.includes(b.market as Market)) return { error: "market must be US or CA." };
  const a: Answers = { path: b.path as PathName, market: b.market as Market };

  if (b.device != null) {
    const d = b.device as Record<string, unknown>;
    const make = text(d?.make, 100);
    const model = text(d?.model, 150);
    if (!make || !model) return { error: "device needs a brand (make) and a model." };
    a.device = { make, model };
  }
  if (b.deviceType != null) {
    const t = text(b.deviceType, 60);
    if (!t) return { error: "deviceType must be a short name, e.g. Laptop." };
    a.deviceType = t;
  }
  if (b.vehicle != null) {
    const v = b.vehicle as Record<string, unknown>;
    const make = text(v?.make, 100);
    const model = text(v?.model, 150);
    const year = Number(v?.year);
    if (!make || !model || !Number.isInteger(year) || year < 1900 || year > 2100) return { error: "vehicle needs a year (1900–2100), a brand and a model." };
    a.vehicle = { year, make, model };
  }
  if (b.location != null) {
    const l = b.location as Record<string, unknown>;
    const area = text(l?.area, 100);
    const spot = l?.spot == null ? null : text(l.spot, 100);
    if (!area || (l?.spot != null && !spot)) return { error: "location needs an area, and optionally a spot." };
    a.location = { area, spot };
  }
  if (b.drillingOk != null) {
    if (typeof b.drillingOk !== "boolean") return { error: "drillingOk must be true, false or left out." };
    a.drillingOk = b.drillingOk;
  }
  if (a.path === "device" && !a.device && !a.deviceType) return { error: "The Device path needs a device or a device type." };
  if (a.path === "vehicle" && !a.vehicle) return { error: "The Vehicle path needs a vehicle." };
  return { answers: a };
}

export const testerRoutes = new Hono<HonoEnv>();

testerRoutes.get("/choices", async (c) => {
  const db = c.env.DB;
  const importId = await getLiveImportId(db, "shopify");
  if (!importId) return c.json({ liveImportId: null, devices: [], deviceTypes: [], vehicles: [], locations: [] });

  const devices = await db
    .prepare(
      `SELECT d.make AS make, d.model AS model, group_concat(DISTINCT d.types) AS types,
              count(DISTINCT i.sku) AS products,
              count(DISTINCT CASE WHEN v.solution_type = 'Complete kits' THEN i.sku END) AS kits
       FROM import_products i
       JOIN ram_version_devices d ON d.hash = i.hash
       JOIN ram_product_versions v ON v.hash = i.hash
       WHERE i.import_id = ? AND d.listed = 1
       GROUP BY d.make, d.model ORDER BY d.make, d.model`,
    )
    .bind(importId)
    .all<{ make: string; model: string; types: string | null; products: number; kits: number }>();

  const deviceTypes = await db
    .prepare(
      `SELECT j.value AS type, count(DISTINCT i.sku) AS products,
              count(DISTINCT CASE WHEN v.solution_type = 'Complete kits' THEN i.sku END) AS kits
       FROM import_products i JOIN ram_product_versions v ON v.hash = i.hash, json_each(v.data_json, '$.deviceTypes') j
       WHERE i.import_id = ? GROUP BY j.value ORDER BY j.value`,
    )
    .bind(importId)
    .all<{ type: string; products: number; kits: number }>();

  const vehicles = await db
    .prepare(
      `SELECT v.make AS make, v.model AS model, min(v.year_from) AS year_from, max(v.year_to) AS year_to, count(DISTINCT i.sku) AS products
       FROM import_products i JOIN ram_version_vehicles v ON v.hash = i.hash
       WHERE i.import_id = ? AND v.year_from IS NOT NULL
       GROUP BY v.make, v.model ORDER BY v.make, v.model`,
    )
    .bind(importId)
    .all<{ make: string; model: string; year_from: number; year_to: number; products: number }>();

  const locations = await db
    .prepare(
      `SELECT l.area AS area, l.spot AS spot, count(DISTINCT i.sku) AS products,
              count(DISTINCT CASE WHEN v.solution_type = 'Complete kits' THEN i.sku END) AS kits
       FROM import_products i JOIN ram_version_locations l ON l.hash = i.hash JOIN ram_product_versions v ON v.hash = i.hash
       WHERE i.import_id = ? GROUP BY l.area, l.spot ORDER BY l.area, l.spot`,
    )
    .bind(importId)
    .all<{ area: string; spot: string; products: number; kits: number }>();

  return c.json({
    liveImportId: importId,
    devices: devices.results.map((d) => ({
      make: d.make,
      model: d.model,
      types: [...new Set((d.types ?? "").split(/[|,]/).filter(Boolean))],
      products: d.products,
      kits: d.kits,
    })),
    deviceTypes: deviceTypes.results,
    vehicles: vehicles.results.map((v) => ({ make: v.make, model: v.model, yearFrom: v.year_from, yearTo: v.year_to, products: v.products })),
    locations: locations.results.map((l) => ({ area: l.area, spot: l.spot || null, products: l.products, kits: l.kits })),
  });
});

testerRoutes.post("/run", async (c) => {
  const parsed = parseAnswers(await c.req.json().catch(() => null));
  if ("error" in parsed) return c.json({ error: "bad_request", message: parsed.error }, 400);
  const started = Date.now();
  const result = await runBuilder(c.env.DB, shopIdOf(c), parsed.answers, "tester");
  return c.json({ answers: parsed.answers, ...result, tookMs: Date.now() - started });
});

/** Check the tester's "question by question" request. Answer ids are checked by the question rules themselves. */
export interface StepRequest {
  path: string;
  market: Market;
  chosen: ChosenAnswer[];
  /** "draft": the saved draft instead of the published list (left out = published) */
  flow?: "draft";
  /** Answers by question, applied in the order this list asks them (instead of chosen) */
  byQuestion?: Record<string, string>;
}

export function parseStepRequest(body: unknown): StepRequest | { error: string } {
  if (typeof body !== "object" || body === null) return { error: "Send the request as JSON." };
  const b = body as Record<string, unknown>;
  const path = text(b.path, 40);
  if (!path) return { error: "path must be a path name, e.g. device." };
  if (!MARKETS.includes(b.market as Market)) return { error: "market must be US or CA." };
  const raw = b.chosen ?? [];
  if (!Array.isArray(raw)) return { error: "chosen must be a list of answers." };
  if (raw.length > MAX_ANSWERS) return { error: `chosen can hold at most ${MAX_ANSWERS} answers.` };
  const chosen: ChosenAnswer[] = [];
  for (const x of raw) {
    const a = x as Record<string, unknown>;
    const question = text(a?.question, 100);
    const option = text(a?.option, 200);
    if (!question || !option) return { error: "Each answer needs a question id and an answer id." };
    chosen.push({ question, option });
  }
  const flow = b.flow ?? "live";
  if (flow !== "live" && flow !== "draft") return { error: 'flow must be "live" or "draft".' };
  let byQuestion: Record<string, string> | undefined;
  if (b.byQuestion !== undefined) {
    if (typeof b.byQuestion !== "object" || b.byQuestion === null || Array.isArray(b.byQuestion)) return { error: "byQuestion must map question ids to answer ids." };
    if (raw.length) return { error: "Send chosen or byQuestion, not both." };
    const entries = Object.entries(b.byQuestion as Record<string, unknown>);
    if (entries.length > MAX_ANSWERS) return { error: `byQuestion can hold at most ${MAX_ANSWERS} answers.` };
    byQuestion = {};
    for (const [k, v] of entries) {
      const question = text(k, 100);
      const option = text(v, 200);
      if (!question || !option) return { error: "Each answer needs a question id and an answer id." };
      byQuestion[question] = option;
    }
  }
  return { path, market: b.market as Market, chosen, ...(flow === "draft" ? { flow } : {}), ...(byQuestion ? { byQuestion } : {}) };
}

/**
 * Answers this list won't use: questions it skipped, hid or answered by
 * itself, or doesn't have. Questions it simply hasn't reached yet aren't
 * listed (it may ask them later, in its own order).
 */
function unusedAnswers(byQuestion: Record<string, string>, chosen: ChosenAnswer[], notOffered: string | undefined, step: ReturnType<typeof nextStep>): string[] {
  const trail = step.status === "error" ? (step.screen?.trail ?? []) : step.trail;
  return Object.keys(byQuestion).filter((q) => {
    if (q === notOffered || chosen.some((c) => c.question === q)) return false;
    const t = trail.find((x) => x.question === q);
    return !t || t.outcome === "skipped" || t.outcome === "hidden" || t.outcome === "automatic";
  });
}

testerRoutes.post("/step", async (c) => {
  const parsed = parseStepRequest(await c.req.json().catch(() => null));
  if ("error" in parsed) return c.json({ error: "bad_request", message: parsed.error }, 400);
  const started = Date.now();
  const db = c.env.DB;
  const [published, data, draft] = await Promise.all([getPublishedFlow(db, shopIdOf(c)), getFactsData(db, shopIdOf(c)), parsed.flow === "draft" ? getDraft(db, shopIdOf(c)) : null]);
  if (parsed.flow === "draft" && !draft?.draft) return c.json({ error: "no_draft", message: "There's no saved draft to try." }, 409);
  const flow = parsed.flow === "draft" ? draft!.draft!.flow : published.flow;
  const input = { flow, path: parsed.path, facts: data.facts[parsed.market], enabledPaths: data.settings.enabledPaths };

  // By question: give this list each answer when it asks that question.
  let chosen = parsed.chosen;
  let notOffered: { question: string; title: string; option: string } | null = null;
  if (parsed.byQuestion) {
    chosen = [];
    for (let i = 0; i <= MAX_ANSWERS; i++) {
      const s = nextStep({ ...input, chosen });
      if (s.status !== "question") break;
      const want = parsed.byQuestion[s.question.id];
      if (want === undefined) break;
      if (!s.question.options.some((o) => o.id === want)) {
        notOffered = { question: s.question.id, title: s.question.title, option: want };
        break;
      }
      chosen.push({ question: s.question.id, option: want });
    }
  }
  const step = nextStep({ ...input, chosen });

  // At the end: what a shopper would get (shared with the storefront: builder/shopper-view.ts).
  const { results, parts } = await stepResults(db, shopIdOf(c), step, parsed.path, data.facts[parsed.market]);

  return c.json({
    request: parsed,
    flow:
      parsed.flow === "draft"
        ? { version: null, source: "draft", revision: draft!.draft!.revision, basedOnVersion: draft!.draft!.basedOnVersion }
        : { version: published.version, source: published.source },
    chosen,
    notOffered,
    unused: parsed.byQuestion ? unusedAnswers(parsed.byQuestion, chosen, notOffered?.question, step) : [],
    liveImportId: data.liveImportId,
    factsNotes: data.facts[parsed.market].notes,
    step,
    results,
    parts,
    tookMs: Date.now() - started,
  });
});

/**
 * P9: which kit and part "See other options" is for (the rest is a step request).
 * The kit is looked up again on the server; nothing else about it is taken from the request.
 */
export function parseOptionsRequest(body: unknown): (StepRequest & { kit: string; part: string }) | { error: string } {
  const step = parseStepRequest(body);
  if ("error" in step) return step;
  if (step.flow || step.byQuestion) return { error: "Other options use the published question list and chosen answers." };
  const b = body as Record<string, unknown>;
  const kit = text(b.kit, 200);
  const part = text(b.part, 100);
  if (!kit || !part) return { error: "Say which kit (kit) and which of its parts (part)." };
  return { ...step, kit, part };
}

/** P9 staff preview: other options for a part of any kit in the list (follows Settings → Assembled kits). */
testerRoutes.post("/options", async (c) => {
  const parsed = parseOptionsRequest(await c.req.json().catch(() => null));
  if ("error" in parsed) return c.json({ error: "bad_request", message: parsed.error }, 400);
  const db = c.env.DB;
  const [published, data] = await Promise.all([getPublishedFlow(db, shopIdOf(c)), getFactsData(db, shopIdOf(c))]);
  const facts = data.facts[parsed.market];
  const step = nextStep({ flow: published.flow, path: parsed.path, facts, chosen: parsed.chosen, enabledPaths: data.settings.enabledPaths });
  const out = await otherOptionsFor(db, shopIdOf(c), step, facts, parsed.kit, parsed.part, "tester");
  if (out.kind === "not_results") return c.json({ error: "not_results", message: "These answers don't end with results yet." }, 409);
  if (out.kind === "kit_not_shown") return c.json({ error: "kit_not_found", message: `${parsed.kit} isn't in the results for these answers.` }, 404);
  if (out.kind === "unavailable") {
    return c.json({ available: false, message: 'Other options are off: Settings → Assembled kits is "Off".' });
  }
  return c.json({ available: true, shoppersSeeThem: data.settings.assembledKits === "live", kit: { sku: out.kit.sku, title: out.kit.title }, ...out.result });
});