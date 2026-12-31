import { afterEach, describe, expect, test, vi } from "vitest";
import { apiDownload, apiGet, apiSend, ApiError, LIST_ADDRESS_KEY, PICK_ONE_VARIANT, pickPictureId, pickVariant, PLAIN_ERRORS, variantFromPicked } from "./api";

// 10.5 (S5): the app never shows the browser's own technical text ("Failed to
// fetch", "signal timed out", "Request failed (500)"). It shows a plain
// sentence, or our server's own plain message when there is one.
// Runs in Node with a made-up App Bridge and made-up network answers.

const withAdmin = (fetchFn: typeof fetch, idToken: () => Promise<string> = async () => "fake-session-token") => {
  vi.spyOn(console, "error").mockImplementation(() => {}); // the original error is kept in the console for the developer
  vi.stubGlobal("window", { shopify: { idToken } });
  vi.stubGlobal("fetch", fetchFn);
};
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const failure = async (p: Promise<unknown>) => {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(ApiError);
  return err as ApiError;
};

describe("plain messages in the app when a request fails (10.5)", () => {
  test("no connection: a plain sentence, not 'Failed to fetch'", async () => {
    withAdmin((async () => {
      throw new TypeError("Failed to fetch");
    }) as typeof fetch);
    const err = await failure(apiGet("/products"));
    expect(err.message).toBe(PLAIN_ERRORS.offline);
    expect(err.message).not.toMatch(/fetch/i);
  });

  test("too slow: a plain sentence, not 'signal timed out'", async () => {
    withAdmin((async () => {
      throw new DOMException("signal timed out", "TimeoutError");
    }) as typeof fetch);
    expect((await failure(apiSend("POST", "/imports/run", {}))).message).toBe(PLAIN_ERRORS.timeout);
  });

  test("a server failure with no message: a plain sentence, not 'Request failed (500)'", async () => {
    withAdmin((async () => new Response("<html>Bad gateway</html>", { status: 502 })) as typeof fetch);
    const err = await failure(apiGet("/products"));
    expect(err.message).toBe(PLAIN_ERRORS.unknown);
    expect(err.status).toBe(502);
  });

  test("our server's own plain message is still shown as it is", async () => {
    withAdmin((async () => Response.json({ error: "too_large", message: "That's too much data for one request." }, { status: 413 })) as typeof fetch);
    expect((await failure(apiSend("PUT", "/products/X-1U", {}))).message).toBe("That's too much data for one request.");
  });

  test("a download that can't connect, or the sign-in check failing: plain sentences", async () => {
    withAdmin((async () => {
      throw new TypeError("NetworkError when attempting to fetch resource.");
    }) as typeof fetch);
    expect((await failure(apiDownload("/products/export"))).message).toBe(PLAIN_ERRORS.offline);
    withAdmin(
      (async () => Response.json({})) as typeof fetch,
      async () => {
        throw new Error("App Bridge: postMessage timeout");
      },
    );
    expect((await failure(apiGet("/shop"))).message).toBe(PLAIN_ERRORS.signIn);
  });
});

