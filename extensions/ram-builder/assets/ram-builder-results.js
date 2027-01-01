/*
 * RAM Mount Builder: the results screen. Fetched together with ram-builder-steps.js.
 * Which kits, their parts and sections, and why they fit come from the app; prices and
 * stock from the store (ram-builder-prices.js). ram-builder-cart.js adds to the cart.
 * Shoppers can read this file: never put a secret in it.
 */
(() => {
  "use strict";

  const { el, icon, newId, dataOf, wordsOf, button } = window.gcrb;

  // Line icons on a 24 x 24 grid, redrawn to match Figma's.
  const ICONS = {
    down: "m6 9 6 6 6-6",
    share: "M8.6 10.6l6.8-4M8.6 13.4l6.8 4M9 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0zM21 5a3 3 0 1 1-6 0 3 3 0 0 1 6 0zM21 19a3 3 0 1 1-6 0 3 3 0 0 1 6 0z",
    print: "M7 9V3h10v6M7 18H3V9h18v9h-4M7 14h10v7H7zM17 12h1",
    email: "M3 5h18v14H3zM3 6l9 7 9-7",
  };
  const drawIcon = (name) => icon(name, ICONS[name]);

  const labels = (list) => list.map((label) => el("span", { className: "gcrb__label" }, label));

  /**
   * RAM's parts lists can miss a part. When a kit costs clearly more than all its parts
   * together, something in it isn't listed: it is then only sold whole.
   */
  const WHOLE_LIST = 0.85;

  const setText = (node, text) => node.textContent !== text && (node.textContent = text); // Read out only when it changes.

  /**
   * kits: the app's answer, best first. chosen: the SKU to open with, or nothing.
   * onChoose(kit, index): the shopper picked another option.
   * answers: the shopper's answers, for the app to check the kit before it goes in the cart.
   * onRefused(): the store or our app said no, so these kits may be out of date.
   * choices: the answers in words, for the parts list. linkTo(sku): the address of a kit.
   * Returns the screen, with `title` as its heading.
   */
  function results({ block, title, note, kits, chosen, onChoose, onRefused, answers, choices, linkTo }) {
    const say = wordsOf(block);
    const { popup, photo, cart: store, copy, shareLink, partsList } = window.gcrb; // From the files fetched with this one.
    const { offer, money, pageFor } = window.gcrb.prices(block);
    const { phone, phoneHref, contact, sections: descriptions = {}, texts = {} } = dataOf(block, "start");
    let at = Math.max(0, kits.findIndex((kit) => kit.sku === chosen));
    const paper = partsList(block);
    const nameOf = (kit) => (kit.rank === 1 ? `★ ${kit.label}` : kit.label);
    const ids = { panel: newId("kit"), tabs: kits.map(() => newId("option")) };

    /* ----- Prices, and the parts a shopper leaves out ----- */

    const asked = new Date(); // Prices that came are kept: a list printed tomorrow still has today's.
    const offers = new Map(); // By variant; nothing yet: still asking.
    const leftOut = new Map(kits.map((kit) => [kit.sku, new Set()]));

    const isProduct = (kit) => kit.soldAs === "kit";
    const wholeOf = (kit) => ({ sku: kit.sku, handle: kit.handle, variantId: kit.lines[0]?.variantId });
    const offerOf = ({ handle, variantId }) => (handle && variantId ? offers.get(variantId) : { state: "none" });

    /** One answer for several things together: their total, or why there is none. */
    function together(things) {
      const all = things.map(offerOf);
      const state = !all.every(Boolean) ? "waiting" : (["failed", "none"].find((bad) => all.some((one) => one.state === bad)) ?? "ok");
      if (state !== "ok") return { state };
      return { state, amount: all.reduce((sum, one) => sum + one.amount, 0), soldOut: things.filter((_, i) => !all[i].inStock) };
    }

    /** What the whole kit costs, with nothing left out. */
    const full = (kit) => together(isProduct(kit) ? [wholeOf(kit)] : kit.parts);

    /** May parts be left out? "yes" or "no"; "waiting" or "failed" when the prices can't tell. */
    function separable(kit) {
      if (!kit.separate || kit.parts.length < 2) return "no";
      const [whole, parts] = [full(kit), together(kit.parts)];
      const unsure = ["waiting", "failed"].find((state) => [whole.state, parts.state].includes(state));
      if (unsure) return unsure;
      return whole.state === "ok" && parts.state === "ok" && parts.amount >= whole.amount * WHOLE_LIST ? "yes" : "no";
    }

    /** What the shopper would buy now: the kit as one product, or the ticked parts. */
    function basket(kit) {
      const out = leftOut.get(kit.sku);
      const parts = kit.parts.filter((part) => !out.has(part.sku));
      return { parts, asOne: isProduct(kit) && !out.size, ...(out.size ? together(parts) : full(kit)) };
    }

    function askPrices() {
      // Also for parts that are only sold in this kit: the answer says whether their product page opens.
      const things = kits.flatMap((kit) => [...(isProduct(kit) ? [wholeOf(kit)] : []), ...kit.parts]);
      for (const one of new Map(things.map((thing) => [thing.variantId, thing])).values()) {
        if (!one.handle || !one.variantId || offers.get(one.variantId)?.state === "ok") continue;
        offers.delete(one.variantId);
        offer(one).then((got) => {
          offers.set(one.variantId, got);
          paint();
        });
      }
    }

    /* ----- The kit's parts ----- */

    let kitTags = []; // Such as "Special order".
    let items = []; // What is on screen of the open kit: painted again when something changes.

    async function tick(event, part) {
      const out = leftOut.get(kits[at].sku);
      tell();
      hush();
      if (out.delete(part.sku)) return paint();
      event.preventDefault(); // It stays ticked until the shopper is sure.
      const answer = await popup({
        block,
        say,
        title: texts.removeTitle,
        text: texts.removeText,
        actions: [
          { id: "keep", label: say("keep_it"), kind: "second", safe: true },
          { id: "remove", label: say("remove"), kind: "main" },
        ],
      });
      if (answer !== "remove") return;
      out.add(part.sku);
      paint();
    }

    /** One part, or a whole kit that has no parts list. */
    function item(part) {
      const { sku, title: name, image, labels: own = [] } = part;
      const box = el("input", { type: "checkbox", className: "gcrb__tick", checked: true, disabled: true, "aria-label": name ?? sku, onclick: (event) => tick(event, part) });
      const price = el("p", { className: "gcrb__price gcrb__item-price", hidden: true });
      const stock = el("span", { className: "gcrb__label" }, say("out_of_stock"));
      const tags = labels(own);
      const badges = el("p", { className: "gcrb__labels" }, ...tags, stock);
      // Links once the store says the page opens for this shopper (see paint). In a new tab: the kit stays here.
      const newTab = el("span", { className: "gcrb__hidden", hidden: true }, ` ${say("new_tab")}`);
      const toPage = [
        el("a", { className: "gcrb__item-photo", target: "_blank", rel: "noopener", tabIndex: -1, "aria-hidden": "true" }, photo(image)), // The name is the same link.
        el("a", { className: "gcrb__item-link", target: "_blank", rel: "noopener" }, name ?? sku, newTab),
      ];
      const node = el(
        "li",
        { className: "gcrb__item" },
        box,
        toPage[0],
        el("span", { className: "gcrb__item-count" }, "x1"), // RAM gives no quantities.
        el(
          "div",
          { className: "gcrb__item-words" },
          el("p", { className: "gcrb__item-model" }, say("model", { sku })),
          el("p", { className: "gcrb__item-name" }, toPage[1]),
          price,
          badges,
        ),
      );
      items.push({ part, box, price, stock, badges, node, tags, toPage, newTab });
      return node;
    }

    function section(id, parts, index) {
      const name = say(`section_${id}`);
      return el(
        "section",
        { className: "gcrb__section" },
        el("h2", { className: "gcrb__section-title" }, el("span", { className: "gcrb__section-number" }, `${index + 1}.`), name),
        descriptions[id] && el("p", { className: "gcrb__section-text" }, descriptions[id]),
        el("ul", { className: "gcrb__items", role: "list" }, ...parts.map(item)),
      );
    }

    /** [section, its parts], in the app's order. A section this page doesn't know joins "Other parts". */
    function groupsOf(kit) {
      // RAM lists no parts for a few kits: the kit itself is all we can show.
      if (!kit.parts.length) return [["complete", [kit]]];
      const groups = new Map();
      for (const part of kit.parts) {
        const id = say(`section_${part.section}`) ? part.section : "other";
        groups.set(id, [...(groups.get(id) ?? []), part]);
      }
      return [...groups];
    }
    const sectionsOf = (kit) => groupsOf(kit).map(([id, parts], index) => section(id, parts, index));

    /** Labels of the kit itself: when it is sold as parts, only those no part has. */
    const ownLabels = (kit) => (kit.parts.length > 0 ? kit.labels.filter((label) => kit.soldAs === "kit" || !kit.parts.some((part) => part.labels.includes(label))) : []);

    function why(kit) {
      if (!kit.whyItFits.length) return null;
      return el(
        "details",
        { className: "gcrb__why" },
        el("summary", { className: "gcrb__why-title" }, say("why_title"), drawIcon("down")),
        el("ul", { className: "gcrb__why-list", role: "list" }, ...kit.whyItFits.map((text) => el("li", {}, text))),
      );
    }

    /* ----- Share, print and email (ram-builder-share.js) ----- */

    const action = (name, words, onclick) => el("button", { type: "button", className: "gcrb__action", onclick }, drawIcon(name), el("span", {}, words));

    /** A line under these buttons that says what happened. extra: a button, or a box to copy from. */
    function sayer() {
      const line = el("p", { className: "gcrb__said-line", role: "status" });
      const node = el("div", { className: "gcrb__said" }, line);
      let timer;
      // The line itself stays where it is, and is empty for a moment: or the same words aren't read out twice.
      const speak = (text = "", extra) => {
        clearTimeout(timer);
        setText(line, "");
        while (line.nextSibling) line.nextSibling.remove();
        if (extra) node.append(extra);
        if (text) timer = setTimeout(() => setText(line, text), 100);
      };
      return { node, speak };
    }
    const shared = sayer();
    const listed = sayer();
    function hush() {
      shared.speak();
      listed.speak();
    }

    /** Copying isn't allowed here: the shopper does it by hand. */
    function byHand({ speak }, words, text, rows) {
      const box = el("textarea", { className: "gcrb__said-box", readonly: true, rows, "aria-label": words });
      box.value = text;
      speak(words, box);
      box.focus({ preventScroll: true });
      box.select();
      if (rows > 1) box.scrollIntoView({ block: "nearest" }); // Not behind the bar at the bottom of a phone.
    }

    async function share() {
      const kit = kits[at];
      const url = linkTo(kit.sku);
      hush();
      const how = await shareLink({ title: say("results_title"), url });
      if (kit !== kits[at] || how === "closed") return;
      const whole = leftOut.get(kit.sku).size ? say("link_whole") : "";
      if (how === "failed") return byHand(shared, [say("copy_link"), whole].filter(Boolean).join(" "), url, 1);
      shared.speak(how === "shared" ? whole : [say("link_copied"), whole || say("link_paste")].join(" "));
    }

    /** What the shopper would buy now, ready for paper or an email. */
    function listNow() {
      const kit = kits[at];
      const now = basket(kit);
      const alone = !kit.parts.length;
      const whole = now.asOne && !alone; // One product: only the kit has a price, a stock and labels.
      const row = (id) => (part) => {
        const mine = alone ? full(kit) : together([part]);
        return {
          sku: part.sku,
          name: part.title ?? part.sku,
          section: say(`section_${id}`),
          price: !whole && mine.state === "ok" ? money(mine.amount) : "",
          notes: whole ? [] : [...(part.labels ?? []), ...(mine.soldOut?.length ? [say("out_of_stock")] : [])],
        };
      };
      const total = now.state === "ok" ? money(now.amount, true) : "";
      const open = separable(kit);
      const rows = groupsOf(kit).flatMap(([id, parts]) => parts.filter((part) => alone || now.parts.includes(part)).map(row(id)));
      return {
        sku: kit.sku,
        notes: isProduct(kit) && !now.asOne ? [] : [...ownLabels(kit), ...(whole && now.soldOut?.length ? [say("out_of_stock")] : [])],
        choices,
        rows,
        total,
        count: alone ? "" : now.parts.length > 1 ? say("parts_many", { count: now.parts.length }) : say("parts_one"), // Not known for a kit without a parts list.
        problem: total ? "" : noteFor(kit, now, open),
        drilling: kit.mayNeedDrilling ? say("drilling_note") : "",
        left: [...leftOut.get(kit.sku)],
        priced: (total || rows.some((one) => one.price)) && asked,
        link: linkTo(kit.sku),
      };
    }

    async function copyList(opener) {
      const text = paper.asText(listNow());
      if (await copy(text)) {
        opener.focus({ preventScroll: true }); // The button that was pressed goes away.
        listed.speak(say("list_copied"));
      } else byHand(listed, say("copy_text"), text, 3);
    }

    const copyButton = (opener) => el("button", { type: "button", className: "gcrb__link gcrb__said-button", onclick: () => copyList(opener) }, say("copy_list"));

    function email() {
      hush();
      window.location.href = paper.emailAddress(listNow());
      // No page can tell whether an email app opened.
      listed.speak(say("email_opening"), copyButton(mailer));
    }

    function printList() {
      hush();
      const kit = kits[at];
      paper.print(listNow(), () => kit === kits[at] && listed.speak(say("print_nothing"), copyButton(printer)));
    }

    const printer = action("print", say("print"), printList);
    const mailer = action("email", say("email"), email);

    const panel = el("div", { className: "gcrb__kit", id: ids.panel });
    const kitStock = el("span", { className: "gcrb__label" }, say("out_of_stock"));
    const count = { line: el("p", { className: "gcrb__sum-line" }), value: el("span") };
    count.line.append(el("span", {}, say("parts_label")), count.value);
    const total = el("span", { className: "gcrb__price" });
    const message = el("p", { className: "gcrb__sum-note" });
    const news = el("p", { className: "gcrb__sum-news", hidden: true }); // What came of adding to the cart.
    const wait = el("p", { className: "gcrb__hidden" }); // "Adding…" for screen readers: they may not read the button again.
    const sum = el("div", { role: "status", tabIndex: -1 }, count.line, el("p", { className: "gcrb__sum-total" }, el("span", {}, say("subtotal")), total), message, news, wait);
    const retry = () => {
      askPrices();
      sum.focus({ preventScroll: true }); // The button goes away.
      paint();
    };
    const again = el("button", { type: "button", className: "gcrb__link gcrb__sum-again", onclick: retry }, say("try_again"));
    const cart = button({ label: say("add_to_cart"), disabled: true, onClick: add });

    function tell(text, link) {
      news.replaceChildren(text ?? "", ...(link ? [" ", link] : []));
      news.hidden = !text;
    }

    /** This screen, for the cart: the outcome is only for a kit that is still on show. */
    const here = {
      paint: () => paint(),
      tell(words, sku) {
        if (kits[at].sku !== sku || !news.isConnected || news.closest("[aria-busy]")) return false;
        tell(...words);
        return true;
      },
    };

    function add() {
      const { sku } = kits[at];
      if (!store.busyWith(block)) tell();
      store.buy(block, {
        request: { kind: "kit", ...answers, kit: sku, without: [...leftOut.get(sku)] },
        sku,
        title: say("kit_reference", { sku }),
        opener: cart,
        screen: here,
        onRefused,
      });
    }

    function drawKit() {
      const kit = kits[at];
      tell();
      hush();
      const opened = panel.querySelector(".gcrb__why")?.open;
      const reasons = why(kit);
      items = [];
      kitTags = labels(ownLabels(kit));
      if (opened && reasons) reasons.open = true;
      panel.replaceChildren(
        el(
          "div",
          { className: "gcrb__reference" },
          el("p", { className: "gcrb__reference-number" }, say("kit_reference", { sku: kit.sku }), ...kitTags, kitStock),
          el("div", { className: "gcrb__reference-actions" }, printer, mailer),
          listed.node,
        ),
        ...[kit.mayNeedDrilling && el("p", { className: "gcrb__drilling" }, say("drilling_note")), reasons].filter(Boolean),
        ...sectionsOf(kit),
      );
      paint();
    }

    /** A price, or a grey bar while it is on its way. */
    function showPrice(node, { state, amount }, named) {
      node.classList.toggle("gcrb__price--waiting", state === "waiting");
      setText(node, state === "ok" ? money(amount, named) : "");
    }

    /** What to say under the total, if anything. */
    function noteFor(kit, { state, soldOut = [], asOne, parts }, open) {
      if (kit.parts.length && !parts.length) return say("none_ticked");
      if ([state, open].includes("failed")) return say("prices_failed");
      if (state === "none") return say("not_online");
      if (soldOut.length) return asOne || !kit.parts.length ? say("kit_out_of_stock") : say("parts_out_of_stock", { skus: soldOut.map((one) => one.sku).join(", ") });
      if (isProduct(kit) && !asOne) return say("sold_separately");
      return isProduct(kit) && kit.parts.length > 1 && open === "no" ? say("only_whole") : "";
    }

    /** Prices, stock and ticks of what is on screen now. */
    function paint() {
      const kit = kits[at];
      const out = leftOut.get(kit.sku);
      const now = basket(kit);
      const open = separable(kit);
      const busy = Boolean(store.busyWith(block)); // Nothing changes meanwhile, so the outcome is about what is on screen.
      const alone = !kit.parts.length; // No parts list: the one item is the kit itself.
      for (const { part, box, price, stock, badges, node, tags, toPage, newTab } of items) {
        const mine = alone ? full(kit) : together([part]);
        const sold = alone ? wholeOf(kit) : part;
        if (newTab.hidden && offerOf(sold)?.state === "ok") {
          toPage.forEach((link) => (link.href = pageFor(sold)));
          newTab.hidden = false;
        }
        const missing = !now.asOne && mine.soldOut?.length > 0;
        box.checked = !out.has(part.sku);
        box.disabled = busy || open !== "yes";
        // The price of a part says nothing when it isn't sold on its own.
        price.hidden = (!alone && isProduct(kit) && open === "no") || ["none", "failed"].includes(mine.state);
        showPrice(price, mine);
        stock.hidden = !missing;
        const bought = alone || !now.asOne; // Labels say something about what is bought: this part, or the whole kit.
        tags.forEach((tag) => (tag.hidden = !bought));
        badges.hidden = !(bought && tags.length) && !missing;
        node.classList.toggle("gcrb__item--out", missing);
      }
      kitTags.forEach((tag) => (tag.hidden = isProduct(kit) && !now.asOne));
      kitStock.hidden = !(now.asOne && now.soldOut?.length);
      setText(count.value, now.parts.length === 1 ? say("parts_one") : say("parts_many", { count: now.parts.length }));
      count.line.hidden = !kit.parts.length;
      showPrice(total, now, true);
      if (["none", "failed"].includes(now.state)) setText(total, "–");
      setText(message, noteFor(kit, now, open));
      message.hidden = !message.textContent;
      again.hidden = ![now.state, open].includes("failed");
      setText(wait, busy ? say("adding") : "");
      setText(cart, busy ? say("adding") : out.size ? say("add_parts") : say("add_to_cart"));
      // While adding it keeps the keyboard's place, so it isn't really switched off.
      cart.disabled = !busy && !(now.state === "ok" && !now.soldOut.length && (alone || now.parts.length));
      // A list without its prices, or without parts, helps nobody; when prices fail it is still a list.
      printer.disabled = mailer.disabled = now.state === "waiting" || !(alone || now.parts.length);
      if (busy) cart.setAttribute("aria-disabled", "true");
      else cart.removeAttribute("aria-disabled");
      select.disabled = busy;
      kits.forEach((one, index) => {
        tabs[index].disabled = busy;
        const price = full(one);
        showPrice(tabs[index].lastChild, price);
        setText(select.options[index], [nameOf(one), price.state === "ok" && money(price.amount)].filter(Boolean).join(" – "));
      });
      showPrice(pickedPrice, full(kit));
    }

    /* ----- Choosing an option: tabs, or one dropdown on a phone ----- */

    function choose(index) {
      if (index === at || store.busyWith(block)) return;
      at = index;
      mark();
      drawKit();
      onChoose(kits[at], at);
    }

    const tabs = kits.map((kit, index) =>
      el(
        "button",
        { type: "button", role: "tab", className: "gcrb__tab", id: ids.tabs[index], "aria-controls": ids.panel, onclick: () => choose(index) },
        el("span", {}, nameOf(kit)),
        " ",
        el("span", { className: "gcrb__price gcrb__tab-price" }),
      ),
    );
    const tabList = el("div", { className: "gcrb__tabs", role: "tablist", "aria-label": say("options") }, ...tabs);
    tabList.addEventListener("keydown", (event) => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return; // The browser's own, such as Alt + Left for Back.
      const next = { ArrowRight: (at + 1) % kits.length, ArrowLeft: (at + kits.length - 1) % kits.length, Home: 0, End: kits.length - 1 }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      choose(next);
      tabs[next].focus();
    });

    // The phone's own list opens; Figma's words lie over it, so they keep their size
    // without an iPhone zooming in on small letters.
    const picked = el("span", { className: "gcrb__pick-value", "aria-hidden": "true" });
    const pickedPrice = el("span", { className: "gcrb__price gcrb__pick-price", "aria-hidden": "true" });
    const select = el("select", { className: "gcrb__pick-list", "aria-label": say("options") }, ...kits.map((kit, index) => el("option", { value: index }, nameOf(kit))));
    select.addEventListener("change", () => choose(Number(select.value)));
    const pick = el("div", { className: "gcrb__pick" }, picked, pickedPrice, drawIcon("down"), select);

    function mark() {
      tabs.forEach((tab, index) => {
        tab.setAttribute("aria-selected", String(index === at));
        tab.tabIndex = index === at ? 0 : -1;
      });
      select.value = String(at);
      picked.textContent = nameOf(kits[at]);
      if (kits.length > 1) panel.setAttribute("aria-labelledby", ids.tabs[at]);
    }

    /* ----- The summary card: a bar at the bottom of a phone ----- */

    function help() {
      const link = contact ? el("a", { className: "gcrb__link", href: contact }, say("contact_us")) : phone && el("a", { className: "gcrb__link", href: phoneHref }, say("call", { phone }));
      return link && el("p", { className: "gcrb__sum-help" }, say("cant_find"), " ", link);
    }

    const summary = el(
      "div",
      { className: "gcrb__sum" },
      el("div", { className: "gcrb__sum-actions" }, action("share", say("share"), share), shared.node),
      sum,
      again,
      cart,
      help(),
    );

    if (kits.length > 1) panel.setAttribute("role", "tabpanel");
    mark();
    drawKit();
    askPrices();
    store.busyWith(block, here); // This screen was drawn again while adding.
    return el(
      "div",
      { className: `gcrb__content gcrb__results${kits.length > 1 ? "" : " gcrb__results--one"}` },
      el("div", { className: "gcrb__results-top" }, note, title),
      el("div", { className: "gcrb__results-main" }, ...(kits.length > 1 ? [tabList, pick] : []), panel),
      el("aside", { className: "gcrb__results-side", "aria-label": say("summary") }, summary),
    );
  }

  window.gcrb.results = results;
})();
