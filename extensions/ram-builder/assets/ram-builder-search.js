/*
 * RAM Mount Builder: the part-number results. Fetched together with ram-builder-steps.js.
 * Our app finds the kits and parts and says what can be bought; prices and stock come
 * from the store (ram-builder-prices.js). A number that is found says nothing about what
 * fits a device, so this screen never does either.
 * Shoppers can read this file: never put a secret in it.
 */
(() => {
  "use strict";

  const { el, icon, newId, dataOf, wordsOf, button, errorBox, appUrl, askApp, pathInAddress, partInAddress, tooShort } = window.gcrb;
  const DOWN = "m6 9 6 6 6-6";

  const setText = (node, text) => node.textContent !== text && (node.textContent = text); // Read out only when it changes.

  /**
   * addressFor(part), deviceAddress(): page addresses. write(): sets one. hasDevice(): is that path on?
   * onDevice(), onBack(): the shopper leaves for the questions, or the start screen.
   * Returns { show(part, { from, move }), leave() }.
   */
  function search({ block, focusTitle, addressFor, write, deviceAddress, hasDevice, onDevice, onBack }) {
    const { photo, backBar, cart } = window.gcrb; // From the files fetched with this one.
    const say = wordsOf(block);
    const { phone, phoneHref, contact } = dataOf(block, "start");
    let turn = 0; // Only the newest search may draw.
    let store; // Prices and stock: asked again for every search.
    let rows = [];

    const bar = backBar({ say, onBack });
    const title = el("h1", { className: "gcrb__title" });
    const ids = { note: newId("search-note") };
    const input = el("input", {
      className: "gcrb__part-input",
      type: "text",
      maxlength: 60,
      "aria-label": say("part_number"),
      "aria-describedby": ids.note,
      autocomplete: "off",
      autocapitalize: "characters",
      autocorrect: "off",
      spellcheck: "false",
      enterkeyhint: "search",
    });
    const form = el(
      "form",
      { className: "gcrb__part-field gcrb__find", role: "search", onsubmit: submit },
      input,
      el("button", { type: "submit", className: "gcrb__part-button", "aria-label": say("search") }, icon("search")),
    );
    const note = el("p", { className: "gcrb__text", id: ids.note, role: "status" });
    const live = el("p", { className: "gcrb__hidden", role: "status" }); // How many, for screen readers.
    const wait = el("p", { className: "gcrb__hidden", role: "status" }); // Adding, or prices that didn't come.
    const about = el("p", { className: "gcrb__text gcrb__find-about" }, say("search_note"));
    const again = el("p", { className: "gcrb__text", hidden: true });
    const list = el("ul", { className: "gcrb__hits", role: "list" });
    const more = el("p", { className: "gcrb__text", hidden: true });
    const body = el("div", { className: "gcrb__hits-part" }, again, list, more);
    const screen = el("div", { className: "gcrb__content gcrb__search" }, title, form, note, about, live, wait, body);

    /** A link that also opens in a new tab, as any other; a plain click stays on this page. */
    const link = (href, text, onOpen) =>
      el(
        "a",
        {
          className: "gcrb__link",
          href,
          onclick: (event) => {
            if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            onOpen();
          },
        },
        text,
      );

    again.append(say("prices_failed"), " ", el("button", { type: "button", className: "gcrb__sum-again", onclick: retryPrices }, say("try_again")));

    function submit(event) {
      event.preventDefault();
      const part = input.value.trim();
      if (!tooShort(part)) return show(part);
      setText(note, ""); // Empty for a moment, or the same words aren't read out twice.
      clearTimeout(telling);
      telling = setTimeout(tellShort, 100);
      input.focus();
    }

    let telling;
    function tellShort() {
      input.setAttribute("aria-invalid", "true");
      setText(note, say("part_too_short"));
    }
    /** What is in the box isn't wrong, or not any more. */
    function fine() {
      clearTimeout(telling);
      input.removeAttribute("aria-invalid");
    }
    input.addEventListener("input", fine);

    /* ----- One result ----- */

    /** The numbers and names of a kit's parts, or of the kits a part is in. */
    function details(name, things, extra) {
      if (!things.length) return null;
      return el(
        "details",
        { className: "gcrb__more" },
        el("summary", { className: "gcrb__more-title" }, name, icon("down", DOWN)),
        el(
          "ul",
          { className: "gcrb__more-list", role: "list" },
          ...things.map(({ sku, title: called, found }) => el("li", {}, found === false ? sku : link(addressFor(sku), sku, () => show(sku)), called && ` ${called}`)),
          extra && el("li", {}, extra),
        ),
      );
    }

    /** Staff's phone number, or the contact page; nothing when the store has neither. */
    function askUs() {
      const [href, text] = phone ? [phoneHref, say("call_us")] : [contact, say("contact_us")];
      return href && el("a", { className: "gcrb__button gcrb__button--second", href }, text);
    }

    function row(hit) {
      const { sku, kind, lines, parts, usedIn, labels } = hit;
      const id = newId("hit");
      const stock = el("span", { className: "gcrb__label", hidden: true }, say("out_of_stock"));
      const info = el("p", { className: "gcrb__hit-text", hidden: true });
      const price = el("p", { className: "gcrb__price gcrb__item-price", hidden: true });
      const news = el("p", { className: "gcrb__hit-news", role: "status" });
      const add = button({ label: say("add_one"), disabled: true, onClick: () => buy(one) });
      add.setAttribute("aria-describedby", id);
      const contactUs = askUs();
      const kits = usedIn ? usedIn.kits.length + usedIn.more : 0;
      const node = el(
        "li",
        { className: "gcrb__hit" },
        photo(hit.image),
        el(
          "div",
          { className: "gcrb__item-words" },
          el(
            "p",
            { className: "gcrb__labels" },
            el("span", { className: "gcrb__item-model", id }, say("model", { sku })),
            el("span", { className: "gcrb__label" }, kind === "kit" ? say("kind_kit") : say("kind_part")),
            ...labels.map((label) => el("span", { className: "gcrb__label" }, label)),
            stock,
          ),
          el("p", { className: "gcrb__item-name" }, hit.title),
          hit.soldAs === "parts" && lines.length > 1 && el("p", { className: "gcrb__hit-text" }, say("sold_as_parts", { count: lines.length })),
          info,
          details(say("in_kit", { count: parts.length === 1 ? say("parts_one") : say("parts_many", { count: parts.length }) }), parts),
          usedIn && details(kits === 1 ? say("in_kits_one") : say("in_kits", { count: kits }), usedIn.kits, usedIn.more > 0 && say("in_kits_more", { count: usedIn.more })),
        ),
        el("div", { className: "gcrb__hit-side" }, price, add, contactUs),
        news,
      );
      const one = { hit, node, stock, info, price, news, add, contactUs, offers: lines.map(() => null) };
      return one;
    }

    /** What it costs now, all its parts together. */
    function costOf({ hit, offers }) {
      if (hit.callUs || !offers.length) return { state: "none" };
      const state = !offers.every(Boolean) ? "waiting" : (["none", "failed"].find((bad) => offers.some((offer) => offer.state === bad)) ?? "ok");
      if (state !== "ok") return { state };
      return { state, amount: offers.reduce((sum, offer) => sum + offer.amount, 0), soldOut: hit.lines.filter((_, i) => !offers[i].inStock) };
    }

    function askPrices() {
      const mine = turn;
      for (const one of rows) {
        one.hit.lines.forEach((line, i) => {
          if (one.offers[i]?.state === "ok") return;
          one.offers[i] = null;
          store.offer(line).then((got) => {
            one.offers[i] = got;
            if (mine === turn) paint();
          });
        });
      }
    }

    function retryPrices() {
      focusTitle(title); // The button goes away.
      askPrices();
      paint();
    }

    /** Prices, stock and buttons of what is on screen now. */
    function paint() {
      const busy = cart.busyWith(block);
      let failed = false;
      for (const { hit, node, stock, info, price, add, contactUs, ...one } of rows) {
        const cost = costOf({ hit, ...one });
        const offline = cost.state === "none";
        const out = cost.soldOut?.length > 0;
        failed ||= cost.state === "failed";
        price.hidden = offline || cost.state === "failed";
        price.classList.toggle("gcrb__price--waiting", cost.state === "waiting");
        setText(price, cost.state === "ok" ? store.money(cost.amount) : "");
        stock.hidden = !out;
        node.classList.toggle("gcrb__item--out", out);
        // A kit sold as parts: which one is out of stock.
        setText(
          info,
          offline ? [say("not_sold_online"), phone && say("we_help", { phone })].filter(Boolean).join(" ") : out && hit.soldAs === "parts" ? say("parts_out_of_stock", { skus: cost.soldOut.map((line) => line.sku).join(", ") }) : "",
        );
        info.hidden = !info.textContent;
        add.hidden = offline;
        if (contactUs) contactUs.hidden = !offline;
        const mine = busy === hit.sku;
        setText(add, mine ? say("adding") : say("add_one"));
        // While adding it keeps the keyboard's place, so it isn't really switched off.
        add.disabled = !mine && (Boolean(busy) || cost.state !== "ok" || out);
        if (mine) add.setAttribute("aria-disabled", "true");
        else add.removeAttribute("aria-disabled");
      }
      again.hidden = !failed;
      setText(wait, busy ? say("adding") : failed ? say("prices_failed") : "");
    }

    /* ----- Adding to the cart ----- */

    /** This screen, for the cart: the outcome goes with its own result, if that is still here. */
    const here = (sku) => ({
      paint,
      tell(words) {
        const one = rows.find(({ hit }) => hit.sku === sku);
        if (!one?.news.isConnected) return false;
        one.news.replaceChildren(...words.filter(Boolean).flatMap((word) => [word, " "]));
        return true;
      },
    });

    function buy({ hit: { sku, kind }, add }) {
      if (!cart.busyWith(block)) rows.forEach(({ news }) => news.replaceChildren());
      cart.buy(block, {
        request: { kind: "part", sku },
        sku,
        title: kind === "kit" ? say("kit_reference", { sku }) : say("model", { sku }),
        opener: add,
        screen: here(sku),
      });
    }

    /* ----- The screen ----- */

    function nothing(part) {
      const [before, after] = (phone ? say("search_none_call", { phone: "|" }) : say("search_none_text")).split("|");
      setText(title, say("search_none", { part }));
      note.replaceChildren(before, ...(after === undefined ? [] : [el("a", { className: "gcrb__link", href: phoneHref }, phone), after]));
    }

    function draw(got) {
      rows = got.results.map(row);
      list.replaceChildren(...rows.map(({ node }) => node));
      live.textContent = rows.length === 1 ? say("found_one") : say("found_many", { count: rows.length });
      more.hidden = !got.more;
      setText(more, got.more ? say("found_more", { count: rows.length }) : "");
      const adding = cart.busyWith(block);
      if (adding) cart.busyWith(block, here(adding)); // This screen was drawn again while adding.
      askPrices();
      paint();
    }

    /**
     * Looks up a part number. from: "shopper" (a new page in the browser's history),
     * "browser" (Back or Forward) or "address" (a link or refresh). move: put the
     * keyboard on the title.
     */
    async function show(part, { from = "shopper", move = from !== "address" } = {}) {
      const mine = ++turn;
      const same = !pathInAddress() && partInAddress() === part; // Searched again.
      if (from === "shopper" && !same) write("push", { gcrb: { ...history.state?.gcrb, jump: false } }, addressFor(part));
      if (!screen.isConnected) block.append(bar, screen);
      input.value = part;
      fine();
      rows = [];
      store = window.gcrb.prices(block);
      setText(title, say("search_title", { part }));
      note.replaceChildren();
      again.hidden = more.hidden = true;
      live.textContent = wait.textContent = "";
      if (move) focusTitle(title);
      if (tooShort(part)) {
        list.replaceChildren();
        body.replaceChildren(again, list, more);
        return tellShort();
      }
      live.textContent = say("searching");
      list.replaceChildren(...Array.from({ length: 3 }, () => el("li", { className: "gcrb__hit gcrb__skeleton-hit", "aria-hidden": "true" })));
      body.replaceChildren(again, list, more);

      const url = appUrl(block, `v1/parts/search?q=${encodeURIComponent(part)}`);
      const got = url && (await askApp(url));
      if (mine !== turn || !block.isConnected) return;
      live.textContent = "";
      if (got?.status === "results") return draw(got);
      list.replaceChildren();
      if (got?.status === "not_found") nothing(part);
      else if (got?.status === "too_short") tellShort();
      else body.replaceChildren(errorBox(block, () => show(part, { from: "browser" })));
    }

    hasDevice().then((on) => {
      if (on) about.append(" ", link(deviceAddress(), say("search_device"), onDevice));
    });

    /** Takes the results off the page. */
    function leave() {
      turn += 1;
      fine();
      rows = [];
      bar.remove();
      screen.remove();
    }

    return { show, leave };
  }

  window.gcrb.search = search;
})();
