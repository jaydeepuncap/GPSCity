// Reads RAM's feed file ONE PRODUCT AT A TIME (R1 import).
//
// The file is ~70 MB and a Cloudflare Worker has 128 MB of memory, so it must
// never be loaded whole. The bytes are streamed through a streaming JSON parser
// (@streamparser/json-whatwg, as in Cloudflare's own example:
// https://developers.cloudflare.com/workers/examples/streaming-json/) and each
// product is handed to `onProduct` as soon as it is complete, then dropped.
//
// Feed shape: { "metadata": { generated_at, total_products, feed_type, brand }, "products": [ ... ] }
//
// The result says whether the file was COMPLETE: it parsed to the end, had a
// header, and the number of products matches the header's total_products.
// A cut-off or broken file is reported (never thrown), so the importer can
// reject it and keep yesterday's data live. Errors thrown by `onProduct` itself
// (our own code) are NOT swallowed.

import JSONParser from "@streamparser/json-whatwg/jsonparser.js";
import type { RawRamProduct } from "./normalise";
import { logFailure } from "../lib/log";

export interface FeedHeader {
  generatedAt: string | null;
  totalProducts: number | null;
  feedType: string | null;
  brand: string | null;
}

export interface ReadFeedResult {
  header: FeedHeader | null;
  /** Products handed to onProduct */
  productsSeen: number;
  /** true only if the file parsed to the end, had a header and the counts agree */
  complete: boolean;
  /** Plain-English reasons the file is not complete (empty when complete) */
  problems: string[];
  /** Bytes read from the stream */
  bytesRead: number;
}

class OnProductError extends Error {
  constructor(readonly original: unknown) {
    super("onProduct failed");
  }
}

function toHeader(v: unknown): FeedHeader {
  const o = (typeof v === "object" && v !== null ? v : {}) as Record<string, unknown>;
  const s = (x: unknown) => (typeof x === "string" && x.trim() !== "" ? x.trim() : null);
  const n = typeof o.total_products === "number" && Number.isInteger(o.total_products) ? o.total_products : null;
  return { generatedAt: s(o.generated_at), totalProducts: n, feedType: s(o.feed_type), brand: s(o.brand) };
}

export async function readFeed(
  body: ReadableStream<Uint8Array>,
  onProduct: (product: RawRamProduct, index: number) => void | Promise<void>,
): Promise<ReadFeedResult> {
  let header: FeedHeader | null = null;
  let productsSeen = 0;
  let bytesRead = 0;
  const problems: string[] = [];

  // Count bytes on the way in (for the import report).
  const counter = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      bytesRead += chunk.byteLength;
      controller.enqueue(chunk);
    },
  });

  // keepStack:false: finished values are removed from their parent, so memory
  // holds one product at a time, not the whole products array.
  const parser = new JSONParser({ paths: ["$.metadata", "$.products.*"], keepStack: false });
  const reader = body.pipeThrough(counter).pipeThrough(parser).getReader();

  let parseError: string | null = null;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const { key, value: v } = value;
      if (key === "metadata") {
        header = toHeader(v);
      } else if (typeof key === "number") {
        try {
          await onProduct(v as RawRamProduct, productsSeen);
        } catch (err) {
          throw new OnProductError(err);
        }
        productsSeen++;
      }
    }
  } catch (err) {
    if (err instanceof OnProductError) {
      await reader.cancel().catch(() => {});
      throw err.original;
    }
    parseError = err instanceof Error ? err.message : String(err);
    logFailure("feed file", err, { productsSeen });
  }

  if (parseError !== null) {
    // The parser's technical message is in the server log only.
    problems.push(`The file is incomplete or not valid JSON (it stopped after ${productsSeen} products). Nothing was changed.`);
  }
  if (!header) {
    problems.push('The file has no "metadata" header.');
  } else if (header.totalProducts === null) {
    problems.push("The header has no product total (total_products).");
  } else if (parseError === null && header.totalProducts !== productsSeen) {
    problems.push(`The header says ${header.totalProducts} products, but the file contains ${productsSeen}.`);
  }

  return { header, productsSeen, complete: problems.length === 0, problems, bytesRead };
}
