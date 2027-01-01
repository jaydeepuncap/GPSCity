/*
 * RAM Mount Builder: sharing a kit, and printing or emailing its parts list. Fetched
 * together with ram-builder-steps.js. Nothing is sent to our app or to anyone else: the
 * shopper's own share menu, clipboard, printer or email app does the work.
 * Shoppers can read this file: never put a secret in it.
 */
(() => {
  "use strict";

  const { el, dataOf, wordsOf } = window.gcrb;

  /** Some email apps on Windows cut off or refuse a longer address, and the email is one. */
  const LONGEST_EMAIL = 1900;

  /** True once it is on the clipboard. */
  async function copy(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false; // Not allowed, such as in some apps' own browsers.
    }
  }

  /**
   * On a phone or tablet: its own share menu. Elsewhere the link is copied.
   * Gives "shared", "copied", "closed" (the shopper changed their mind) or "failed".
   */
  async function shareLink({ title, url }) {
    if (navigator.share && window.matchMedia("(pointer: coarse)").matches) {
      try {
        await navigator.share({ title, url });
        return "shared";
      } catch (error) {
        // InvalidStateError: the menu is already open, after a double tap.
        if (["AbortError", "InvalidStateError"].includes(error.name)) return "closed";
      }
    }
    return (await copy(url)) ? "copied" : "failed";
  }

  /**
   * list, for all of the below: { sku, notes, choices, rows, total, count, problem, drilling, left, priced, link }.
   * rows: [{ sku, name, section, price, notes }]; price and total are ready to show, or "".
   * drilling: that it may need drilling, when nobody asked the shopper. problem: why there is no total. priced: when its prices and stock were asked, if it has any.
   */
  function partsList(block) {
    const say = wordsOf(block);
    const { shop, phone } = dataOf(block, "start");

    const dateOf = (moment) => {
      try {
        return new Intl.DateTimeFormat(block.dataset.language, { dateStyle: "long" }).format(moment);
      } catch {
        return moment.toDateString();
      }
    };
    const joined = (...words) => words.flat().filter(Boolean).join(", ");
    const totalLine = ({ count, total }) => [say("subtotal"), total, count && `(${count})`].filter(Boolean).join(" ");
    /** What is said under the parts, on paper and in the email. */
    const footnotes = ({ problem, drilling, left, priced }) => [problem, drilling, left.length > 0 && say("left_out", { skus: joined(left) }), priced && say("list_date", { date: dateOf(priced) })].filter(Boolean);

    /** As plain text. `short` leaves the names out. */
    function asText(list, short = false) {
      const lines = list.rows.map(({ sku, name, price, notes }) => ["x1", sku, !short && `- ${name}`, price && `- ${price}`, notes.length > 0 && `(${joined(notes)})`].filter(Boolean).join(" "));
      return [
        [[say("kit_reference", { sku: list.sku }), ...list.notes].join(" - "), list.choices && say("list_choices", { choices: list.choices })],
        lines,
        [list.total && totalLine(list), ...footnotes(list)],
        [`${say("list_online")} ${list.link}`, joined(shop, phone)],
      ]
        .map((part) => part.filter(Boolean).join("\r\n")) // The line ends an email needs (RFC 6068).
        .filter(Boolean)
        .join("\r\n\r\n");
    }

    /** An address that opens the shopper's own email app, with nobody filled in yet. */
    function emailAddress(list) {
      const subject = `${say("list_title")} ${list.sku}`;
      const bare = `${say("kit_reference", { sku: list.sku })}\r\n${list.drilling ? `${list.drilling}\r\n` : ""}${say("list_online")} ${list.link}`;
      const all = [asText(list), asText(list, true), bare].map((body) => `mailto:?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`);
      return all.find((one) => one.length <= LONGEST_EMAIL) ?? all.at(-1);
    }

    /* ----- On paper ----- */

    // The sheet has its own closed-off styles. "!important" because the theme's can still reach
    // its outside (:host), and some hide or fade everything they don't know.
    const SHEET = `
      :host { all: initial !important; display: block !important; color: #000 !important; font: 11pt/1.45 Inter, Arial, sans-serif !important; overflow-wrap: break-word !important; }
      @media not print { :host { display: none !important; } }
      header { display: flex; justify-content: space-between; gap: 24pt; margin-bottom: 14pt; }
      header p { text-align: right; }
      h1 { margin: 0; font: 500 20pt/1.2 "Fira Sans Condensed", "Arial Narrow", Arial, sans-serif; }
      p { margin: 0 0 4pt; }
      table { width: 100%; margin: 14pt 0 10pt; border-collapse: collapse; }
      thead { display: table-header-group; }
      tr { break-inside: avoid; }
      th, td { padding: 6pt 12pt 6pt 0; border-bottom: 0.75pt solid #999; text-align: left; vertical-align: top; }
      th { font-weight: 700; }
      th:last-child, td:last-child { padding-right: 0; }
      .price { text-align: right; white-space: nowrap; }
      th, .model { white-space: nowrap; }
      .note { display: block; font-size: 9.5pt; }
      .total { margin-bottom: 14pt; font-weight: 700; text-align: right; }
    `;
    // Only while printing, and only on paper: the store's page steps aside for the sheet.
    const PAGE = `
      @media not print { .gcrb-print { display: none !important; } }
      @media print {
        html, html body { display: block !important; position: static !important; width: auto !important; height: auto !important; min-height: 0 !important; margin: 0 !important; padding: 0 !important; overflow: visible !important; background: #fff !important; opacity: 1 !important; visibility: visible !important; transform: none !important; filter: none !important; }
        html body::before, html body::after, html body > :not(.gcrb-print) { display: none !important; }
        html body > .gcrb-print { display: block !important; }
      }
    `;

    function sheet(list) {
      const priced = list.rows.some((row) => row.price);
      const head = [say("list_quantity"), say("list_model"), say("list_part")].map((text) => el("th", { scope: "col" }, text));
      const rows = list.rows.map(({ sku, name, section, price, notes }) =>
        el(
          "tr",
          {},
          el("td", {}, "x1"),
          el("td", { className: "model" }, sku),
          el("td", {}, `${section}: ${name}`, notes.length > 0 && el("span", { className: "note" }, joined(notes))),
          priced && el("td", { className: "price" }, price),
        ),
      );
      return [
        el("header", {}, el("h1", {}, say("list_title")), el("p", {}, shop, phone && el("br"), phone)),
        el("p", {}, [say("kit_reference", { sku: list.sku }), ...list.notes].join(" - ")),
        list.choices && el("p", {}, say("list_choices", { choices: list.choices })),
        el("table", {}, el("thead", {}, el("tr", {}, ...head, priced && el("th", { scope: "col", className: "price" }, say("list_price")))), el("tbody", {}, ...rows)),
        list.total && el("p", { className: "total" }, totalLine(list)),
        ...footnotes(list).map((text) => el("p", {}, text)),
        el("p", {}, `${say("list_online")} ${list.link}`),
      ].filter(Boolean);
    }

    let tidy = () => {};

    /** onNothing(): this browser didn't print, such as the ones inside some apps. */
    function print(list, onNothing) {
      tidy();
      const host = el("div", { className: "gcrb-print" });
      host.attachShadow({ mode: "open" }).append(el("style", {}, SHEET), ...sheet(list));
      const page = el("style", {}, PAGE);
      const title = document.title;
      const named = say("kit_reference", { sku: list.sku });
      const signs = ["pointerdown", "keydown"];
      let started = false;
      const start = () => (started = true);
      const retitle = () => document.title === named && (document.title = title);
      const done = () => {
        signs.forEach((sign) => window.removeEventListener(sign, done, true));
        window.removeEventListener("beforeprint", start);
        window.removeEventListener("afterprint", retitle);
        host.remove();
        page.remove();
        retitle();
        tidy = () => {};
      };
      tidy = done;
      document.head.append(page);
      document.body.append(host);
      document.title = named; // The name of the file when it is saved as a PDF.
      window.addEventListener("beforeprint", start);
      window.addEventListener("afterprint", retitle);
      // Phones carry on before the sheet is drawn, so it goes when the shopper is back on the page.
      signs.forEach((sign) => window.addEventListener(sign, done, true));
      window.print?.();
      setTimeout(() => started || onNothing(), 1000);
    }

    return { asText, emailAddress, print };
  }

  Object.assign(window.gcrb, { copy, shareLink, partsList });
})();
