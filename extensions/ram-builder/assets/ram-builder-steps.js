/*
 * RAM Mount Builder: the questions (Device and Vehicle paths), one screen at a time.
 * Fetched by ram-builder.js when a shopper starts, or opens a link with answers.
 * Shoppers can read this file: never put a secret in it.
 *
 * The app decides which question comes next and which answers it has: after every
 * answer, all answers go to the app and the screen it returns is drawn. The page
 * address holds the answers, so refresh, the browser's Back and shared links work.
 */
(() => {
  "use strict";

  const { el, newId, dataOf, wordsOf, button, cards, errorBox, skeleton, appUrl, askApp, headerBottom, pathInAddress, partInAddress } = window.gcrb;

  /* ---------- The questions ---------- */

  /**
   * Each path's steps in the progress bar, and the app's questions behind each one. The
   * app may skip a question, or answer it by itself: see barSteps. "make" and
   * "model" are the device's on the Device path, and the vehicle's on the Vehicle path.
   */
  const PATHS = {
    device: [
      { id: "path", questions: [] },
      { id: "device", questions: ["device_type"] },
      { id: "model", questions: ["make", "model"] },
      { id: "holder", questions: ["case"] },
      { id: "vehicle", questions: ["vehicle_year", "vehicle_make", "vehicle_model", "where"] },
      { id: "location", questions: ["spot"] },
      { id: "mounting", questions: ["drilling"] },
    ],
    vehicle: [
      { id: "path", questions: [] },
      { id: "vehicle", questions: ["year", "make", "model"] },
      { id: "device", questions: ["device_type"] },
      { id: "location", questions: ["spot"] },
      { id: "mounting", questions: ["drilling"] },
    ],
  };
  /** Questions that share one screen, as dropdowns. */
  const PANELS = {
    device: [["make", "model"], ["vehicle_year", "vehicle_make", "vehicle_model"]],
    vehicle: [["year", "make", "model"]],
  };
  const NOT_SURE = "not-sure";
  const PLAIN = [NOT_SURE, "no-type"]; // Cards with only words.
  const CENTRED = ["case", "where", "drilling"]; // Rows Figma centres.

  const questionsOf = (path) => PATHS[path].flatMap((step) => step.questions);
  // In the page address, "device" is short for the app's "device_type" (?device=phone).
  const addressName = (question) => (question === "device_type" ? "device" : question);
  const ADDRESS_NAMES = ["path", "kit", "part", ...Object.keys(PATHS).flatMap(questionsOf).map(addressName)];

  /** "Without case" that nobody was asked isn't the shopper's choice. "With case" stays: it says what the kit is for. */
  const shown = (crumbs) => crumbs.filter((one) => !(one.question === "case" && one.option === "without" && one.automatic));

  /**
   * The progress bar for this screen, in the order staff gave the questions. A step that
   * was passed without an answer is left out: this shopper didn't need it. So is one
   * whose questions staff hid. Steps still to come show, as only the app knows which of
   * them it will ask.
   */
  function barSteps({ say, path, step, answers }) {
    const order = step.order ?? questionsOf(path); // The app before this version didn't send it.
    const placeOf = ({ questions: ids }) => order.findIndex((id) => ids.includes(id));
    const [first, ...others] = PATHS[path];
    const steps = [first, ...others.filter((one) => placeOf(one) >= 0).sort((a, b) => placeOf(a) - placeOf(b))];
    const asked = step.status === "question" ? step.question.id : null;
    const ahead = asked ? order.slice(order.indexOf(asked) + 1) : [];
    const crumbs = shown(step.breadcrumb);
    return steps.flatMap(({ id, questions: ids }) => {
      const label = say(`step_${id}`);
      if (ids.includes(asked)) return [{ id, label, state: "current" }];
      if (id === "path") return [{ id, label, value: say(`path_${path}`), state: "done" }];
      let mine = crumbs.filter((one) => ids.includes(one.question));
      // "2022 Ford F-150" says more than "Car & Truck".
      const vehicle = mine.filter((one) => one.question !== "where" && one.option !== NOT_SURE);
      mine = vehicle.length ? vehicle : mine.slice(-1); // Skipped: the place they chose instead, if any.
      if (!mine.length) return ahead.some((one) => ids.includes(one)) ? [{ id, label, state: "later" }] : [];
      const fixed = !answers.some((one) => ids.includes(one.question)); // The app's own answer: nothing to change.
      return [{ id, label, value: mine.map((one) => one.label).join(" "), state: "done", fixed }];
    });
  }

  const without = (answers, questions) => answers.filter((one) => !questions.includes(one.question));

  /** The answers in the page address, in the path's order: links can arrive with their parts in another. */
  function readAddress(path) {
    const query = new URLSearchParams(location.search);
    return questionsOf(path)
      .map((question) => ({ question, option: (query.get(addressName(question)) ?? "").trim().slice(0, 100) }))
      .filter((one) => one.option);
  }

  /**
   * The address for these answers; null is the start screen. `kit`: the option that is
   * open on the results screen, when it isn't the first. `part`: a part number that is
   * searched for. Everything else in it stays.
   */
  function addressFor(path, answers, kit, part) {
    const url = new URL(location.href);
    ADDRESS_NAMES.forEach((name) => url.searchParams.delete(name));
    if (answers) url.searchParams.set("path", path);
    answers?.forEach(({ question, option }) => url.searchParams.set(addressName(question), option));
    if (kit) url.searchParams.set("kit", kit);
    if (part) url.searchParams.set("part", part);
    return url;
  }

  /**
   * A link to share: the kit and the answers, and nothing else that is in the address now,
   * such as marks of the email or advert this shopper came from. "view": Shopify's own.
   */
  function linkTo(path, answers, kit) {
    const url = addressFor(path, answers, kit);
    [...url.searchParams.keys()].forEach((name) => [...ADDRESS_NAMES, "view"].includes(name) || url.searchParams.delete(name));
    url.hash = "";
    return url.href;
  }

  function questions(block, home) {
    const { dropdown, popup, progress, pictures, results, search } = window.gcrb; // From the files fetched with this one.
    const say = wordsOf(block);
    const { texts } = dataOf(block, "start");
    const market = block.dataset.country === "CA" ? "CA" : "US";

    let path = "device";
    /** Answers on screen; `later`: given before, for questions still to come. */
    let answers = [];
    let later = [];
    let step = null;
    let linked = null; // The kit a link asks for, until the results are there.
    let turn = 0; // Only the newest request may draw.

    const panelOf = (question) => PANELS[path].find((panel) => panel.includes(question)) ?? [question];
    /** The other path starts empty: the same question can mean something else there. */
    function take(id) {
      if (id === path) return;
      path = id;
      step = null;
      answers = [];
      later = [];
      linked = null;
      screen.replaceChildren(); // Nothing of the old path stays to be pressed.
    }

    const bar = progress({ say, steps: [], onBack: back, onRestart: restart, onEdit: edit });
    const screen = el("div", { className: "gcrb__screen" });
    const hint = el("p", { className: "gcrb__text" }); // Staff's help line for the question.
    const live = el("p", { className: "gcrb__hidden", role: "status" }); // Read out by screen readers.
    let timer;

    /** Dims the screen while the app is asked, and says so when it takes a moment. */
    function busy(on) {
      clearTimeout(timer);
      live.textContent = "";
      if (on) timer = setTimeout(() => (live.textContent = say("loading")), 400);
      if (on) screen.setAttribute("aria-busy", "true");
      else screen.removeAttribute("aria-busy");
    }

    /* ----- Asking the app ----- */

    const known = new Map();
    /** The app's screen for these answers, or null when it doesn't answer. */
    function ask(chosen) {
      const key = JSON.stringify([path, chosen]);
      if (!known.has(key)) {
        const url = appUrl(block, "v1/builder/step");
        const answer = url ? askApp(url, { path, market, chosen }) : Promise.resolve(null);
        known.set(
          key,
          answer.then((got) => {
            const good = ["question", "results", "error"].includes(got?.status) ? got : null;
            if (!good) known.delete(key); // Ask again next time.
            return good;
          }),
        );
      }
      return known.get(key);
    }

    /**
     * Finds the screen for `wanted`. Answers the app no longer accepts are left out,
     * and the ones after them are tried again. Returns the screen, the answers that
     * count, the ones still to come and whether one was refused; null without the app.
     */
    async function settle(wanted) {
      let queue = wanted;
      let refused = false;
      for (;;) {
        const got = await ask(queue);
        if (!got) return null;
        if (got.status !== "error") return { step: got, answers: queue, later: [], refused };
        if (!got.screen) return { step: null, answers: [], later: [], refused: true };
        const kept = got.screen.breadcrumb.filter((one) => !one.automatic).map(({ question, option }) => ({ question, option }));
        const waiting = queue.slice(kept.length);
        if (got.screen.status === "results") return { step: got.screen, answers: kept, later: [], refused };
        const asked = got.screen.question.id;
        // The first one waiting was refused; an answer further on may fit this question.
        const next = waiting.slice(1).find((one) => one.question === asked);
        if (!next) {
          refused ||= waiting[0].question === asked;
          return { step: got.screen, answers: kept, later: without(waiting, [asked]), refused };
        }
        const early = waiting[0].question === asked ? [] : [waiting[0]]; // Not refused, only given too soon.
        queue = [...kept, next, ...without(waiting.slice(1), [asked]), ...early];
      }
    }

    /* ----- Moving between screens ----- */

    /** The page address and the browser's own note of the screen on show. */
    let seen;
    const look = () => (seen = { page: location.pathname + location.search, hash: location.hash, gcrb: history.state?.gcrb });
    look();
    /** how: "push" (a new page in the browser's history) or "replace". */
    function write(how, state, url) {
      history[`${how}State`](state, "", url);
      look();
    }
    const remember = (url) => write("replace", { ...history.state, gcrb: { ...history.state?.gcrb, later } }, url);

    /**
     * Shows the screen after `wanted`. keep: answers to later questions; with `jump`
     * they are given again right away, as far as the app still accepts them.
     * move: put the keyboard on the new screen's title. pencil: the next answer jumps.
     */
    async function go(wanted, { keep = [], jump = false, from = "shopper", move = from !== "address", pencil = false } = {}) {
      const mine = ++turn;
      const kit = from === "shopper" ? linked : new URLSearchParams(location.search).get("kit");
      if (!bar.node.isConnected) {
        finder.leave();
        home.hide();
        block.append(bar.node, live, screen);
      }
      if (!step) emptyBar();
      // "Try again" is about to go: carry on from the next title or message.
      const held = screen.querySelector(".gcrb__error")?.contains(document.activeElement);
      const lost = () => held && document.activeElement === document.body;
      if (!screen.firstChild || screen.querySelector(".gcrb__error")) screen.replaceChildren(skeleton(block));
      busy(true);
      const found = await settle(jump ? [...wanted, ...keep] : wanted);
      if (mine !== turn || !block.isConnected) return;
      busy(false);
      // What was pressed can be gone with the screen before: then carry on from "Try again".
      if (!found) return fail(() => go(wanted, { keep, jump, from, pencil }), lost() || (move && document.activeElement === document.body));
      // Nothing in the address could be used.
      if (!found.step || (from === "address" && !found.answers.length && found.refused)) return toStart({ message: say("start_again"), how: "replace", move: move || lost() });
      ({ step, answers } = found);
      linked = step.status === "question" ? kit : null;
      const open = step.kits ? step.kits.slice(1).find((one) => one.sku === kit)?.sku : kit;
      later = jump ? found.later : [...found.later, ...without(keep, [...answers, ...found.later].map((one) => one.question))];
      if (from === "shopper") write("push", { gcrb: { later, jump: jump || pencil } }, addressFor(path, answers, open));
      else remember(addressFor(path, answers, open));
      // A link to a kit that is no longer among the best ones: maybe no longer sold, maybe only overtaken.
      const gone = kit && step.kits?.length > 0 && !step.kits.some((one) => one.sku === kit);
      draw({ notice: found.refused ? say("answers_changed") : gone ? say("kit_gone") : "", move: move || lost(), kit });
    }

    /** Leaves the current entry as it is on screen, so the browser's Back shows the answer ticked. */
    function choose(question, option) {
      const keep = without(later, [question]);
      const jump = Boolean(history.state?.gcrb?.jump) && keep.length > 0;
      later = [{ question, option }, ...keep];
      remember();
      go([...answers, { question, option }], { keep, jump });
    }

    /** Takes the questions off the page. */
    function leave() {
      turn += 1;
      step = null;
      linked = null;
      busy(false);
      bar.node.remove();
      live.remove();
      screen.replaceChildren();
      screen.remove();
      finder.leave();
    }

    function focusStart() {
      const title = block.querySelector(".gcrb__title--start");
      if (title) focusTitle(title);
      else block.querySelector("[data-gcrb-cards] button")?.focus({ preventScroll: true });
    }

    function toStart({ message, how = "push", move = true, restart: clear = false, ticked = path } = {}) {
      leave();
      write(how, { gcrb: { path: clear ? null : ticked, later: clear ? [] : [...answers, ...later] } }, addressFor(path));
      answers = [];
      later = history.state.gcrb.later;
      home.show({ message, path: clear ? null : ticked });
      if (move) focusStart();
    }

    /** Back: the screen before this one, with what was chosen there ticked. */
    function back() {
      const here = step?.status === "question" ? panelOf(step.question.id) : [];
      const before = without(answers, here);
      if (!before.length) return toStart();
      const start = without(before, panelOf(before.at(-1).question));
      go(start, { keep: [...answers.slice(start.length), ...later] });
    }

    /** The pencil: back to that step. Later answers are given again once it's changed. */
    function edit(id) {
      if (id === "path") return toStart();
      const at = answers.findIndex((one) => PATHS[path].find((each) => each.id === id).questions.includes(one.question));
      if (at < 0) return;
      const keep = [...answers.slice(at), ...later];
      go(answers.slice(0, at), { keep, pencil: true });
    }

    async function restart() {
      const answer = await popup({
        block,
        say,
        title: texts.restartTitle,
        text: texts.restartText,
        actions: [
          { id: "cancel", label: say("cancel"), kind: "second", safe: true },
          { id: "restart", label: say("restart"), kind: "main" },
        ],
      });
      if (answer === "restart") toStart({ restart: true });
    }

    async function noDrillFree() {
      const answer = await popup({
        block,
        say,
        title: texts.drillTitle,
        text: texts.drillText,
        actions: [
          { id: "back", label: say("go_back"), kind: "second", safe: true },
          { id: "allow", label: say("allow_drilling"), kind: "main" },
        ],
      });
      if (answer === "back") back();
      // Staff can hide "Drilling is OK"; "Not sure" shows those kits too.
      if (answer === "allow") choose("drilling", step.question.options.some((one) => one.id === "ok") ? "ok" : NOT_SURE);
    }

    /* ----- Drawing ----- */

    function focusTitle(title) {
      if (!title) return;
      title.tabIndex = -1;
      title.focus({ preventScroll: true });
      const top = block.getBoundingClientRect().top;
      if (top < headerBottom()) window.scrollBy({ top: top - headerBottom(), behavior: "instant" });
    }

    /** Before the app's first answer. */
    function emptyBar() {
      bar.update(PATHS[path].map(({ id }, at) => ({ id, label: say(`step_${id}`), state: at ? "later" : "done", value: say(`path_${path}`) })));
    }

    const drawBar = () => bar.update(barSteps({ say, path, step, answers }));

    function draw({ notice, move, kit }) {
      drawBar();
      const note = notice ? el("p", { className: "gcrb__notice", id: newId("notice") }, notice) : null;
      if (step.status === "results") {
        const { node, title } = step.kits.length ? drawResults(note, kit) : drawNoKit(note);
        screen.replaceChildren(node);
        if (move) focusTitle(title);
        return;
      }
      const body = panelOf(step.question.id).length > 1 ? drawPanel() : drawCards();
      const title = el("h1", { className: "gcrb__title", "aria-describedby": note?.id }, body.title);
      const help = block.querySelector("[data-gcrb-help]").content.cloneNode(true);
      showHint();
      screen.replaceChildren(
        el("div", { className: "gcrb__content" }, note, el("div", { className: "gcrb__intro" }, title, hint), ...body.parts, help),
      );
      if (move) focusTitle(title);
    }

    function showHint() {
      hint.textContent = step.question?.help ?? "";
      hint.hidden = !hint.textContent;
    }

    /** Staff's own picture, no bigger than a card needs on a sharp screen (Shopify makes the copy). */
    const sized = (address) => `${address}${address.includes("?") ? "&" : "?"}width=400`;
    const labelOf = (option) => (option.kits === undefined ? option.label : `${option.label} (${option.kits})`);
    const givenBefore = (question) => later.find((one) => one.question === question)?.option;

    function drawCards() {
      const { id, title, options } = step.question;
      const ticked = givenBefore(id);
      const row = cards(
        options.map((option) => ({
          title: labelOf(option),
          image: {
            src: option.image && sized(option.image),
            drawing: pictures[option.id.split("--").pop()] ?? pictures[`${id}-${option.id}`],
          },
          plain: PLAIN.includes(option.id) && !option.image, // Only words, unless staff chose a picture.
          selected: option.id === ticked,
          tip: id === "drilling" && option.id === NOT_SURE && texts.drillTip ? { label: say("difference"), text: texts.drillTip } : undefined,
          onChoose: (event) => {
            if (event.detail > 1) return; // The second half of a double-click meant for the screen before.
            if (option.hasKits === false) return noDrillFree();
            row.querySelectorAll(".gcrb__card-button").forEach((one) => one.setAttribute("aria-pressed", String(one === event.currentTarget)));
            choose(id, option.id);
          },
        })),
        { centred: CENTRED.includes(id) },
      );
      return { title, parts: [row] };
    }

    /** Several questions on one screen: a dropdown each, filled by its own call. */
    function drawPanel() {
      const ids = panelOf(step.question.id);
      const base = without(answers, ids);
      const names = ids.map((id) => say(`name_${id.replace("vehicle_", "")}`));
      const picks = [...answers, ...later].filter((one) => ids.includes(one.question) && one.option !== NOT_SURE);
      const buttons = el("div", { className: "gcrb__panel-buttons" });
      const mine = turn;

      const drops = ids.map((id, at) =>
        dropdown({ say, name: names[at], after: names[at - 1], locked: true, waiting: at === 0, onChange: (option) => pick(at, option.id) }),
      );

      /** Fills dropdown `at` from the app's answer. False when that question isn't the one asked. */
      function fill(at, got, value) {
        const own = got.breadcrumb.find((one) => one.question === ids[at] && one.automatic);
        if (own) drops[at].update({ options: [{ id: own.option, label: own.label }], value: own.option, locked: true, waiting: false });
        if (got.question?.id !== ids[at]) return false;
        const real = got.question.options.filter((one) => one.id !== NOT_SURE);
        const options = (real.length ? real : got.question.options).map((one) => ({ id: one.id, label: labelOf(one) }));
        drops[at].update({ options, value: options.some((one) => one.id === value) ? value : null, locked: false, waiting: false });
        return true;
      }

      const next = button({ label: say("next"), onClick: () => finish(picks) });
      const showNext = (on) => (on ? buttons.prepend(next) : next.remove());

      /** Every dropdown has an answer: on to the next screen. */
      function finish(given) {
        const keep = without(later, ids);
        const jump = Boolean(history.state?.gcrb?.jump) && keep.length > 0;
        // This entry keeps the panel: its address stops before the last answer.
        answers = [...base, ...given.slice(0, -1)];
        later = [given.at(-1), ...keep];
        write("replace", { ...history.state, gcrb: { later, jump } }, addressFor(path, answers, linked));
        go([...base, ...given], { keep, jump });
      }

      async function pick(at, option) {
        const now = ++turn;
        busy(false); // An earlier move is overtaken.
        // By question: one the app answered itself isn't among them.
        const cut = picks.findIndex((one) => ids.indexOf(one.question) >= at);
        picks.splice(cut < 0 ? picks.length : cut, picks.length, { question: ids[at], option });
        showNext(false);
        drops.slice(at + 1).forEach((drop, i) => drop.update({ options: [], value: null, locked: true, waiting: i === 0, slow: false }));
        timer = setTimeout(() => {
          live.textContent = say("loading_list");
          drops[at + 1]?.update({ slow: true });
        }, 400);
        const given = [...picks];
        const got = await ask([...base, ...given]);
        if (now !== turn || !block.isConnected) return;
        if (!got) return fail(() => go([...base, ...given], { keep: without(later, ids) }));
        if (at + 1 < ids.length && fill(at + 1, got)) {
          step = got;
          answers = [...base, ...given];
          later = without(later, ids);
          remember(addressFor(path, answers, linked));
          drawBar();
          showHint();
          busy(false);
          if (drops[at].node.contains(document.activeElement)) drops[at + 1].focus();
          else live.textContent = say("select", { name: names[at + 1] }); // The keyboard is elsewhere: say that it's ready.
        } else finish(given);
      }

      (async () => {
        const chain = [...base];
        // Asked at the same time: each dropdown needs its own answer from the app.
        picks.forEach((_, at) => ask([...base, ...picks.slice(0, at)]));
        for (let at = 0; at < ids.length; at++) {
          const got = await ask(chain);
          if (mine !== turn) return;
          if (!got) return fail(() => go(answers, { keep: later, from: "redraw" }));
          const given = picks.find((one) => one.question === ids[at]);
          if (ids[0] === "vehicle_year" && at === 0) { // Only here does skipping leave the panel.
            const skip = got.question?.id === ids[0] && got.question.options.find((one) => one.id === NOT_SURE);
            if (skip) buttons.append(button({ label: skip.label, onClick: () => choosePanel(ids[0], NOT_SURE) }));
          }
          if (!fill(at, got, given?.option)) {
            // Not asked: answered by the app itself, or of no use any more.
            if (!got.breadcrumb.some((one) => one.question === ids[at])) drops[at].update({ options: [{ id: "", label: say("not_needed") }], value: "", waiting: false });
            continue;
          }
          if (!given || !got.question.options.some((one) => one.id === given.option)) {
            picks.splice(picks.indexOf(given) < 0 ? picks.length : picks.indexOf(given));
            return;
          }
          chain.push(given);
        }
        showNext(true);
      })();

      function choosePanel(question, option) {
        answers = base;
        later = without(later, ids);
        remember(addressFor(path, base, linked));
        choose(question, option);
      }

      const panel = el("div", { className: "gcrb__panel" }, el("div", { className: "gcrb__panel-drops" }, ...drops.map((drop) => drop.node)));
      if (path === "vehicle") {
        home.has("device").then((on) => {
          if (on) panel.append(el("button", { type: "button", className: "gcrb__panel-link", onclick: (event) => event.detail > 1 || switchTo("device") }, say("vehicle_missing")));
        });
      }
      return {
        title: say(ids[0] === "make" ? "title_model" : "title_vehicle"),
        parts: [el("div", { className: "gcrb__panel-part" }, panel, buttons)],
      };
    }

    function drawResults(note, chosen) {
      const title = el("h1", { className: "gcrb__title gcrb__title--results", "aria-describedby": note?.id }, say("results_title"));
      const onChoose = (kit, index) => write("replace", history.state, addressFor(path, answers, index ? kit.sku : null));
      const choices = shown(step.breadcrumb).filter((one) => !PLAIN.includes(one.option)).map((one) => one.label).join(", ");
      const [mine, given] = [path, answers]; // This screen's own, also when the next one is on its way.
      return {
        title,
        node: results({
          block,
          title,
          note,
          kits: step.kits,
          chosen,
          onChoose,
          onRefused: () => known.clear(),
          answers: { path, market, chosen: answers },
          choices,
          linkTo: (sku) => linkTo(mine, given, sku),
        }),
      };
    }

    function drawNoKit(note) {
      const { phone, phoneHref } = dataOf(block, "start");
      const [before, after] = (phone ? say("no_kit_call", { phone: "|" }) : say("no_kit_text")).split("|");
      const title = el("h1", { className: "gcrb__subtitle", "aria-describedby": note?.id }, say("no_kit_title"));
      const box = el(
        "div",
        { className: "gcrb__empty" },
        title,
        el("p", { className: "gcrb__text" }, before, after && el("a", { className: "gcrb__link", href: phoneHref }, phone), after),
        el("div", { className: "gcrb__empty-buttons" }, button({ label: say("go_back"), kind: "second", onClick: back }), button({ label: say("restart"), onClick: restart })),
      );
      return { title, node: el("div", { className: "gcrb__content" }, note, box) };
    }

    function fail(retry, move) {
      busy(false);
      const had = move || screen.contains(document.activeElement);
      const box = errorBox(block, retry);
      screen.replaceChildren(el("div", { className: "gcrb__content" }, box));
      if (had) box.querySelector("button").focus({ preventScroll: true });
    }

    /* ----- Looking up a part number (ram-builder-search.js) ----- */

    const finder = search({
      block,
      focusTitle,
      addressFor: (part) => addressFor(null, null, null, part),
      write,
      deviceAddress: () => addressFor("device", []),
      hasDevice: () => home.has("device"),
      onDevice: () => switchTo("device"),
      onBack: () => toStart({ ticked: home.ticked() ?? history.state?.gcrb?.path ?? null }), // Not `path`: maybe no path was ever chosen.
    });

    function lookUp(part, options) {
      leave();
      home.hide();
      answers = [];
      take(history.state?.gcrb?.path ?? path); // After a refresh too: whose answers these are.
      later = history.state?.gcrb?.later ?? later;
      finder.show(part, options);
    }

    /* ----- The browser's own Back and Forward ----- */

    function onMove() {
      if (!block.isConnected) return window.removeEventListener("popstate", onMove);
      // A link to a place on this page (href="#…") also counts as a move: the screen stays as it is.
      const now = history.state?.gcrb;
      const samePlace = !now || location.hash !== seen.hash || JSON.stringify(now) === JSON.stringify(seen.gcrb);
      // Not when the start screen has just made way for a first question that isn't here yet.
      const drawn = pathInAddress() || partInAddress() || home.shown();
      if (samePlace && drawn && seen.page === location.pathname + location.search) {
        return write("replace", { ...history.state, gcrb: now ?? seen.gcrb });
      }
      look();
      block.querySelectorAll(".gcrb__popup[open]:not([data-gcrb-stays])").forEach((box) => box.close()); // About the screen before.
      const kept = history.state?.gcrb;
      const id = pathInAddress();
      if (!id && partInAddress()) return lookUp(partInAddress(), { from: "browser" });
      take(id ?? kept?.path ?? path);
      if (id) return void go(readAddress(id), { keep: kept?.later ?? [], from: "browser" });
      leave();
      answers = [];
      later = kept?.later ?? [];
      home.show({ path: kept?.path });
      focusStart();
    }
    window.addEventListener("popstate", onMove);

    /** The first question of a path, with what was given on it before still ticked. */
    function switchTo(id) {
      take(id);
      // On the start screen: the browser's Back shows this card ticked.
      if (!pathInAddress()) write("replace", { ...history.state, gcrb: { path, later } });
      go([], { keep: later });
    }

    return {
      begin: switchTo,
      search: (part) => lookUp(part),
      fromAddress(move) {
        if (!pathInAddress()) return lookUp(partInAddress(), { from: "address", move });
        take(pathInAddress());
        go(readAddress(path), { keep: history.state?.gcrb?.later ?? [], from: "address", move });
      },
    };
  }

  Object.assign(window.gcrb, { questions, barSteps });
})();