// "Select product": Shopify's picker in product mode (each product with its
// variants under it); exactly one variant is linked. Made-up products.
describe("Select product picks one variant of one product", () => {
  const V = (n: number) => `gid://shopify/ProductVariant/${n}`;
  test("opens Shopify's picker in product mode with variants shown, filtered to the RAM vendors", async () => {
    const picker = vi.fn(async () => [{ id: "gid://shopify/Product/1", title: "Made-up Pipe", variants: [{ id: V(11), title: "1 inch", sku: "MU-1" }] }]);
    vi.stubGlobal("window", { shopify: { resourcePicker: picker } });
    expect(await pickVariant("vendor:'RAM Mount'")).toEqual({ variantId: V(11), title: "Made-up Pipe – 1 inch", sku: "MU-1" });
    expect(picker).toHaveBeenCalledWith({ type: "product", action: "select", multiple: false, filter: { query: "vendor:'RAM Mount'", variants: true } });
  });
  test("closing the picker without choosing changes nothing", () => {
    expect(variantFromPicked(undefined)).toBeNull();
    expect(variantFromPicked([])).toBeNull();
  });
  test("a one-variant product: just the product's title", () => {
    expect(variantFromPicked([{ title: "Made-up Base", variants: [{ id: V(5), title: "Default Title", sku: null }] }])).toEqual({ variantId: V(5), title: "Made-up Base", sku: null });
  });
  test("several variants ticked, or a whole product with several variants: refused in plain words", () => {
    const err = (picked: unknown) => {
      try {
        variantFromPicked(picked);
        return null;
      } catch (e) {
        return e as ApiError;
      }
    };
    expect(err([{ title: "Made-up Pipe", variants: [{ id: V(1) }, { id: V(2) }] }])).toMatchObject({ message: PICK_ONE_VARIANT, code: "pick_one_variant" });
    expect(err([{ title: "Made-up Pipe", variants: [] }])?.message).toBe(PICK_ONE_VARIANT);
    expect(err([{ title: "A", variants: [{ id: V(1) }] }, { title: "B", variants: [{ id: V(2) }] }])?.message).toBe(PICK_ONE_VARIANT);
    expect(err([{ title: "A", variants: [{ id: "gid://shopify/Product/1" }] }])?.message).toBe(PICK_ONE_VARIANT);
  });
});

describe("Shopify's file picker (made-up answers)", () => {
  const withPicker = (answer: unknown) => {
    const invoke = vi.fn(async () => ({ complete: Promise.resolve(answer) }));
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal("window", { shopify: { intents: { invoke } } });
    return invoke;
  };
  test("asks for one picture, with the current one ticked, and gives its id", async () => {
    const invoke = withPicker({ code: "ok", data: { ids: ["gid://shopify/MediaImage/2"] } });
    expect(await pickPictureId("gid://shopify/MediaImage/1")).toBe("gid://shopify/MediaImage/2");
    expect(invoke).toHaveBeenCalledWith("pick:shopify/File", { data: { mediaTypes: ["MediaImage"], multiSelect: false, selectedFiles: ["gid://shopify/MediaImage/1"] } });
  });
  test("closed, or nothing ticked: no change", async () => {
    withPicker({ code: "closed" });
    expect(await pickPictureId()).toBeNull();
    withPicker({ code: "ok", data: { ids: [] } });
    expect(await pickPictureId()).toBeNull();
  });
  test("a failure, or outside the admin: a plain message", async () => {
    withPicker({ code: "error", message: "Internal: host 500" });
    expect((await failure(pickPictureId())).message).toBe("Shopify's file picker couldn't be opened. Try again.");
    vi.stubGlobal("window", {});
    expect((await failure(pickPictureId())).message).toMatch(/inside the Shopify admin/);
  });
});

describe("one browser tab, several stores", () => {
  test("the product list's address is kept for the same store and forgotten when another store opens", async () => {
    const kept = new Map<string, string>();
    vi.stubGlobal("sessionStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) });
    const token = (shop: string) => `x.${Buffer.from(JSON.stringify({ dest: `https://${shop}` })).toString("base64url")}.x`;
    let shop = "one-made-up.myshopify.com";
    withAdmin((async () => Response.json({})) as typeof fetch, async () => token(shop));
    // Opening the app (for any store) loads the page, and this file, afresh.
    const open = async () => {
      vi.resetModules();
      return (await import("./api")).apiGet;
    };
    await (await open())("/shop");
    kept.set(LIST_ADDRESS_KEY, "/products?search=abc");
    await (await open())("/shop");
    expect(kept.get(LIST_ADDRESS_KEY)).toBe("/products?search=abc");
    shop = "two-made-up.myshopify.com";
    await (await open())("/shop");
    expect(kept.has(LIST_ADDRESS_KEY)).toBe(false);

    // The other store opened straight on a search: that search is its own, and stays.
    kept.set(LIST_ADDRESS_KEY, "/products?search=abc");
    shop = "one-made-up.myshopify.com";
    const get = await open();
    kept.set(LIST_ADDRESS_KEY, "/products?search=own");
    await get("/shop");
    expect(kept.get(LIST_ADDRESS_KEY)).toBe("/products?search=own");
  });
});
