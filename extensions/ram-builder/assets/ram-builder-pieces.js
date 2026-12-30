/*
 * RAM Mount Builder: the pieces the questions are made of (dropdown with search,
 * pop-up, progress bar, picture). Fetched together with ram-builder-steps.js. They know
 * nothing about RAM's data: what they show is always handed to them.
 * Shoppers can read this file: never put a secret in it.
 */
(() => {
  "use strict";

  const { el, icon, newId, button } = window.gcrb;

  // Line icons on a 24 x 24 grid, redrawn to match Figma's.
  const ICONS = {
    back: "M20 12H4m7-7-7 7 7 7",
    restart: "M21 4v6h-6M3 20v-6h6M4.6 9a8 8 0 0 1 13.2-3L21 10M3 14l3.2 4a8 8 0 0 0 13.2-3",
    tick: "m5 13 4.5 4.5L19 7",
    edit: "M11 4H6a3 3 0 0 0-3 3v11a3 3 0 0 0 3 3h11a3 3 0 0 0 3-3v-5M8 16v-3.5L18.5 2 22 5.5 11.5 16z",
    down: "m6 9 6 6 6-6",
    close: "M4 4l16 16M20 4 4 20",
  };
  const drawIcon = (name) => icon(name, ICONS[name]);

  /* ---------- Dropdown with search ---------- */

  const plainText = (text) =>
    text
      .normalize("NFD")
      .replace(/[\u0300-\u036f®™]/g, "")
      .toLowerCase();

  /**
   * name: "make". after: the dropdown that must be chosen first, or nothing.
   * Returns { node, update(changes), focus() }; changes can be
   * { options: [{ id, label }], value: id, locked: true/false }. A locked one says
   * what to choose first, unless it is `waiting` for its list (`slow`: for a while already).
   */
  function dropdown({ say, name, after, options = [], value = null, locked = false, waiting = false, onChange }) {
    const state = { options, value, locked, waiting };
    const ids = { name: newId("name"), value: newId("value"), list: newId("list") };
    let shown = [];
    let active = -1;

    const chosen = el("span", { className: "gcrb__drop-value", id: ids.value });
    const opener = el(
      "button",
      {
        type: "button",
        className: "gcrb__drop-button",
        "aria-haspopup": "listbox",
        "aria-expanded": "false",
        "aria-labelledby": `${ids.name} ${ids.value}`,
      },
      chosen,
      drawIcon("down"),
    );
    const filter = el("input", {
      type: "text",
      className: "gcrb__drop-filter",
      placeholder: say("filter"),
      role: "combobox",
      "aria-expanded": "true",
      "aria-autocomplete": "list",
      "aria-controls": ids.list,
      "aria-label": say("filter_name", { name }),
      autocomplete: "off",
      autocapitalize: "off",
      spellcheck: "false",
      enterkeyhint: "done",
    });
    const list = el("ul", { className: "gcrb__drop-list", role: "listbox", id: ids.list, "aria-labelledby": ids.name, tabindex: "-1" });
    const none = el("p", { className: "gcrb__drop-none", role: "status" });
    const count = el("p", { className: "gcrb__hidden", role: "status" }); // How many are left, for screen readers.
    let counting;
    const panel = el(
      "div",
      { className: "gcrb__drop-panel", hidden: true },
      el("div", { className: "gcrb__drop-search" }, filter, icon("search")),
      list,
      none,
      count,
    );
    const node = el(
      "div",
      { className: "gcrb__drop" },
      el("span", { className: "gcrb__hidden", id: ids.name }, name),
      opener,
      panel,
    );

    function draw() {
      const picked = state.options.find((option) => option.id === state.value);
      const empty = !state.locked ? "select" : !state.waiting ? "choose_first" : state.slow ? "loading_list" : "select";
      chosen.textContent = picked?.label ?? say(empty, { name: empty === "choose_first" ? after : name });
      opener.disabled = state.locked;
      node.classList.toggle("gcrb__drop--chosen", Boolean(picked));
      node.classList.toggle("gcrb__drop--locked", state.locked);
    }

    function setActive(index) {
      list.children[active]?.classList.remove("gcrb__drop-option--active");
      active = index;
      const row = list.children[active];
      if (row) {
        row.classList.add("gcrb__drop-option--active");
        filter.setAttribute("aria-activedescendant", row.id);
        // Scrolls the list only; scrollIntoView would move the whole page.
        const above = row.offsetTop - list.scrollTop;
        if (above < 0) list.scrollTop = row.offsetTop;
        else if (above + row.offsetHeight > list.clientHeight) list.scrollTop = row.offsetTop + row.offsetHeight - list.clientHeight;
      } else filter.removeAttribute("aria-activedescendant");
    }

    function drawList() {
      const words = plainText(filter.value).split(/\s+/).filter(Boolean);
      const places = new Map(state.options.map((option, index) => [option, index]));
      shown = state.options.filter((option) => {
        const label = plainText(option.label);
        return words.every((word) => label.includes(word));
      });
      list.replaceChildren(
        ...shown.map((option) =>
          el(
            "li",
            {
              className: "gcrb__drop-option",
              role: "option",
              id: `${ids.list}-${places.get(option)}`, // Its own, whatever the filter: so a new first match is read out.
              "aria-selected": String(option.id === state.value),
            },
            option.label,
          ),
        ),
      );
      list.hidden = shown.length === 0;
      none.textContent = shown.length === 0 ? say("no_matches") : "";
      hushCount();
      const left = shown.length;
      if (words.length && left) counting = setTimeout(() => (count.textContent = left === 1 ? say("match_one") : say("match_many", { count: left })), 500);
      active = -1;
      // While typing, the first match is ready for Enter; otherwise the chosen one.
      setActive(words.length ? (shown.length ? 0 : -1) : shown.findIndex((option) => option.id === state.value));
    }

    function hushCount() {
      clearTimeout(counting);
      count.textContent = "";
    }

    const isOpen = () => !panel.hidden;
    const outside = (event) => {
      if (!node.contains(event.target)) close();
    };

    function open() {
      if (isOpen() || state.locked) return;
      filter.value = "";
      panel.hidden = false;
      node.classList.add("gcrb__drop--open");
      opener.setAttribute("aria-expanded", "true");
      opener.setAttribute("aria-controls", ids.list);
      drawList();
      filter.focus({ preventScroll: true });
      panel.scrollIntoView({ block: "nearest" });
      document.addEventListener("pointerdown", outside, true);
    }

    function close({ refocus = false } = {}) {
      if (!isOpen()) return;
      if (refocus) opener.focus();
      hushCount();
      panel.hidden = true;
      node.classList.remove("gcrb__drop--open");
      opener.setAttribute("aria-expanded", "false");
      opener.removeAttribute("aria-controls");
      document.removeEventListener("pointerdown", outside, true);
    }

    function pick(option) {
      if (!option) return;
      const changed = option.id !== state.value;
      state.value = option.id;
      draw();
      close({ refocus: true });
      if (changed) onChange?.(option);
    }

    opener.addEventListener("click", () => (isOpen() ? close() : open()));
    opener.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && isOpen()) {
        event.preventDefault();
        event.stopPropagation();
        close();
        return;
      }
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      event.preventDefault();
      if (isOpen()) filter.focus();
      else open();
    });
    filter.addEventListener("input", drawList);
    panel.addEventListener("keydown", (event) => {
      if (event.isComposing) return;
      const last = shown.length - 1;
      const moves = {
        ArrowDown: () => setActive(active >= last ? 0 : active + 1),
        ArrowUp: () => setActive(active <= 0 ? last : active - 1),
        PageDown: () => setActive(Math.min(last, Math.max(active, 0) + 5)),
        PageUp: () => setActive(Math.min(last, Math.max(0, active - 5))),
        Enter: () => pick(shown[active]),
        Escape: () => {
          event.stopPropagation();
          close({ refocus: true });
        },
      };
      if (!moves[event.key]) return;
      event.preventDefault();
      moves[event.key]();
    });
    // Pressing a row or an empty spot must not take the focus (and the phone
    // keyboard) away. The list itself is left alone, so its scroll bar still drags.
    panel.addEventListener("mousedown", (event) => event.target !== filter && event.target !== list && event.preventDefault());
    list.addEventListener("click", (event) => {
      const row = event.target.closest('[role="option"]');
      if (row) pick(shown[[...list.children].indexOf(row)]);
    });
    node.addEventListener("focusout", (event) => {
      if (event.relatedTarget && !node.contains(event.relatedTarget)) close();
    });

    draw();
    return {
      node,
      update(changes) {
        Object.assign(state, changes);
        if (state.locked) close();
        draw();
        if (isOpen()) drawList();
      },
      focus: () => opener.focus(),
    };
  }

  /* ---------- Pop-up ---------- */

  /**
   * The page behind a pop-up stands still, without jumping when its scroll bar goes.
   * It moves again when the last pop-up closes. Browsers take the page's scrolling from
   * <html>, or from <body> when <html> sets nothing. Locking the wrong one would unstick
   * the store's header.
   */
  let opened = 0;
  let release;
  function holdPage() {
    if (opened++) return;
    const html = document.documentElement;
    const page = getComputedStyle(html).overflowY === "visible" ? document.body : html;
    const kept = [page.style.overflow, page.style.paddingRight];
    const scrollbar = window.innerWidth - html.clientWidth;
    const room = parseFloat(getComputedStyle(page).paddingRight) || 0;
    release = () => ([page.style.overflow, page.style.paddingRight] = kept);
    page.style.overflow = "hidden";
    if (scrollbar > 0) page.style.paddingRight = `${room + scrollbar}px`;
  }
  const freePage = () => --opened || release();

  /**
   * Asks one question and waits: resolves with the chosen action's id, or null
   * when closed with X, Esc or a click outside. The browser's own <dialog> keeps
   * the focus inside and gives it back afterwards.
   * actions: [{ id, label, kind, safe }]. The safe one gets the focus.
   * stays: the browser's Back leaves it open, as it says something about the cart.
   */
  function popup({ block, say, title, text, actions, stays }) {
    return new Promise((resolve) => {
      const ids = { title: newId("title"), text: newId("text") };
      const before = document.activeElement;
      let answer = null;
      const finish = (id) => {
        answer = id;
        box.close();
      };
      const buttons = actions.map((action) => {
        const node = button({ label: action.label, kind: action.kind, onClick: () => finish(action.id) });
        if (action.safe) node.autofocus = true;
        return node;
      });
      const inner = el(
        "div",
        { className: "gcrb__popup-inner" },
        el("h2", { className: "gcrb__popup-title", id: ids.title }, title),
        text && el("p", { className: "gcrb__popup-text", id: ids.text }, ...[text].flat().filter(Boolean).flatMap((one) => [one, " "])),
        el("div", { className: "gcrb__popup-buttons" }, ...buttons),
        el(
          "button",
          { type: "button", className: "gcrb__popup-close", "aria-label": say("close"), onclick: () => finish(null) },
          drawIcon("close"),
        ),
      );
      const box = el(
        "dialog",
        { className: "gcrb__popup", "aria-labelledby": ids.title, "aria-describedby": text ? ids.text : undefined, "data-gcrb-stays": stays ? "" : undefined },
        inner,
      );

      // A press that starts on the dark area closes it; dragging out of it doesn't.
      let pressedOutside = false;
      box.addEventListener("pointerdown", (event) => (pressedOutside = event.target === box));
      box.addEventListener("click", (event) => event.target === box && pressedOutside && event.detail < 2 && finish(null));
      // The second half of a double click that opened it is not an answer.
      inner.addEventListener("click", (event) => event.detail > 1 && event.stopPropagation(), true);

      box.addEventListener("close", () => {
        freePage();
        box.remove();
        // Unless the screen changed meanwhile and holds the keyboard now.
        if (before?.isConnected && document.activeElement === document.body) before.focus({ preventScroll: true });
        resolve(answer);
      });

      block.append(box);
      holdPage();
      box.showModal();
    });
  }

  /* ---------- Picture of a product ---------- */

  /** A picture of 48 x 48, or a neutral drawing when there is none or it doesn't load. */
  function photo(src) {
    const none = () => el("span", { className: "gcrb__photo gcrb__photo--none" }, icon("picture"));
    if (!src) return none();
    const picture = el("img", { className: "gcrb__photo", alt: "", loading: "lazy", decoding: "async", width: 48, height: 48 });
    picture.addEventListener("error", () => picture.replaceWith(none()), { once: true });
    picture.src = src;
    return picture;
  }

  /* ---------- Progress bar ---------- */

  const square = (key, say, onClick) =>
    el("button", { type: "button", className: "gcrb__bar-button", onclick: onClick }, drawIcon(key), el("span", {}, say(key)));

  /** The same bar with only Back, for a screen without steps. */
  const backBar = ({ say, onBack }) => el("div", { className: "gcrb__bar" }, el("div", { className: "gcrb__bar-inner" }, square("back", say, onBack)));

  /**
   * steps: [{ id, label, value, state, fixed }], state "done", "current" or
   * "later". A `fixed` one is done but can't be changed: it has no pencil.
   * Numbers follow the list, whatever its length. On a phone one step shows at a
   * time; swiping shows the others. Returns { node, update(steps) }.
   */
  function progress({ say, steps, onBack, onRestart, onEdit }) {
    const list = el("ol", { className: "gcrb__steps", role: "list" });
    const dashes = el("div", { className: "gcrb__dashes", "aria-hidden": "true" });
    const node = el(
      "div",
      { className: "gcrb__bar" },
      el(
        "div",
        { className: "gcrb__bar-inner" },
        square("back", say, onBack),
        el("nav", { className: "gcrb__bar-steps", "aria-label": say("progress") }, list, dashes),
        square("restart", say, onRestart),
      ),
    );

    function step({ id, label, value, state, fixed }, index, all) {
      const words = el("span", { className: "gcrb__step-words" }, el("span", { className: "gcrb__step-label" }, label));
      if (state === "done" && fixed) {
        words.append(el("span", { className: "gcrb__step-edit gcrb__step-fixed", title: value }, el("span", { className: "gcrb__step-value" }, value)));
      } else if (state === "done") {
        const edit = el(
          "button",
          {
            type: "button",
            className: "gcrb__step-edit",
            title: value,
            "aria-label": say("edit_step", { step: label, value }),
            onclick: () => onEdit?.(id),
          },
          el("span", { className: "gcrb__step-value" }, value),
          drawIcon("edit"),
        );
        words.append(edit);
      } else if (state === "current" && all[index + 1]) {
        words.append(el("span", { className: "gcrb__step-next" }, say("next_step", { step: all[index + 1].label })));
      }
      return el(
        "li",
        { className: `gcrb__step gcrb__step--${state}`, "aria-current": state === "current" ? "step" : undefined },
        el("span", { className: "gcrb__step-circle", "aria-hidden": "true" }, state === "done" ? drawIcon("tick") : String(index + 1)),
        words,
      );
    }

    function markDash(index) {
      [...dashes.children].forEach((dash, at) => dash.classList.toggle("gcrb__dash--here", at === index));
    }
    // For a mouse, which can't swipe. The keyboard and screen readers reach every step already.
    dashes.addEventListener("click", ({ target }) => target !== dashes && (list.scrollLeft = [...dashes.children].indexOf(target) * list.clientWidth));
    list.addEventListener("scroll", () => markDash(Math.round(list.scrollLeft / Math.max(1, list.clientWidth))), { passive: true });

    let currentIndex = 0;
    const showCurrent = () => {
      list.scrollLeft = currentIndex * list.clientWidth;
      markDash(currentIndex);
    };
    // Also runs once when it first gets a size, and when the phone is turned.
    new ResizeObserver(showCurrent).observe(list);

    function update(next) {
      const hadFocus = list.contains(document.activeElement);
      const at = next.findIndex((one) => one.state === "current");
      currentIndex = at < 0 && next.at(-1)?.state === "done" ? next.length - 1 : Math.max(0, at); // All done: stay at the end.
      list.replaceChildren(...next.map(step));
      dashes.replaceChildren(...next.map(() => el("span", { className: "gcrb__dash" })));
      showCurrent();
      if (hadFocus) {
        // The pressed pencil is gone: carry on from the step it led to.
        const here = list.children[currentIndex];
        here.tabIndex = -1;
        here.focus({ preventScroll: true });
      }
    }
    update(steps);
    return { node, update };
  }

  Object.assign(window.gcrb, { dropdown, popup, photo, backBar, progress });
})();
