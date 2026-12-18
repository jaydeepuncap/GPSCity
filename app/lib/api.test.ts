import { afterEach, describe, expect, test, vi } from "vitest";
import { apiDownload, apiGet, apiSend, ApiError, PLAIN_ERRORS } from "./api";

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
