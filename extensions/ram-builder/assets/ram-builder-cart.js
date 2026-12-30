/*
 * RAM Mount Builder: puts a kit in the store's own cart. Fetched together with
 * ram-builder-steps.js. We have no cart of our own.
 *   1. Our app works the kit out again and checks its stock (v1/cart/check).
 *   2. All its lines go to Shopify in one request (cart/add.js).
 *   3. The cart is read back, so half a kit never stays there unnoticed.
 * Lines of one kit share a hidden id: names starting with "_" don't show at checkout.
 * Shoppers can read this file: never put a secret in it.
 */
(() => {
  "use strict";

  const { el, dataOf, wordsOf, appUrl, askApp } = window.gcrb;
  const TIMEOUT_MS = 15000;

  const root = () => window.Shopify?.routes?.root ?? "/";
  const call = (path, send) =>
    fetch(root() + path, {
      headers: { Accept: "application/json", ...(send && { "Content-Type": "application/json" }) },
      ...(send && { method: "POST", body: JSON.stringify(send) }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });

  /** The cart as it is now, or null when the store doesn't say. */
  async function readCart() {
    try {
      const res = await call("cart.js");
      return res.ok ? await res.json() : null;
    } catch {
      return null;
    }
  }

  /** Takes lines out again. False when they may still be there. */
  async function takeOut(keys) {
    try {
      return (await call("cart/update.js", { updates: Object.fromEntries(keys.map((key) => [key, 0])) })).ok;
    } catch {
      return false;
    }
  }

  /**
   * request: { kind: "kit", path, market, chosen, kit, without }, or { kind: "part", sku }
   * for a kit or part found by its number. Resolves with { state }:
   * "added";
   * "refused": nothing was added; `said` is Shopify's or our app's reason;
   * "failed": nothing was added, no reason known;
   * "partial": only some parts were. `missing`: their part numbers; `undo()` takes the rest out;
   * "unsure": the store didn't answer in time.
   */
  async function addLines(block, request) {
    const url = appUrl(block, "v1/cart/check");
    const check = url && (await askApp(url, request));
    if (!check) return { state: "failed" };
    if (!check.ok) return { state: "refused", said: check.message };

    let answer = null; // Null: Shopify didn't answer, so the kit may be in the cart or not.
    try {
      const res = await call("cart/add.js", { items: check.lines.map(({ id, quantity, properties }) => ({ id, quantity, properties })) });
      if (res.status < 500) answer = { ok: res.ok, said: res.ok ? null : (await res.json().catch(() => null))?.description };
    } catch {
      // Looked up in the cart below.
    }
    const refused = answer?.said ? { state: "refused", said: `${answer.said}` } : { state: "failed" };

    const id = check.lines[0].properties?._kit_id;
    if (!id) return !answer ? { state: "unsure" } : answer.ok ? { state: "added" } : refused; // One line: all or nothing.
    const cart = await readCart();
    if (!cart) return answer?.ok ? { state: "added" } : { state: "unsure" };
    const mine = cart.items.filter((item) => item.properties?._kit_id === id);
    const missing = check.lines.filter((line) => !mine.some((item) => item.variant_id === line.id && item.quantity >= line.quantity));
    if (!missing.length) return { state: "added" };
    if (!mine.length) return answer ? refused : { state: "unsure" };
    return { state: "partial", missing: missing.map((line) => line.sku), undo: () => takeOut(mine.map((item) => item.key)) };
  }

  /**
   * Shows the new cart in the theme: the number in the header, and its cart drawer,
   * opened with `opener` (the keyboard goes back there when it closes). Works with
   * themes whose drawer is made like Shopify's own (getSectionsToRender). Any other
   * theme shows the new cart on its next page; our "View cart" link is always there.
   */
  async function refreshTheme(opener) {
    const drawer = document.querySelector("cart-drawer");
    if (typeof drawer?.getSectionsToRender !== "function" || typeof drawer.renderContents !== "function") return;
    try {
      const names = drawer.getSectionsToRender().map((one) => one.section ?? one.id);
      const res = await call(`?sections=${encodeURIComponent(names.join(","))}`);
      if (!res.ok) return;
      await drawer.renderContents({ sections: await res.json() }, false);
      if (opener) drawer.open?.(opener);
    } catch (error) {
      console.warn("RAM Mount Builder: the theme's cart couldn't be refreshed.", error);
    }
  }

  /* ---------- Adding, and saying how it ended ---------- */

  const cartLink = (say) => el("a", { className: "gcrb__link", href: `${root()}cart` }, say("view_cart"));

  /** Only some parts got in: the shopper keeps them, or takes them out again. */
  async function halfKit(block, say, { missing, undo }) {
    const skus = missing.join(", ");
    const answer = await window.gcrb.popup({
      block,
      say,
      stays: true,
      title: say("partial_title"),
      text: say("partial_text", { skus }),
      actions: [
        { id: "keep", label: say("keep_rest"), kind: "second" },
        { id: "remove", label: say("remove_rest"), kind: "main", safe: true },
      ],
    });
    return answer === "remove" && (await undo()) ? [say("nothing_added")] : [say("partial_kept", { skus }), cartLink(say)];
  }

  /** What to tell the shopper: the words, and a link after them if it helps. */
  function outcome(block, say, { state, said }) {
    if (state === "added") return [say("added"), cartLink(say)];
    if (state === "unsure") return [say("add_unsure"), cartLink(say)];
    if (state === "refused") return [said.includes(say("nothing_added")) ? said : `${said} ${say("nothing_added")}`];
    const { phone, phoneHref } = dataOf(block, "start");
    return [say("add_failed"), phone && el("a", { className: "gcrb__link", href: phoneHref }, say("call", { phone }))];
  }

  /** Blocks that are adding now: { sku, paint, tell } of the screen on show. */
  const adding = new WeakMap();

  /**
   * Adds one thing at a time per block. `sku` and `title` say what it is.
   * screen: { paint(), tell(words, sku) }: draws the screen again; says how it ended, or
   * gives back false when what was added is no longer on screen. onRefused(): the
   * store or our app said no, so what is on screen may be out of date.
   */
  async function buy(block, { request, sku, title, opener, screen, onRefused }) {
    if (adding.has(block)) return; // A second click.
    const say = wordsOf(block);
    adding.set(block, { sku, ...screen });
    screen.paint();
    const got = await addLines(block, request);
    const words = got.state === "partial" ? await halfKit(block, say, got) : outcome(block, say, got);
    if (got.state === "refused") onRefused?.();
    if (["added", "partial", "unsure"].includes(got.state)) await refreshTheme(got.state === "added" && opener.isConnected ? opener : null);
    const now = adding.get(block);
    adding.delete(block);
    now.paint();
    if (now.tell(words, sku)) return;
    // The shopper went to another screen meanwhile, or is about to: they still hear how it ended.
    if (block.isConnected) window.gcrb.popup({ block, say, stays: true, title, text: words, actions: [{ id: "ok", label: say("close"), kind: "main", safe: true }] });
  }

  /** What is being added now, if anything. With `screen`: the one that is on show from now on. */
  function busyWith(block, screen) {
    const now = adding.get(block);
    if (now && screen) Object.assign(now, screen);
    return now?.sku;
  }

  window.gcrb.cart = { buy, busyWith };
})();
