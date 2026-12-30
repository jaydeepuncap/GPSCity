import { describe, expect, test, vi } from "vitest";
import type { AdminGql } from "../matching/bulk";
import { readPicture } from "./answer-picture";

// Made-up answers from Shopify only.
const ID = "gid://shopify/MediaImage/123";
const URL_OK = "https://cdn.shopify.com/s/files/1/0001/files/boat.png?v=17";
const shopify = (node: unknown) => vi.fn(async () => ({ node })) as unknown as AdminGql;

describe("reading the picture staff chose", () => {
  test("a ready picture: its id and address", async () => {
    expect(await readPicture(shopify({ id: ID, fileStatus: "READY", image: { url: URL_OK } }), ID)).toEqual({ status: "ok", picture: { id: ID, url: URL_OK } });
  });
  test("an id that isn't a picture's never reaches Shopify", async () => {
    const gql = shopify(null);
    for (const id of ["", "123", "gid://shopify/Product/1", "gid://shopify/GenericFile/1", `${ID}?x=1`]) expect((await readPicture(gql, id)).status).toBe("bad_request");
    expect(gql).not.toHaveBeenCalled();
  });
  test("missing, failed, still being prepared, or not on Shopify's picture servers", async () => {
    expect((await readPicture(shopify(null), ID)).status).toBe("not_found");
    expect((await readPicture(shopify({}), ID)).status).toBe("not_found");
    expect((await readPicture(shopify({ id: ID, fileStatus: "FAILED", image: null }), ID)).status).toBe("not_found");
    expect((await readPicture(shopify({ id: ID, fileStatus: "PROCESSING", image: null }), ID)).status).toBe("not_ready");
    expect((await readPicture(shopify({ id: ID, fileStatus: "READY", image: { url: "https://example.com/a.png" } }), ID)).status).toBe("bad_request");
  });
});
