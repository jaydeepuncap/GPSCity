/*
 * RAM Mount Builder: each path's steps, the progress bar's list of them, and the
 * answers in the page address. Used by ram-builder-steps.js, and fetched with it.
 * Shoppers can read this file: never put a secret in it.
 */
(() => {
  "use strict";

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
  const NOT_SURE = "not-sure";

  /** A question staff added themselves, known by the form of its id. Each is a step of its own, named by the app. */
  const isOwn = (question) => /^q_[a-z0-9]{6}$/.test(question);
  const MAX_OWN = 10; // In an address; a path has fewer.

  const questionsOf = (path) => PATHS[path].flatMap((step) => step.questions);
  // In the page address, "device" is short for the app's "device_type" (?device=phone).
  const addressName = (question) => (question === "device_type" ? "device" : question);
  const ADDRESS_NAMES = ["path", "kit", "part", ...Object.keys(PATHS).flatMap(questionsOf).map(addressName)];
  const inAddress = (name) => ADDRESS_NAMES.includes(name) || isOwn(name);

  /** "Without case" that nobody was asked isn't the shopper's choice. "With case" stays: it says what the kit is for. */
  const shown = (crumbs) => crumbs.filter((one) => !(one.question === "case" && one.option === "without" && one.automatic));

  /**
   * The progress bar for this screen, in the order staff gave the questions. A step that
   * was passed without an answer is left out: this shopper didn't need it. So is one
   * whose questions staff hid, or skip for the answers so far: the app leaves those out of
   * `order`. Other steps still to come show, as only the app knows which of them it will ask.
   */
  function barSteps({ say, path, step, answers }) {
    const order = step.order ?? questionsOf(path); // The app before this version didn't send it.
    const placeOf = ({ questions: ids }) => order.findIndex((id) => ids.includes(id));
    const [first, ...others] = PATHS[path];
    const own = order.filter(isOwn).map((id) => ({ id, questions: [id] }));
    const steps = [first, ...[...others, ...own].filter((one) => placeOf(one) >= 0).sort((a, b) => placeOf(a) - placeOf(b))];
    const asked = step.status === "question" ? step.question.id : null;
    const ahead = asked ? order.slice(order.indexOf(asked) + 1) : [];
    const crumbs = shown(step.breadcrumb);
    return steps.flatMap(({ id, questions: ids }) => {
      const label = isOwn(id) ? (step.names?.[id] ?? "") : say(`step_${id}`);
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

  /**
   * The answers in the page address, in the path's order: links can arrive with their parts in another.
   * Staff's own questions, which this file can't place, stay after the one they follow in the address.
   */
  function readAddress(path) {
    const query = new URLSearchParams(location.search);
    const names = questionsOf(path);
    const found = names.filter((question) => query.has(addressName(question)));
    let before = null;
    let left = MAX_OWN;
    for (const name of new Set(query.keys())) {
      const own = isOwn(name);
      const question = own ? name : names.find((one) => addressName(one) === name);
      if (!question || (own && --left < 0)) continue;
      if (own) found.splice(found.indexOf(before) + 1, 0, question);
      before = question;
    }
    return found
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
    [...url.searchParams.keys()].forEach((name) => inAddress(name) && url.searchParams.delete(name));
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
    [...url.searchParams.keys()].forEach((name) => inAddress(name) || name === "view" || url.searchParams.delete(name));
    url.hash = "";
    return url.href;
  }

  Object.assign(window.gcrb, { PATHS, isOwn, shown, barSteps, readAddress, addressFor, linkTo });
})();
