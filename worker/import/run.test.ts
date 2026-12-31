import { createReadStream, existsSync } from "node:fs";
import { Readable } from "node:stream";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { addStore, openLocalDb, type LocalDb } from "../test-support/local-db";
import { runImport } from "./run";
import { pruneImports, rollBack } from "./switch";
import { getLiveImportId } from "./write";
import { realFeedCounts } from "../test-support/real-expected";

// Whole import runs on a real local D1, with MADE-UP feed files.
// Covers acceptance tests H (a staff correction survives) and I (a cut-off or
// half-empty file is rejected and yesterday's data stays live).

let local: LocalDb;
beforeAll(async () => {
  local = await openLocalDb();
  await addStore(local.db);
}, 60_000);
afterAll(async () => {
  await local?.close();
});

/** A made-up feed of `n` products: every 4th one is a kit of the next 3. */
function feed(n: number, opts: { total?: number; titleSuffix?: string; picture?: string } = {}): string {
  const products = Array.from({ length: n }, (_, i) => {
    const sku = `P-${String(i).padStart(4, "0")}U`;
    const isKit = i % 4 === 0;
    const metafields: Array<{ namespace: string; key: string; value: unknown }> = [
      { namespace: "ss_context", key: "solution_type", value: isKit ? "Complete kits" : "Components" },
      { namespace: "ss_context", key: "device_make_model", value: `Phone>Acme>Model ${i % 50}` },
    ];
    if (isKit) {
      const parts: Record<string, string> = {};
      for (let j = 1; j <= 3 && i + j < n; j++) parts[`P-${String(i + j).padStart(4, "0")}U`] = "1";
      metafields.push({ namespace: "variant_attrs", key: "components", value: parts });
    }
    // Made-up picture links (second listed, first by position), only when asked for.
    const images = opts.picture
      ? [
          { alt: "", position: 2, src: `https://images.example.test/${sku}-${opts.picture}-back.jpg` },
          { alt: "", position: 1, src: `https://images.example.test/${sku}-${opts.picture}.jpg` },
        ]
      : undefined;
    return { handle: sku, title: `Product ${i}${opts.titleSuffix ?? ""}`, tags: [], images, variants: [{ sku, barcode: String(100000000000 + i), price: "1", metafields }] };
  });
  return JSON.stringify({ metadata: { generated_at: "2026-12-16T02:00:00-08:00", total_products: opts.total ?? n }, products });
}

const stream = (text: string) => new Response(text).body as ReadableStream<Uint8Array>;
const run = (text: string, startedBy = "test") => runImport(local.db, stream(text), { feedType: "shopify", source: "file", startedBy });
const live = () => getLiveImportId(local.db, "shopify");
const status = async (id: string) => (await local.db.prepare("SELECT status FROM feed_imports WHERE id = ?").bind(id).first<{ status: string }>())?.status;

