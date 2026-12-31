import { afterEach, describe, expect, test, vi } from "vitest";
import { clearStoreIdCache, installedStoreId } from "./store";

/** A stand-in database: the store's row, no row, or a failure. */
let reads = 0;
const db = (answer: { id: string } | null | Error) =>
  ({ prepare: () => ({ bind: () => ({ first: async () => { reads++; if (answer instanceof Error) throw answer; return answer; } }) }) }) as unknown as D1Database;
const SHOP = "made-up.myshopify.com";
afterEach(() => { clearStoreIdCache(); reads = 0; });

describe("which store a shopper's request is for", () => {
  test("read once, then kept for 30 seconds", async () => {
    expect(await installedStoreId(db({ id: "7" }), SHOP, 0)).toBe("7");
    expect(await installedStoreId(db(null), SHOP, 29_999)).toBe("7");
    expect(reads).toBe(1);
    expect(await installedStoreId(db(null), SHOP, 30_000)).toBeNull();
  });
  test("a short database failure: the last known store is used; with nothing known, the failure is passed on (not taken as 'not installed')", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await installedStoreId(db({ id: "7" }), SHOP, 0);
    expect(await installedStoreId(db(new Error("made-up failure")), SHOP, 60_000)).toBe("7");
    await expect(installedStoreId(db(new Error("made-up failure")), "other.myshopify.com", 60_000)).rejects.toThrow("made-up failure");
    log.mockRestore();
  });
  test("a store that isn't installed is looked up again each time, so a new install works at once", async () => {
    expect(await installedStoreId(db(null), SHOP, 0)).toBeNull();
    expect(await installedStoreId(db({ id: "7" }), SHOP, 1)).toBe("7");
  });
});
