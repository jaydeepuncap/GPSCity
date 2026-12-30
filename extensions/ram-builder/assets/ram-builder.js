/*
 * RAM Mount Builder: storefront script. Plain JavaScript, no libraries.
 * Shoppers can read this file: never put a secret in it.
 *
 * This file: the start screen, the pieces it shares with the questions (button,
 * choice card, tooltip, error box) and the connection check (theme editor only).
 * The questions are in ram-builder-steps.js, with their pieces and drawings in
 * -pieces.js and -pictures.js, and the part-number results in -search.js: fetched only
 * when a shopper starts, searches or opens a link.
 */
(() => {
  "use strict";

  if (window.gcrb) return; // Two blocks on one page still load this once.

  const TIMEOUT_MS = 8000;
  let lastId = 0;
  const newId = (name) => `gcrb-${name}-${++lastId}`;

  /* ---------- Small helpers ---------- */

  /** Makes an element. Text always goes in as text, never as HTML. */
  function el(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    for (const [name, value] of Object.entries(props)) {
      if (value === undefined || value === null || value === false) continue;
      if (name.startsWith("on")) node.addEventListener(name.slice(2), value);
      else node.setAttribute(name === "className" ? "class" : name, value === true ? "" : value);
    }
    node.append(...children.filter((child) => child !== undefined && child !== null && child !== false));
    return node;
  }

  // Line icons on a 24 x 24 grid, redrawn to match Figma's.
  const ICONS = {
    search: "M17 17l4 4M19 11a8 8 0 1 1-16 0 8 8 0 0 1 16 0z",
    help: "M9 9a3 3 0 1 1 4.5 2.6c-1 .6-1.5 1.2-1.5 2.4M12 17.5v.01",
    picture: "M4 4h16v16H4zM4 16l5-5 4 4 2-2 5 5M15.5 9v.01",
  };

  /** An icon by name, or a drawing: `d` on a grid of `size`. */
  function icon(name, d = ICONS[name], size = 24) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    svg.setAttribute("viewBox", `0 0 ${size} ${size}`);
    svg.setAttribute("class", `gcrb__icon gcrb__icon--${name}`);
    svg.setAttribute("aria-hidden", "true");
    path.setAttribute("d", d);
    svg.append(path);
    return svg;
  }

  /** What the block's Liquid wrote for the script. {} if it can't be read. */
  function dataOf(block, name) {
    try {
      return JSON.parse(block.querySelector(`[data-gcrb-${name}]`).textContent);
    } catch {
      return {}; // Buttons without words are still better than no Builder at all.
    }
  }

  /** Our fixed words, from the language file (see the block's Liquid). */
  function wordsOf(block) {
    const words = dataOf(block, "words");
    /** say("choose_first", { name: "make" }) gives "Choose a make first". */
    return (key, values = {}) => (words[key] ?? "").replace(/\[(\w+)\]/g, (_, name) => values[name] ?? "");
  }

  /* ---------- Button ---------- */

  /** kind: "main" (black) or "second" (white with a black outline). */
  function button({ label, kind = "main", disabled = false, onClick }) {
    return el("button", { type: "button", className: `gcrb__button gcrb__button--${kind}`, disabled, onclick: onClick }, label);
  }

  /* ---------- Tooltip ---------- */

  /**
   * The "?" with a small note. Opens on hover, keyboard focus and tap; Esc or a
   * tap elsewhere closes it (WCAG 2.2, 1.4.13).
   */
  function tooltip({ label, text }) {
    const id = newId("tip");
    const note = el("span", { className: "gcrb__tip-note", role: "tooltip", id }, text);
    const mark = el("button", { type: "button", className: "gcrb__tip-button", "aria-label": label, "aria-describedby": id }, icon("help"));
    const tip = el("span", { className: "gcrb__tip" }, mark, note);

    const outside = (event) => {
      if (!tip.contains(event.target)) close();
    };
    const escape = (event) => {
      if (event.key !== "Escape") return;
      event.stopPropagation(); // Close the note only, not a pop-up behind it.
      event.preventDefault();
      close();
    };
    function open() {
      if (tip.classList.contains("gcrb__tip--open")) return;
      tip.classList.add("gcrb__tip--open");
      document.addEventListener("pointerdown", outside, true);
      document.addEventListener("keydown", escape, true);
      // Keep it on the screen: slide it sideways, or put it below the "?".
      note.style.removeProperty("--gcrb-shift");
      tip.classList.remove("gcrb__tip--below");
      const box = note.getBoundingClientRect();
      const wide = document.documentElement.clientWidth;
      const shift = Math.max(8 - box.left, Math.min(0, wide - 8 - box.right));
      note.style.setProperty("--gcrb-shift", `${Math.round(shift)}px`);
      if (box.top < headerBottom() + 8) tip.classList.add("gcrb__tip--below");
    }
    function close() {
      tip.classList.remove("gcrb__tip--open");
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", escape, true);
    }

    tip.addEventListener("pointerenter", (event) => event.pointerType === "mouse" && open());
    tip.addEventListener("pointerleave", (event) => event.pointerType === "mouse" && !mark.matches(":focus-visible") && close());
    mark.addEventListener("focus", () => mark.matches(":focus-visible") && open());
    mark.addEventListener("blur", close);
    mark.addEventListener("click", open);
    return tip;
  }

  /* ---------- Choice cards ---------- */

  /**
   * One answer. `image` is { src, alt, focus, drawing } or null: the picture; without one
   * (or when it fails to load) `drawing`, one of ours; without that a neutral drawing. `focus` is the spot staff marked as
   * the most important one, such as "50% 20%". `plain` cards, such as "I'm not
   * sure", only have words.
   */
  function card({ title, description, image, plain = false, selected = false, tip, onChoose }) {
    const inside = [el("span", { className: "gcrb__card-title" }, title)];
    if (description) inside.push(el("span", { className: "gcrb__card-text" }, description));
    if (!plain) {
      const placeholder = () =>
        image?.drawing
          ? el("span", { className: "gcrb__card-picture gcrb__card-picture--drawing" }, icon("drawing", image.drawing, 48))
          : el("span", { className: "gcrb__card-picture gcrb__card-picture--none" }, icon("picture"));
      if (image?.src) {
        const picture = el("img", { className: "gcrb__card-picture", alt: image.alt || "", loading: "lazy", decoding: "async" });
        picture.addEventListener("error", () => picture.replaceWith(placeholder()), { once: true });
        if (image.focus) picture.style.objectPosition = image.focus;
        picture.src = image.src;
        inside.push(picture);
      } else inside.push(placeholder());
    }
    const choice = el(
      "button",
      { type: "button", className: "gcrb__card-button", "aria-pressed": String(selected), onclick: onChoose },
      ...inside,
    );
    const kinds = `gcrb__card${plain ? " gcrb__card--plain" : ""}${tip ? " gcrb__card--tip" : ""}`;
    return el("li", { className: kinds }, choice, tip && tooltip(tip));
  }

  /** columns: 6 (devices, vehicles) or 5 (start). centred: rows that Figma centres. photos: pictures fill their box. */
  function cards(list, { columns = 6, centred = false, photos = false } = {}) {
    const kinds = `gcrb__cards${centred ? " gcrb__cards--centred" : ""}${photos ? " gcrb__cards--photos" : ""}`;
    const row = el("ul", { className: kinds, role: "list" }, ...list.map(card));
    row.style.setProperty("--gcrb-columns", columns);
    return row;
  }

  /* ---------- Staying below the store's header ---------- */

  let headers = [];
  // Some headers shrink or slide away just after the scrolling stops.
  const headerWatch = new ResizeObserver(() => placeBars());

  /** The theme's header, if it stays on screen. Found by how it behaves, not by theme. */
  function findHeaders() {
    const wide = document.documentElement.clientWidth * 0.8;
    const found = new Set();
    for (const start of document.querySelectorAll('header, [class*="header-group"], [id*="header" i]')) {
      if (start.closest(".gcrb")) continue;
      for (let node = start; node && node !== document.body; node = node.parentElement) {
        if (!/sticky|fixed/.test(getComputedStyle(node).position)) continue;
        // Drawers and menus are as tall as the screen; a header isn't.
        if (node.offsetWidth >= wide && node.offsetHeight > 0 && node.offsetHeight < window.innerHeight / 2) found.add(node);
      }
    }
    headers = [...found];
    headerWatch.disconnect();
    headers.forEach((node) => headerWatch.observe(node));
  }

  function headerBottom() {
    let bottom = 0;
    for (const node of headers) {
      const box = node.getBoundingClientRect();
      if (box.top <= 1) bottom = Math.max(bottom, box.bottom);
    }
    return Math.max(0, Math.round(bottom));
  }

  let waiting = false;
  function placeBars() {
    if (waiting) return;
    waiting = true;
    requestAnimationFrame(() => {
      waiting = false;
      const top = `${headerBottom()}px`;
      for (const block of document.querySelectorAll(".gcrb")) {
        if (block.style.getPropertyValue("--gcrb-header") !== top) block.style.setProperty("--gcrb-header", top);
      }
    });
  }
  function measureHeaders() {
    findHeaders();
    placeBars();
  }

  /* ---------- Talking to the app ---------- */

  /**
   * The app's address on this store, e.g. "/apps/ram-builder/v1/ping". Starts
   * from Shopify's own root, so other countries and languages keep working.
   * Always this store: a full web address in the setting is not accepted.
   */
  function appUrl(block, path) {
    const root = window.Shopify?.routes?.root || "/";
    const setting = (block.dataset.proxyPath || "").trim().replace(/^\/+|\/+$/g, "");
    if (!/^[\w-]+(\/[\w-]+)*$/.test(setting)) return null;
    return `${root}${setting}/${path}`;
  }

  /**
   * The app's JSON answer, or null when it's off, slow, or answers with anything
   * else. With `send`, that is sent as JSON (the shopper's answers).
   */
  async function askApp(url, send) {
    try {
      const res = await fetch(url, {
        headers: { Accept: "application/json", ...(send && { "Content-Type": "application/json" }) },
        ...(send && { method: "POST", body: JSON.stringify(send) }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      return res.ok ? await res.json() : null;
    } catch {
      return null;
    }
  }

  async function checkConnection(block) {
    const note = block.querySelector("[data-gcrb-status]");
    if (!note) return;
    const url = appUrl(block, "v1/ping");
    const answer = url && (await askApp(url));
    note.textContent = answer?.ok === true ? note.dataset.textOk : note.dataset.textFail;
  }

  /* ---------- Error box ---------- */

  /** "Something went wrong", with the phone number and Try again (once per press). */
  function errorBox(block, retry) {
    const say = wordsOf(block);
    const { phone, phoneHref } = dataOf(block, "start");
    const [before, after] = (phone ? say("error_call", { phone: "|" }) : say("error_text")).split("|");
    const again = button({
      label: say("try_again"),
      onClick: () => {
        if (again.getAttribute("aria-disabled")) return;
        again.setAttribute("aria-disabled", "true");
        retry();
      },
    });
    return el(
      "div",
      { className: "gcrb__error" },
      el(
        "div",
        { role: "alert" },
        el("h2", { className: "gcrb__subtitle" }, say("error_title")),
        el("p", { className: "gcrb__text" }, before, after && el("a", { className: "gcrb__link", href: phoneHref }, phone), after),
      ),
      again,
    );
  }

  /* ---------- The questions' own files ---------- */

  let files = null;
  /** Fetches the questions' files, once. Fails when one can't be fetched. */
  function loadSteps(block) {
    const fetchScript = (src) =>
      new Promise((resolve, reject) => document.head.append(el("script", { src, onload: resolve, onerror: reject })));
    files ??= Promise.all(block.dataset.files.split(" ").map(fetchScript)).catch((error) => {
      files = null; // Try again fetches them again.
      throw error;
    });
    return files;
  }

  /** Grey shapes in place of a question that is on its way: a title and a row of cards. */
  const skeleton = (block) =>
    el(
      "div",
      { className: "gcrb__content gcrb__skeleton" },
      el("p", { className: "gcrb__hidden", role: "status" }, wordsOf(block)("loading")),
      el("span", { className: "gcrb__skeleton-title" }),
      el("ul", { className: "gcrb__cards", role: "presentation" }, ...Array.from({ length: 6 }, () => el("li", { className: "gcrb__card gcrb__skeleton-card" }))),
    );

  /* ---------- Start screen ---------- */

  /**
   * The cards show at once, from the block's own settings. The app then says which
   * paths are switched on; only if that differs are the cards drawn again. Without
   * an answer, a message takes the place of the cards and the part-number box.
   */
  function startScreen(block) {
    const spot = block.querySelector("[data-gcrb-cards]");
    if (!spot) return;
    const say = wordsOf(block);
    const content = block.querySelector(".gcrb__content");
    const { paths: texts = [] } = dataOf(block, "start");
    const [pathsPart, partsPart] = ["paths", "parts"].map((name) => block.querySelector(`[data-gcrb-${name}]`));
    const note = block.querySelector("[data-gcrb-note]"); // About the part-number box, or a card that was pressed.
    const notice = block.querySelector("[data-gcrb-notice]"); // Why the shopper is back here.
    let shown = "";
    let chosen = null;

    /** Ticks the card of a path; null ticks none. */
    function tick(id) {
      chosen = id;
      const at = shown ? JSON.parse(shown).findIndex((one) => one.id === id) : -1;
      spot.querySelectorAll("button").forEach((one, i) => one.setAttribute("aria-pressed", String(i === at)));
    }

    function draw(list) {
      const next = JSON.stringify(list);
      pathsPart.hidden = list.length === 0;
      if (next === shown) return; // Nothing changed: leave the shopper's focus alone.
      const focused = [...spot.querySelectorAll("button")].indexOf(document.activeElement);
      const before = shown && JSON.parse(shown)[focused]?.id;
      shown = next;
      const row = cards(
        list.map(({ id, title, description, image, focus }) => ({
          title,
          description,
          image: image && { src: image, focus },
          selected: id === chosen,
          onChoose: () => choose(id),
        })),
        { columns: 5, centred: true, photos: true },
      );
      spot.replaceChildren(row);
      if (focused >= 0) row.querySelectorAll("button")[Math.max(0, list.findIndex((one) => one.id === before))]?.focus({ preventScroll: true });
    }

    /** The staff's own words for a path, or the app's name for it. */
    const withText = ({ id, label }) => {
      const text = texts.find((one) => one.id === id) ?? {};
      return { ...text, id, title: text.title || label };
    };

    async function load() {
      const url = appUrl(block, "v1/builder/paths");
      const answer = url && (await askApp(url));
      if (!Array.isArray(answer?.paths)) return null;
      const paths = answer.paths.filter((path) => path?.id && path.label);
      content.querySelector(".gcrb__error")?.remove();
      partsPart.hidden = false;
      draw(paths.map(withText));
      return paths.map((path) => path.id);
    }

    function fail() {
      const wasHere = [pathsPart, partsPart].some((part) => part.contains(document.activeElement));
      chosen = null;
      next = null;
      shown = "";
      pathsPart.hidden = true;
      partsPart.hidden = true;
      note.textContent = "";
      content.querySelector(".gcrb__error")?.remove();
      const box = errorBox(block, async () => {
        ready = check();
        await ready;
        // This button is gone now: carry on from the cards, or from the new message,
        // unless the shopper has moved on to something else.
        if (document.activeElement === document.body) content.querySelector(".gcrb__error button, [data-gcrb-cards] button")?.focus({ preventScroll: true });
      });
      pathsPart.before(box);
      if (wasHere) box.querySelector("button").focus({ preventScroll: true });
    }

    /** Resolves with the paths that are on, or null when the app didn't answer. */
    async function check() {
      const on = await load();
      if (!on) fail();
      return on;
    }

    /** The message above the title; "" for none. It comes a moment later, or screen readers miss it. */
    let telling;
    function tell(message = "") {
      clearTimeout(telling);
      notice.textContent = "";
      notice.hidden = !message;
      if (message) telling = setTimeout(() => (notice.textContent = message), 100);
      const title = content.querySelector(".gcrb__title--start"); // Staff can leave it out.
      if (message) title?.setAttribute("aria-describedby", notice.id);
      else title?.removeAttribute("aria-describedby");
    }

    let next = null; // What the shopper asked for last: a path, or a part number.
    async function choose(id) {
      tick(id);
      tell();
      const mine = (next = () => questions.begin(id));
      const on = await ready; // Pressed before the app answered: wait for it.
      if (next !== mine || !on?.includes(id)) return;
      if (PATHS.includes(id)) open();
      else note.textContent = say("not_ready"); // A path this block has no screens for.
    }

    /**
     * Hands over to the questions. `address`: open on the answers in the page address;
     * `move`: put the keyboard there too.
     */
    let opening = false;
    let missing; // The message when the files of the questions didn't come.
    async function open(address, move = false) {
      let waiting;
      if (address) {
        if (opening) return;
        opening = true;
        missing?.remove();
        content.hidden = true;
        content.before((waiting = skeleton(block)));
      }
      try {
        await loadSteps(block);
        questions ??= window.gcrb.questions(block, home);
        waiting?.remove();
        if (!address) {
          const last = next; // When it was more than one.
          next = null;
          last?.();
        } else if (inAddress()) questions.fromAddress(move);
        else content.hidden = false; // The shopper went back while the files came in.
      } catch {
        waiting?.remove();
        if (address) {
          missing = el("div", { className: "gcrb__content" }, errorBox(block, () => open(true, true)));
          content.before(missing);
          if (move) missing.querySelector("button").focus({ preventScroll: true });
        } else {
          content.hidden = false;
          fail();
        }
      }
      if (address) opening = false;
    }

    const form = block.querySelector("[data-gcrb-part]");
    form.querySelector("button").append(icon("search"));
    const input = form.querySelector("input");
    const hint = input.getAttribute("aria-describedby");
    /** Ties the message to the box while what is in it is too short. */
    function wrong(on) {
      if (on) input.setAttribute("aria-invalid", "true");
      else input.removeAttribute("aria-invalid");
      const about = [hint, on && note.id].filter(Boolean).join(" ");
      if (about) input.setAttribute("aria-describedby", about);
      else input.removeAttribute("aria-describedby");
    }
    input.addEventListener("input", () => wrong(false));
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const part = input.value.trim();
      const short = tooShort(part);
      wrong(short);
      tell();
      note.textContent = short ? say("part_too_short") : say("searching");
      if (short) return input.focus();
      next = () => questions.search(part);
      open();
    });

    let questions;
    const home = {
      hide: () => (content.hidden = true),
      shown: () => !content.hidden,
      ticked: () => chosen,
      /** Is this path switched on? Yes when the app didn't say: it then answers for the path itself. */
      has: async (id) => (await ready)?.includes(id) ?? true,
      /** `message`: why the shopper is back here. `path`: the card to tick, null for none. */
      show({ message = "", path = chosen } = {}) {
        tick(path);
        content.hidden = false;
        note.textContent = "";
        wrong(false);
        tell(message);
      },
    };

    draw(texts.filter((one) => one.title));
    let ready = check();
    if (document.querySelector('[data-gcrb="builder"]') !== block) return;
    if (inAddress()) open(true);
    else if (new URLSearchParams(location.search).has("path")) tell(say("start_again")); // A path we don't have.
    // The browser's Back and Forward, until the questions are here to listen themselves.
    window.addEventListener("popstate", function onMove() {
      if (questions || !block.isConnected) window.removeEventListener("popstate", onMove);
      else if (inAddress()) open(true, true);
      else if (!opening) {
        missing?.remove();
        content.hidden = false;
      }
    });
  }

  const PATHS = ["device", "vehicle"];
  /** The path of the answers in the page address (?path=vehicle, or just ?device=phone), if any. */
  function pathInAddress() {
    const query = new URLSearchParams(location.search);
    return PATHS.find((id) => id === (query.get("path") ?? (query.has("device") && "device")));
  }

  /** The part number in the page address (?part=RAM-B-166U), or "". */
  const partInAddress = () => (new URLSearchParams(location.search).get("part") ?? "").trim().slice(0, 60);
  /** Does the page address hold a screen of the Builder? */
  const inAddress = () => pathInAddress() ?? partInAddress();
  /** The app needs 3 characters; spaces and dashes don't count (engine/part-search.ts). */
  const tooShort = (part) => part.replace(/[\s\-‐‑‒–—―]+/g, "").length < 3;

  /* ---------- Start ---------- */

  function start(scope) {
    for (const block of scope.querySelectorAll('[data-gcrb="builder"]')) {
      if (block.dataset.gcrbReady) continue;
      block.dataset.gcrbReady = "true";
      startScreen(block);
      if (window.Shopify?.designMode) checkConnection(block);
    }
    measureHeaders();
  }

  window.gcrb = { el, icon, newId, dataOf, wordsOf, button, cards, errorBox, skeleton, appUrl, askApp, headerBottom, pathInAddress, partInAddress, tooShort };

  function begin() {
    start(document);
    window.addEventListener("scroll", placeBars, { passive: true });
    window.addEventListener("resize", measureHeaders, { passive: true });
    window.addEventListener("load", measureHeaders);
    document.addEventListener("transitionend", (event) => headers.some((node) => node.contains(event.target)) && placeBars());
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", begin);
  else begin();

  // The theme editor redraws a section without reloading the page.
  document.addEventListener("shopify:section:load", (event) => start(event.target));
  // An open pop-up goes with it, so let it unlock the page's scrolling first.
  document.addEventListener("shopify:section:unload", (event) => event.target.querySelectorAll(".gcrb__popup[open]").forEach((box) => box.close()));
})();