describe("full import runs (local D1)", () => {
  let night1 = "";

  test("a good file goes live", async () => {
    const r = await run(feed(200));
    expect(r.status).toBe("live");
    expect(r.validation?.blocking).toEqual([]);
    expect(await live()).toBe(r.importId);
    night1 = r.importId;
  });

  test("I: a CUT-OFF file is rejected and yesterday's data stays live", async () => {
    const text = feed(200, { titleSuffix: " v2" });
    const r = await run(text.slice(0, Math.floor(text.length / 2)));
    expect(r.status).toBe("rejected");
    expect(r.validation?.blocking.join(" ")).toMatch(/incomplete or not valid JSON/);
    expect(await live()).toBe(night1);
    expect(await status(r.importId)).toBe("rejected");
  });

  test("I: a HALF-EMPTY file (complete, but half the products) is rejected and yesterday's data stays live", async () => {
    const r = await run(feed(100));
    expect(r.status).toBe("rejected");
    expect(r.validation?.blocking.join(" ")).toMatch(/Products dropped from 200 to 100/);
    expect(await live()).toBe(night1);
  });

  test("H: a staff correction is still there after the next import, a roll back and a tidy-up", async () => {
    await local.db
      .prepare("INSERT INTO corrections (shop_id, id, sku, field, value_json, reason, created_by) VALUES ('1', 'corr-1', 'P-0001U', 'ballSize', '\"C\"', 'test', 'staff-1')")
      .run();

    const night2 = await run(feed(200, { titleSuffix: " v2" }));
    expect(night2.status).toBe("live");
    expect(night2.summary?.changed).toBe(200);
    expect(await live()).toBe(night2.importId);

    await rollBack(local.db, night1, { actor: "staff-1", shopId: "1" });
    expect(await live()).toBe(night1);
    expect(await status(night2.importId)).toBe("rolled_back");

    await pruneImports(local.db, "shopify", 1);
    const corr = await local.db.prepare("SELECT sku, field, value_json FROM corrections WHERE id = 'corr-1'").first();
    expect(corr).toEqual({ sku: "P-0001U", field: "ballSize", value_json: '"C"' });
  });

  test("tidy-up never deletes the live import and removes versions no import uses", async () => {
    // After pruning to 1, only the live import (night1) remains.
    const imports = await local.db.prepare("SELECT id, status FROM feed_imports").all<{ id: string; status: string }>();
    expect(imports.results.map((r) => r.status)).toEqual(["live"]);
    const unused = await local.db
      .prepare("SELECT count(*) n FROM ram_product_versions v WHERE NOT EXISTS (SELECT 1 FROM import_products i WHERE i.hash = v.hash)")
      .first<{ n: number }>();
    expect(unused?.n).toBe(0);
    // The live import still has all its products and their device rows.
    const n = await local.db.prepare("SELECT count(*) n FROM import_products WHERE import_id = ?").bind(imports.results[0].id).first<{ n: number }>();
    expect(n?.n).toBe(200);
  });

  test("roll back refuses an import that never went live", async () => {
    const rejected = await run(feed(10));
    expect(rejected.status).toBe("rejected");
    await expect(rollBack(local.db, rejected.importId, { actor: "staff-1", shopId: "1" })).rejects.toThrow(/only an earlier live import/);
  });

  test("a second import of the same feed can't start while one is in progress", async () => {
    await local.db.prepare("INSERT INTO feed_imports (id, feed_type, source, status) VALUES ('busy', 'shopify', 'file', 'running')").run();
    await expect(run(feed(200))).rejects.toThrow(/still in progress/);
    await local.db.prepare("DELETE FROM feed_imports WHERE id = 'busy'").run();
  });

  test("RAM's first picture is saved with each product, and a changed picture is not a RAM change", async () => {
    const picOf = async (importId: string, sku: string) =>
      (await local.db.prepare("SELECT image_url FROM import_products WHERE import_id = ? AND sku = ?").bind(importId, sku).first<{ image_url: string | null }>())?.image_url;
    const ramChanges = async () => (await local.db.prepare("SELECT count(*) AS n FROM product_history WHERE kind = 'ram_changed'").first<{ n: number }>())!.n;
    const a = await run(feed(200, { picture: "a" }));
    expect(a.status).toBe("live");
    expect(await picOf(a.importId, "P-0001U")).toBe("https://images.example.test/P-0001U-a.jpg");
    const changesBefore = await ramChanges();
    const b = await run(feed(200, { picture: "b" }));
    expect(b.status).toBe("live");
    expect(b.summary).toMatchObject({ newVersions: 0, changed: 0, added: 0, removed: 0 });
    expect(await ramChanges()).toBe(changesBefore);
    expect(await picOf(b.importId, "P-0001U")).toBe("https://images.example.test/P-0001U-b.jpg");
    expect(await picOf(a.importId, "P-0001U")).toBe("https://images.example.test/P-0001U-a.jpg"); // each import keeps its own (roll back = old pictures)
    const c = await run(feed(200));
    expect(await picOf(c.importId, "P-0001U")).toBeNull(); // no pictures in the file: none
  });

  test("audit log records go-live, rejections and the roll back", async () => {
    const actions = await local.db.prepare("SELECT action FROM audit_log ORDER BY at").all<{ action: string }>();
    const list = actions.results.map((a) => a.action);
    expect(list).toContain("import.live");
    expect(list).toContain("import.rejected");
    expect(list).toContain("import.rollback");
  });
});

// ---- Real RAM file (local only) ----
const realFile = process.env.RAM_FEED_FILE;
describe.skipIf(!realFile || !existsSync(realFile))("RAM's real feed: whole run (RAM_FEED_FILE)", () => {
  test(
    "goes live with the expected counts (answers in the private file)",
    async () => {
      const body = Readable.toWeb(createReadStream(realFile!)) as ReadableStream<Uint8Array>;
      const started = Date.now();
      const r = await runImport(local.db, body, { feedType: "sellable", source: "file", startedBy: "test" });
      console.log(`[real feed run] ${r.status} in ${((Date.now() - started) / 1000).toFixed(1)} s; warnings: ${JSON.stringify(r.validation?.warnings)}`);
      expect(r.status).toBe("live");
      // RAM's pictures were saved, all as https links (no counts from RAM's file here).
      const pics = await local.db
        .prepare("SELECT count(image_url) AS saved, sum(image_url IS NOT NULL AND image_url NOT LIKE 'https://%') AS bad FROM import_products WHERE import_id = ?")
        .bind(r.importId)
        .first<{ saved: number; bad: number | null }>();
      expect(pics!.saved).toBeGreaterThan(0);
      expect(pics!.bad ?? 0).toBe(0);
      expect(r.summary?.counts).toMatchObject(realFeedCounts());
    },
    600_000,
  );
});
