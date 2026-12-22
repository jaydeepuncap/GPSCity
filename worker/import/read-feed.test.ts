import { createReadStream, existsSync } from "node:fs";
import { Readable } from "node:stream";
import { describe, expect, test } from "vitest";
import { realExpected } from "../test-support/real-expected";
import { normaliseProduct, type RawRamProduct } from "./normalise";
import { readFeed } from "./read-feed";

// MADE-UP feed files only, except the last test, which reads RAM's real file
// from a path on the developer's own computer (RAM_FEED_FILE) and is skipped
// when it isn't there (e.g. GitHub CI). Client data never enters the repo:
// its expected answers come from the private REAL_EXPECTED_FILE.

const fakeProduct = (sku: string, title = "RAM® Test Mount™") => ({
  handle: sku,
  title,
  variants: [{ sku, barcode: "0000" + sku.length, price: "1.00", metafields: [] }],
});

function feedText(products: unknown[], total: number | null = products.length): string {
  const metadata: Record<string, unknown> = { generated_at: "2026-10-28T02:01:09-07:00", feed_type: "products", brand: "RAM Mounts" };
  if (total !== null) metadata.total_products = total;
  return JSON.stringify({ metadata, products }, null, 2);
}

/** Stream text in tiny chunks, so values and multi-byte characters (®, ™) are split across chunks. */
function streamOf(text: string, chunkSize = 7): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(text);
  let i = 0;
  return new ReadableStream({
    pull(controller) {
      if (i >= bytes.length) return controller.close();
      controller.enqueue(bytes.slice(i, i + chunkSize));
      i += chunkSize;
    },
  });
}

async function collect(text: string, chunkSize?: number) {
  const seen: RawRamProduct[] = [];
  const result = await readFeed(streamOf(text, chunkSize), (p) => {
    seen.push(p);
  });
  return { result, seen };
}

describe("readFeed", () => {
  test("a normal file: header read, every product handed over in order, complete", async () => {
    const text = feedText([fakeProduct("A-1U"), fakeProduct("B-2U"), fakeProduct("C-3U")]);
    const { result, seen } = await collect(text);
    expect(result.complete).toBe(true);
    expect(result.problems).toEqual([]);
    expect(result.header).toEqual({ generatedAt: "2026-10-28T02:01:09-07:00", totalProducts: 3, feedType: "products", brand: "RAM Mounts" });
    expect(result.productsSeen).toBe(3);
    expect(result.bytesRead).toBe(new TextEncoder().encode(text).length);
    expect(seen.map((p) => p.variants?.[0].sku)).toEqual(["A-1U", "B-2U", "C-3U"]);
    // Characters split across chunks are rebuilt correctly.
    expect(seen[0].title).toBe("RAM® Test Mount™");
  });

  test("a file cut off halfway is reported as incomplete, not thrown", async () => {
    const text = feedText([fakeProduct("A-1U"), fakeProduct("B-2U"), fakeProduct("C-3U")]);
    const cut = text.slice(0, Math.floor(text.length * 0.6));
    const { result, seen } = await collect(cut);
    expect(result.complete).toBe(false);
    expect(result.problems.join(" ")).toMatch(/incomplete or not valid JSON/);
    expect(seen.length).toBeLessThan(3);
  });

  test("a file with fewer products than its header says is incomplete", async () => {
    const { result } = await collect(feedText([fakeProduct("A-1U"), fakeProduct("B-2U")], 5));
    expect(result.complete).toBe(false);
    expect(result.problems).toEqual(["The header says 5 products, but the file contains 2."]);
  });

  test("a file with no header, or no product total, is incomplete", async () => {
    const noHeader = await collect(JSON.stringify({ products: [fakeProduct("A-1U")] }));
    expect(noHeader.result.complete).toBe(false);
    expect(noHeader.result.problems).toEqual(['The file has no "metadata" header.']);
    const noTotal = await collect(feedText([fakeProduct("A-1U")], null));
    expect(noTotal.result.complete).toBe(false);
    expect(noTotal.result.problems).toEqual(["The header has no product total (total_products)."]);
  });

  test("an empty file is incomplete", async () => {
    const { result } = await collect("");
    expect(result.complete).toBe(false);
    expect(result.productsSeen).toBe(0);
  });

  test("an error in our own product handler is NOT hidden as a bad file", async () => {
    const text = feedText([fakeProduct("A-1U"), fakeProduct("B-2U")]);
    await expect(
      readFeed(streamOf(text), (_p, i) => {
        if (i === 1) throw new Error("handler bug");
      }),
    ).rejects.toThrow("handler bug");
  });
});

// ---- Real RAM file (local only) ----
const realFile = process.env.RAM_FEED_FILE;
const haveRealFile = !!realFile && existsSync(realFile);

describe.skipIf(!haveRealFile)("RAM's real feed file (RAM_FEED_FILE)", () => {
  test(
    "streams all products, header matches, every product cleans",
    async () => {
      const body = Readable.toWeb(createReadStream(realFile!, { highWaterMark: 64 * 1024 })) as ReadableStream<Uint8Array>;
      let cleanErrors = 0;
      let peakHeapMb = 0;
      const started = Date.now();
      const result = await readFeed(body, (raw, i) => {
        if (!normaliseProduct(raw).ok) cleanErrors++;
        if (i % 250 === 0) peakHeapMb = Math.max(peakHeapMb, process.memoryUsage().heapUsed / 1e6);
      });
      const seconds = (Date.now() - started) / 1000;
      console.log(
        `[real feed] ${result.productsSeen} products, ${(result.bytesRead / 1e6).toFixed(1)} MB in ${seconds.toFixed(1)} s, ` +
          `peak JS heap ~${peakHeapMb.toFixed(0)} MB (Node on this computer, not Cloudflare)`,
      );
      expect(result.problems).toEqual([]);
      expect(result.complete).toBe(true);
      expect(result.header?.totalProducts).toBe(realExpected("feed.products"));
      expect(result.productsSeen).toBe(realExpected("feed.products"));
      expect(cleanErrors).toBe(0);
    },
    120_000,
  );
});
