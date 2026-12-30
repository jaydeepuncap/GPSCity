/*
 * RAM Mount Builder: the homepage shortcuts. They are plain links and work without
 * this file. It asks the app which devices have kits, hides the others, and uses the
 * name and picture staff gave a device. The homepage loads only this file, not the Builder's.
 */
(() => {
  "use strict";

  const TIMEOUT_MS = 10000;

  /** The Builder's first question on its Device path: null when the app doesn't answer. */
  async function askDevices({ proxyPath = "", country }) {
    const address = proxyPath.trim().replace(/^\/+|\/+$/g, "");
    if (!/^[\w-]+(\/[\w-]+)*$/.test(address)) return null; // Always this store.
    try {
      const res = await fetch(`${window.Shopify?.routes?.root || "/"}${address}/v1/builder/step`, {
        method: "POST",
        headers: { Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify({ path: "device", market: country === "CA" ? "CA" : "US", chosen: [] }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      return res.ok ? await res.json() : null;
    } catch {
      return null;
    }
  }

  /**
   * The devices with kits. [] when the Device path is off, or no device can be chosen.
   * null: no answer, so change nothing.
   */
  function devicesIn(answer) {
    if (answer?.status === "error") return [];
    if (!["question", "results"].includes(answer?.status)) return null;
    if (answer.question?.id === "device_type") return answer.question.options.filter((one) => one.hasKits !== false);
    // Not asked: with only one device left, the app has chosen it already.
    const only = answer.breadcrumb?.find((one) => one.question === "device_type");
    return only ? [{ id: only.option, label: only.label, image: only.image }] : [];
  }

  /** Staff's picture takes the drawing's place once it has loaded; if it never does, the drawing stays. */
  function showPicture(card, address) {
    const picture = new Image();
    picture.alt = ""; // The device's name is right above it.
    picture.className = "gcrb__card-picture";
    picture.addEventListener("load", () => card.querySelector(".gcrb__card-picture")?.replaceWith(picture), { once: true });
    picture.src = `${address}${address.includes("?") ? "&" : "?"}width=400`;
  }

  async function check(block) {
    const devices = devicesIn(await askDevices(block.dataset));
    const note = block.querySelector("[data-gcrb-status]"); // Only in the theme editor.
    const tell = (text) => {
      if (!note) return;
      note.textContent = text;
      note.hidden = !text;
    };
    if (!devices) return tell(note?.dataset.textFail);

    const gone = [];
    const cards = [...block.querySelectorAll("[data-gcrb-device]")];
    for (const card of cards) {
      const title = card.querySelector(".gcrb__card-title");
      const device = devices.find((one) => one.id === card.dataset.gcrbDevice);
      card.hidden = !device;
      if (!device) gone.push(title.textContent);
      else {
        if (device.label) title.textContent = device.label;
        if (device.image) showPicture(card, device.image);
      }
    }
    // Nothing left to press: no heading alone either. Staff still see why.
    block.hidden = !note && gone.length === cards.length;
    tell(gone.length ? note?.dataset.textHidden.replace("[names]", gone.join(", ")) : "");
  }

  // Asked just before the buttons come into view, so nothing jumps and other visits cost nothing.
  const near = new IntersectionObserver(
    (entries) => {
      for (const { isIntersecting, target } of entries) {
        if (!isIntersecting) continue;
        near.unobserve(target);
        check(target);
      }
    },
    { rootMargin: "800px" },
  );

  const start = (scope) => scope.querySelectorAll('[data-gcrb="shortcuts"]').forEach((block) => near.observe(block));
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => start(document));
  else start(document);
  // The theme editor redraws a section without reloading the page.
  document.addEventListener("shopify:section:load", (event) => start(event.target));
})();
