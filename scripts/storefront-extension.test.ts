import { describe, expect, it } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";
import { gzipSync } from "node:zlib";
import { Script } from "node:vm";
import { defaultFlow } from "../engine/questions/flow";
import { SECTIONS } from "../worker/builder/kit-sections";

/**
 * The storefront extension's own rules (extensions/ram-builder). Shoppers can
 * read every file in it, so these checks also guard against secrets and Figma's
 * sample data. Tests live here because Shopify only accepts its own folders
 * inside an extension.
 * https://shopify.dev/docs/apps/build/online-store/theme-app-extensions/configuration
 */
const ROOT = join(process.cwd(), "extensions", "ram-builder");
const list = (dir: string) => (existsSync(join(ROOT, dir)) ? readdirSync(join(ROOT, dir)).map((f) => `${dir}/${f}`) : []);
const read = (f: string) => readFileSync(join(ROOT, f), "utf8");

const files = ["shopify.extension.toml", ...["assets", "blocks", "snippets", "locales"].flatMap(list)];
const text = files.filter((f) => [".liquid", ".js", ".css", ".json", ".toml", ".svg"].includes(extname(f)));
const blocks = list("blocks");

const schemaOf = (f: string) => {
  const found = read(f).match(/{%-?\s*schema\s*-?%}([\s\S]*?){%-?\s*endschema\s*-?%}/);
  if (!found) throw new Error(`${f} has no schema`);
  return JSON.parse(found[1]);
};

/** Selectors of every rule, without comments, at-rule names or keyframe steps. */
const selectors = (css: string) =>
  [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{};]+)\{/g)]
    .map((m) => m[1].trim())
    .filter((s) => !s.startsWith("@"))
    .flatMap((s) => s.split(/,(?![^()]*\))/).map((one) => one.trim()))
    .filter((s) => !/^(from|to|[\d.]+%)$/.test(s));

/** Starts at our block, and doesn't step out to the theme's elements beside it. */
const isOurs = (s: string) => /^\.gcrb(-block)?(?![\w-])/.test(s) && !/^\.gcrb(-block)?(?:[.:[][^\s+~>]*)*\s*[+~]/.test(s);

describe("storefront extension", () => {
  it("has only the folders Shopify accepts", () => {
    const allowed = new Set(["assets", "blocks", "snippets", "locales", "shopify.extension.toml", "package.json"]);
    expect(readdirSync(ROOT).filter((f) => !allowed.has(f))).toEqual([]);
  });

  it.each(blocks)("%s: valid settings, short name, files exist", (f) => {
    const schema = schemaOf(f);
    expect(schema.target).toBe("content");
    expect(schema.name.length).toBeLessThan(25);
    for (const file of [schema.stylesheet, schema.javascript].filter(Boolean)) {
      expect(files).toContain(`assets/${file}`);
    }
    const ids = schema.settings.flatMap((s: { id?: string }) => s.id ?? []);
    expect(new Set(ids).size).toBe(ids.length);
    // Shopify refuses a block with more than 6 headings and notes in its settings.
    expect(schema.settings.filter((s: { type: string }) => /^(header|paragraph)$/.test(s.type)).length).toBeLessThanOrEqual(6);
    // Every setting the block reads exists, and every setting is read.
    const used = new Set([...read(f).matchAll(/block\.settings\.(\w+)/g)].map((m) => m[1]));
    expect([...used].sort()).toEqual([...ids].sort());
  });

  it("the results screen: every section the app can send has its own line for staff to change", () => {
    const start = read("blocks/mount-builder.liquid").match(/"sections": \{([\s\S]*?)\n {6}\}/)![1];
    const wired = SECTIONS.map((id) => `"${id}": {{ block.settings.section_${id} | json }}`);
    expect(start.split("\n").map((line) => line.trim().replace(/,$/, "")).filter(Boolean).sort()).toEqual(wired.sort());
  });

  it("the block's data for the script stays readable, whatever staff fill in", () => {
    for (const value of ['"text"', "null"]) {
      for (const [, body] of read("blocks/mount-builder.liquid").matchAll(/<script type="application\/json"[^>]*>([\s\S]*?)<\/script>/g)) {
        const filled = body.replace(/{% if[\s\S]*?{% endif %}/g, "null").replace(/{{[\s\S]*?}}/g, value);
        expect(() => JSON.parse(filled)).not.toThrow();
      }
    }
  });

  it("uses only fixed text that exists in the language file", () => {
    const words = JSON.parse(read("locales/en.default.json"));
    const used = text.flatMap((f) => [...read(f).matchAll(/'([\w.]+)'\s*\|\s*t\b/g)].map((m) => m[1]));
    const missing = used.filter((key) => typeof key.split(".").reduce((at, part) => at?.[part], words) !== "string");
    expect(used.length).toBeGreaterThan(0);
    expect(missing).toEqual([]);
  });

  it("gives the script every word it asks for, as plain text", () => {
    const liquid = read("blocks/mount-builder.liquid");
    const given = [...liquid.matchAll(/"(\w+)": {{ 'builder\.(\w+)' \| t/g)].map((m) => [m[1], m[2]]);
    const js = files.filter((f) => f.endsWith(".js")).map(read).join("\n");
    const asked = [...js.matchAll(/(?:say|square|wordsOf\(block\))\("(\w+)"/g)].map((m) => m[1]);
    // Words asked for by path, step or dropdown name: say(`path_${path}`), say(`step_${id}`), say(`name_${id}`).
    const steps = [...js.matchAll(/\{ id: "(\w+)", questions: \[(.*?)\]/g)];
    asked.push(...steps.map((m) => `step_${m[1]}`));
    const panels = js.match(/const PANELS = \{([\s\S]*?)\n {2}\};/)![1];
    const dropdowns = [...panels.matchAll(/"(\w+)"/g)].map((m) => m[1]);
    asked.push(...dropdowns.map((id) => `name_${id.replace("vehicle_", "")}`), "title_model", "title_vehicle");
    asked.push(...[...panels.matchAll(/^ {4}(\w+):/gm)].map((m) => `path_${m[1]}`));
    expect([steps.length, dropdowns.length]).toEqual([12, 8]); // Device path: 7 steps, 5 dropdowns. Vehicle path: 5 and 3.
    // Results: say(`section_${id}`), for every section the app can send, and a kit without a parts list.
    asked.push(...SECTIONS.map((id) => `section_${id}`), "section_complete");
    expect(given.every(([key, word]) => key === word)).toBe(true);
    expect([...new Set(asked)].sort()).toEqual(given.map(([key]) => key).sort());
    // Shopify escapes these characters, so they would show up as codes on a button.
    const words = JSON.parse(read("locales/en.default.json")).builder;
    // [step], [value] and [name] reach the script exactly as the words need them.
    const passed = [...liquid.matchAll(/"(\w+)": {{ 'builder\.\w+' \| t(.*?) \| json }}/g)].map((m) => [m[1], m[2]]);
    const needed = given.map(([key]) => {
      const names = [...words[key].matchAll(/{{ (\w+) }}/g)].map((m) => `${m[1]}: '[${m[1]}]'`);
      return [key, names.length ? `: ${names.join(", ")}` : ""];
    });
    expect(passed).toEqual(needed);
    expect(given.filter(([key]) => /[<>&"']/.test(words[key])).map(([key]) => key)).toEqual([]);
  });

  describe("the progress bar", () => {
    const words = JSON.parse(read("locales/en.default.json")).builder;
    const gcrb: any = {};
    new Script(read("assets/ram-builder-path.js")).runInNewContext({ window: { gcrb } });
    type Crumb = [question: string, label: string, automatic?: boolean, option?: string];
    /** "Step: answer", "[step now]" or "(step to come)"; "=" for an answer that can't be changed. */
    const bar = (path: string, now: string | null, given: Crumb[], order?: string[], names?: Record<string, string>) => {
      const breadcrumb = given.map(([question, label, automatic = false, option = label.toLowerCase()]) => ({ question, label, automatic, option }));
      const step = now ? { status: "question", question: { id: now }, breadcrumb, order, names } : { status: "results", breadcrumb, order, names };
      const answers = breadcrumb.filter((one) => !one.automatic);
      return Array.from(gcrb.barSteps({ say: (key: string) => words[key], path, step, answers }) as any[]).map(({ label, value, state, fixed }) =>
        state === "current" ? `[${label}]` : state === "later" ? `(${label})` : `${label}${fixed ? "=" : ": "}${value}`,
      );
    };
    const L = (id: string) => words[`step_${id}`];
    const RADIO: Crumb = ["device_type", "Radio (Handheld)"];
    const PHONE: Crumb[] = [["device_type", "Phone"], ["make", "Acme"], ["model", "P1"]];
    const first = `${L("path")}: ${words.path_device}`;

    it("before the device is known: every step", () => {
      expect(bar("device", "device_type", [])).toEqual([first, `[${L("device")}]`, ...["model", "holder", "vehicle", "location", "mounting"].map((id) => `(${L(id)})`)]);
    });

    it("a radio that isn't asked for its make and model: five steps, up to the results", () => {
      expect(bar("device", "where", [RADIO])).toEqual([first, `${L("device")}: Radio (Handheld)`, `[${L("vehicle")}]`, `(${L("location")})`, `(${L("mounting")})`]);
      expect(bar("device", null, [RADIO, ["where", "Boat"], ["spot", "Rail"], ["drilling", "No drilling"]])).toEqual([
        first, `${L("device")}: Radio (Handheld)`, `${L("vehicle")}: Boat`, `${L("location")}: Rail`, `${L("mounting")}: No drilling`,
      ]);
    });

    it("a phone keeps its holder step when it was asked, or when only kits for a case are left", () => {
      expect(bar("device", "where", [...PHONE, ["case", "With case", false, "with"]])).toContain(`${L("holder")}: With case`);
      expect(bar("device", "where", [...PHONE, ["case", "With case", true, "with"]])).toContain(`${L("holder")}=With case`);
      expect(bar("device", "where", [...PHONE, ["case", "Without case", true, "without"]]).join()).not.toContain(L("holder"));
    });

    it("the make only, answered by the app: the step stays", () => {
      expect(bar("device", "model", [["device_type", "Phone"], ["make", "Acme", true]])).toContain(`[${L("model")}]`);
      expect(bar("device", "where", [["device_type", "Phone"], ["make", "Acme", true], ["model", "P1", true]])).toContain(`${L("model")}=Acme P1`);
    });

    it("follows the order staff gave the questions, without the ones they hid", () => {
      const order = ["device_type", "make", "model", "drilling", "where", "spot"]; // Drilling first; the case question hidden.
      const start = [first, `${L("device")}: Phone`, `${L("model")}: Acme P1`];
      expect(bar("device", "drilling", PHONE, order)).toEqual([...start, `[${L("mounting")}]`, `(${L("vehicle")})`, `(${L("location")})`]);
      expect(bar("device", "where", [...PHONE, ["drilling", "No drilling"]], order)).toEqual([...start, `${L("mounting")}: No drilling`, `[${L("vehicle")}]`, `(${L("location")})`]);
      expect(bar("device", "device_type", [], order).join()).not.toContain(L("holder"));
    });

    it("a step a condition skips is gone from the start, and the bar stays right at the results", () => {
      const order = ["device_type", "make", "model", "where", "drilling"]; // The app left out "case" and "spot".
      const start = [first, `${L("device")}: Phone`, `${L("model")}: Acme P1`];
      expect(bar("device", "where", PHONE, order)).toEqual([...start, `[${L("vehicle")}]`, `(${L("mounting")})`]);
      expect(bar("device", null, [...PHONE, ["where", "Boat"], ["drilling", "No drilling"]], order)).toEqual([...start, `${L("vehicle")}: Boat`, `${L("mounting")}: No drilling`]);
    });

    it("a question staff added is a step of its own, in its place, with the name the app gives", () => {
      const order = ["device_type", "make", "model", "q_attach", "where", "drilling"];
      const names = { q_attach: "Attachment" };
      const start = [first, `${L("device")}: Phone`, `${L("model")}: Acme P1`];
      expect(bar("device", "make", PHONE.slice(0, 1), order, names)).toEqual([...start.slice(0, 2), `[${L("model")}]`, "(Attachment)", `(${L("vehicle")})`, `(${L("mounting")})`]);
      expect(bar("device", "q_attach", PHONE, order, names)).toEqual([...start, "[Attachment]", `(${L("vehicle")})`, `(${L("mounting")})`]);
      expect(bar("device", "where", [...PHONE, ["q_attach", "Suction"]], order, names)).toEqual([...start, "Attachment: Suction", `[${L("vehicle")}]`, `(${L("mounting")})`]);
      expect(bar("device", "where", [...PHONE, ["q_attach", "Suction", true]], order, names)).toContain("Attachment=Suction");
      expect(bar("device", "where", PHONE, order, names).join()).not.toContain("Attachment"); // Passed without an answer.
    });

    it("a laptop is asked about the vehicle: no model or holder step", () => {
      const order = ["device_type", "make", "model", "case", "vehicle_year", "vehicle_make", "vehicle_model", "where", "spot", "drilling"];
      const start = [first, `${L("device")}: Laptop`];
      expect(bar("device", "vehicle_year", [["device_type", "Laptop"]], order)).toEqual([...start, `[${L("vehicle")}]`, `(${L("location")})`, `(${L("mounting")})`]);
      const skipped: Crumb[] = [["device_type", "Laptop"], ["vehicle_year", "Skip selection", false, "not-sure"]];
      expect(bar("device", "drilling", skipped, order)).toEqual([...start, `${L("vehicle")}: Skip selection`, `[${L("mounting")}]`]);
    });

    it("the Vehicle path, ending early: only what was answered", () => {
      const vehicle: Crumb[] = [["year", "2022"], ["make", "Ford"], ["model", "F-150"]];
      expect(bar("vehicle", null, vehicle)).toEqual([`${L("path")}: ${words.path_vehicle}`, `${L("vehicle")}: 2022 Ford F-150`]);
      expect(bar("vehicle", "drilling", [...vehicle, ["device_type", "Laptop"]])).toEqual([
        `${L("path")}: ${words.path_vehicle}`, `${L("vehicle")}: 2022 Ford F-150`, `${L("device")}: Laptop`, `[${L("mounting")}]`,
      ]);
    });
  });

  describe("the page address", () => {
    /** The script, on a page with this address. */
    const on = (search: string) => {
      const gcrb: any = {};
      const location = { search, href: `https://shop.example/pages/build${search}` };
      new Script(read("assets/ram-builder-path.js")).runInNewContext({ window: { gcrb }, location, URL, URLSearchParams });
      return gcrb;
    };
    const given = (search: string, path = "device") => Array.from(on(search).readAddress(path) as any[]).map((one) => `${one.question}=${one.option}`);

    it("links from before, also with their parts in another order", () => {
      expect(given("?path=device&device=phone&make=acme&model=p1")).toEqual(["device_type=phone", "make=acme", "model=p1"]);
      expect(given("?model=p1&drilling=no&utm_source=x&device=phone&make=acme&path=device&kit=K")).toEqual(["device_type=phone", "make=acme", "model=p1", "drilling=no"]);
      expect(given("?where=boat&make=ford&year=2022&model=", "vehicle")).toEqual(["year=2022", "make=ford"]);
    });

    it("an answer to a question staff added stays after the one before it", () => {
      expect(given("?path=device&device=phone&make=acme&model=p1&q_attach=a_suck01&where=boat")).toEqual(["device_type=phone", "make=acme", "model=p1", "q_attach=a_suck01", "where=boat"]);
      expect(given("?device=phone&q_attach=a_suck01&q_second=a_rail01&drilling=no&where=boat")).toEqual(["device_type=phone", "q_attach=a_suck01", "q_second=a_rail01", "where=boat", "drilling=no"]);
      expect(given("?q_attach=&q_toolong1=a&Q_ATTACH=a&q=boat&device=phone")).toEqual(["device_type=phone"]);
      expect(given(`?device=phone&${Array.from({ length: 40 }, (_, i) => `q_abcd${10 + i}=a_suck01`).join("&")}`)).toHaveLength(11);
    });

    it("comes back the same from the address it writes, and a shared link has the answers and nothing else", () => {
      const page = on("?view=mount-builder&utm_source=mail&q_second=a_old001&spot=old&device=tablet");
      const answers = [{ question: "device_type", option: "phone" }, { question: "q_attach", option: "a_suck01" }, { question: "where", option: "boat" }];
      const url = page.addressFor("device", answers, "KIT 1");
      expect(url.search).toBe("?view=mount-builder&utm_source=mail&path=device&device=phone&q_attach=a_suck01&where=boat&kit=KIT+1");
      expect(given(url.search)).toEqual(["device_type=phone", "q_attach=a_suck01", "where=boat"]);
      expect(new URL(page.linkTo("device", answers, "KIT 1")).search).toBe("?view=mount-builder&path=device&device=phone&q_attach=a_suck01&where=boat&kit=KIT+1");
      expect(page.addressFor("device", null).search).toBe("?view=mount-builder&utm_source=mail");
    });
  });

  it("the homepage shortcuts: the Builder's own drawings, and Figma's first 8 devices", () => {
    const drawings: any = {};
    new Script(read("assets/ram-builder-pictures.js")).runInNewContext({ window: { gcrb: drawings } });
    const known = [...read("snippets/device-shortcut.liquid").matchAll(/when '([\w-]+)' -%}\s*{%- assign name = 'devices\.(\w+)' \| t -%}\s*{%- assign drawing = '([^']+)'/g)];
    expect(known.length).toBe(11);
    for (const [, device, word, drawing] of known) {
      expect(word).toBe(device.replaceAll("-", "_"));
      expect(drawing).toBe(drawings.pictures[device]);
    }
    const words = JSON.parse(read("locales/en.default.json")).devices;
    const buttons = schemaOf("blocks/builder-shortcuts.liquid").settings.filter((s: { type: string }) => s.type === "select");
    for (const { options } of buttons) {
      expect(options).toEqual([...known.map(([, value, word]) => ({ value, label: words[word] })), { value: "none", label: "No button" }]);
    }
    expect(buttons.map((s: { default: string }) => s.default)).toEqual(["phone", "tablet", "laptop", "camera", "gps", "fish-finder", "printer", "radio-handheld"]);
  });

  it("the homepage shortcuts: hides devices without kits, and changes nothing when the app is down", async () => {
    const run = async (reply: unknown, staff = false) => {
      const cards = ["phone", "tablet"].map((id) => {
        const title = { textContent: id };
        return { hidden: false, dataset: { gcrbDevice: id }, title, querySelector: () => title };
      });
      const note = staff ? { textContent: "", hidden: true, dataset: { textHidden: "Hidden: [names]", textFail: "No answer" } } : null;
      const block = { hidden: false, dataset: { proxyPath: "/apps/ram-builder", country: "CA" }, querySelector: () => note, querySelectorAll: () => cards };
      const sent: any[] = [];
      const fetch = async (url: string, init: { body: string }) => {
        sent.push([url, JSON.parse(init.body)]);
        if (!reply) throw new Error("down");
        return { ok: true, json: async () => reply };
      };
      class IntersectionObserver {
        constructor(private seen: (entries: unknown[]) => void) {}
        observe = (target: unknown) => this.seen([{ isIntersecting: true, target }]);
        unobserve() {}
      }
      const document = { readyState: "complete", addEventListener() {}, querySelectorAll: () => [block] };
      new Script(read("assets/ram-builder-shortcuts.js")).runInNewContext({ window: {}, document, fetch, IntersectionObserver, AbortSignal });
      await new Promise((done) => setTimeout(done, 5));
      expect(sent).toEqual([["/apps/ram-builder/v1/builder/step", { path: "device", market: "CA", chosen: [] }]]);
      return [cards.map((one) => (one.hidden ? null : one.title.textContent)), block.hidden, note && (note.hidden ? "" : note.textContent)];
    };
    const question = (...options: unknown[]) => ({ status: "question", question: { id: "device_type", options } });
    expect(await run(question({ id: "phone", label: "Cell phone" }, { id: "tablet", label: "Tablet", hasKits: false }))).toEqual([["Cell phone", null], false, null]);
    expect(await run(question({ id: "phone", label: "Phone" }), true)).toEqual([["Phone", null], false, "Hidden: tablet"]);
    expect(await run({ status: "error", code: "path_not_available" })).toEqual([[null, null], true, null]);
    expect(await run({ status: "error", code: "path_not_available" }, true)).toEqual([[null, null], false, "Hidden: phone, tablet"]);
    expect(await run(null)).toEqual([["phone", "tablet"], false, null]);
    expect(await run(null, true)).toEqual([["phone", "tablet"], false, "No answer"]);
    // The app doesn't ask for the device: only one has kits, or none can be chosen.
    const only = [{ question: "device_type", option: "phone", label: "Phone", automatic: true }];
    expect(await run({ status: "question", question: { id: "make", options: [] }, breadcrumb: only })).toEqual([["Phone", null], false, null]);
    expect(await run({ status: "results", kits: [], breadcrumb: [] })).toEqual([[null, null], true, null]);
    expect(await run({ error: "rate_limited" })).toEqual([["phone", "tablet"], false, null]);
  });

  it("the homepage shortcuts: staff's picture replaces the drawing only once it has loaded", async () => {
    const run = async (loads: boolean, image?: string, automatic = false) => {
      const title = { textContent: "Phone" };
      const card: any = { hidden: false, dataset: { gcrbDevice: "phone" }, shown: "drawing" };
      const drawing = { replaceWith: (one: { src: string }) => (card.shown = one.src) };
      card.querySelector = (what: string) => (what.includes("title") ? title : drawing);
      const block = { dataset: { proxyPath: "/apps/ram-builder", country: "US" }, querySelector: () => null, querySelectorAll: () => [card] };
      const options = [{ id: "phone", label: "Phone", image }];
      const asked = { status: "question", question: { id: "device_type", options } };
      const chosen = { status: "question", question: { id: "make", options: [] }, breadcrumb: [{ question: "device_type", option: "phone", label: "Phone", automatic: true, image }] };
      const fetch = async () => ({ ok: true, json: async () => (automatic ? chosen : asked) });
      class Image {
        private done?: () => void;
        addEventListener = (kind: string, act: () => void) => void (kind === "load" && (this.done = act));
        #src = "";
        get src() {
          return this.#src;
        }
        set src(value: string) {
          this.#src = value;
          if (loads) setTimeout(() => this.done?.(), 1);
        }
      }
      class IntersectionObserver {
        constructor(private seen: (entries: unknown[]) => void) {}
        observe = (target: unknown) => this.seen([{ isIntersecting: true, target }]);
        unobserve() {}
      }
      const document = { readyState: "complete", addEventListener() {}, querySelectorAll: () => [block] };
      new Script(read("assets/ram-builder-shortcuts.js")).runInNewContext({ window: {}, document, fetch, Image, IntersectionObserver, AbortSignal });
      await new Promise((done) => setTimeout(done, 20));
      return card.shown;
    };
    const address = "https://cdn.shopify.com/s/files/1/phone.png";
    expect(await run(true, `${address}?v=1`)).toBe(`${address}?v=1&width=400`);
    expect(await run(true, address)).toBe(`${address}?width=400`);
    expect(await run(true, address, true)).toBe(`${address}?width=400`); // The only device left.
    expect(await run(false, address)).toBe("drawing");
    expect(await run(true)).toBe("drawing");
  });

  it("the files fetched together can arrive in any order, and each one is fetched", () => {
    const fetched = [...read("blocks/mount-builder.liquid").match(/data-files="(.*?)"/)![1].matchAll(/'([\w-]+\.js)' \| asset_url/g)].map((m) => `assets/${m[1]}`);
    const own = ["assets/ram-builder.js", "assets/ram-builder-shortcuts.js"]; // Loaded by the blocks themselves.
    expect([...fetched, ...own].sort()).toEqual(files.filter((f) => f.endsWith(".js")).sort());
    // ram-builder.js is there first; of the others, no file may need another one while it loads.
    const main = read("assets/ram-builder.js").match(/window\.gcrb = \{(.*?)\};/)![1].split(",").map((one) => one.trim());
    const pieces = new Set(fetched.flatMap((f) => [...read(f).matchAll(/Object\.assign\(window\.gcrb, \{(.*?)\}\)|window\.gcrb\.(\w+) = /g)].flatMap((m) => (m[1] ? m[1].split(",").map((one) => one.trim()) : m[2]))));
    for (const f of fetched) {
      const atOnce = [...read(f).matchAll(/^ {2}const \{(.*?)\} = window\.gcrb;/gm)].flatMap((m) => m[1].split(",").map((one) => one.trim()));
      expect(atOnce.filter((one) => pieces.has(one) || !main.includes(one)), f).toEqual([]);
    }
  });

  it("asks every question of the default flow somewhere on its path", () => {
    const js = read("assets/ram-builder-path.js");
    for (const path of defaultFlow().paths.filter((one) => ["device", "vehicle"].includes(one.id))) {
      const steps = js.match(new RegExp(`\\n {4}${path.id}: \\[\\n([\\s\\S]*?)\\n {4}\\],`))![1];
      expect(path.questions.map((q) => q.id).filter((id) => !steps.includes(`"${id}"`))).toEqual([]);
    }
  });

  it("'Without case' that nobody was asked isn't shown as the shopper's choice", () => {
    const js = read("assets/ram-builder-path.js") + read("assets/ram-builder-steps.js");
    const shown = new Script(`${js.match(/const shown = .*;/)![0]} shown`).runInNewContext({}) as (crumbs: unknown[]) => unknown[];
    const crumb = (question: string, option: string, automatic: boolean) => ({ question, option, automatic });
    const asked = crumb("case", "without", false);
    const onlyWith = crumb("case", "with", true); // RAM lists it only with a case: shoppers must see that.
    const other = crumb("spot", "seat", true);
    expect([...shown([crumb("case", "without", true), asked, onlyWith, other])]).toEqual([asked, onlyWith, other]);
    // The progress bar and the parts list both go through it.
    expect(js.match(/\bstep\.breadcrumb\b/g)).toHaveLength(2);
    expect(js.match(/shown\(step\.breadcrumb\)/g)).toHaveLength(2);
  });

  it("never puts text on the page as HTML", () => {
    for (const f of files.filter((x) => x.endsWith(".js"))) {
      expect(read(f)).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/);
    }
  });

  it("hides what the script hides, even where our own styles set a display", () => {
    expect(read("assets/ram-builder.css")).toMatch(/\.gcrb\[hidden\],\s*\.gcrb \[hidden\] \{\s*display: none !important;/);
  });

  it("has a style for every class the scripts use, and no unused ones", () => {
    const css = new Set([...read("assets/ram-builder.css").matchAll(/\.(gcrb__[\w-]+)/g)].map((m) => m[1]));
    const code = files.filter((f) => /\.(js|liquid)$/.test(f)).map(read).join("\n");
    const used = new Set([...code.matchAll(/gcrb__[a-z]+(?:-[a-z]+)*(?:--[a-z]+)?/g)].map((m) => m[0]));
    const built = /^gcrb__(icon|button|step)--/; // Names put together in the script.
    expect([...used].filter((c) => !css.has(c) && !built.test(c) && !/--$/.test(c))).toEqual([]);
    expect([...css].filter((c) => !used.has(c) && !built.test(c))).toEqual([]);
  });

  it("a part's photo and name open its product page, but only when the store sells it", async () => {
    // Just enough of a page for the results screen to draw itself on.
    class Node {
      [key: string]: any;
      children: any[] = [];
      classList = { toggle() {} };
      isConnected = true;
      constructor(public tag: string, props: Record<string, unknown> = {}) {
        for (const [name, value] of Object.entries(props)) if (value !== undefined && value !== null && value !== false) this[name] = value;
      }
      get options() {
        return this.children;
      }
      get lastChild() {
        return this.children.at(-1);
      }
      append(...more: any[]) {
        this.children.push(...more);
      }
      replaceChildren(...more: any[]) {
        this.children = more;
      }
      setAttribute(name: string, value: string) {
        this[name] = value;
      }
      removeAttribute(name: string) {
        delete this[name];
      }
      addEventListener() {}
      querySelector() {
        return null;
      }
      closest() {
        return null;
      }
    }
    const el = (tag: string, props = {}, ...children: any[]) => {
      const node = new Node(tag, props);
      node.append(...children.filter((one) => one !== undefined && one !== null && one !== false));
      return node;
    };
    const all = (node: any): any[] => (node instanceof Node ? [node, ...node.children.flatMap(all)] : []);
    const asked: string[] = [];
    const store: Record<string, unknown> = {
      "arm-100%": { variants: [{ id: 11, price: 1000, available: true }, { id: 12, price: 1200, available: true }] },
      base: { variants: [{ id: 21, price: 900, available: false }] },
      kit: { variants: [{ id: 41, price: 1500, available: true }] },
    };
    const fetch = async (url: string) => {
      asked.push(url);
      const found = store[decodeURIComponent(url.replace(/^.*products\/|\.js$/g, ""))];
      return { status: found ? 200 : 404, ok: Boolean(found), json: async () => found };
    };
    const gcrb: any = {
      el,
      icon: () => el("svg"),
      newId: (name: string) => name,
      dataOf: () => ({}),
      wordsOf: () => (key: string) => key,
      button: ({ label }: { label: string }) => el("button", {}, label),
      photo: () => el("img"),
      cart: { busyWith: () => undefined },
      partsList: () => ({}),
    };
    const window = { gcrb, Shopify: { routes: { root: "/fr/" } } };
    for (const file of ["prices", "results"]) new Script(read(`assets/ram-builder-${file}.js`)).runInNewContext({ window, fetch, AbortSignal, Intl, encodeURIComponent, setTimeout, clearTimeout });
    const part = (sku: string, handle: string | null, id: number | null) => ({ sku, title: `Name of ${sku}`, section: "arm", handle, image: null, variantId: id && `gid://shopify/ProductVariant/${id}`, labels: [] });
    const parts = [part("ARM", "arm-100%", 12), part("BASE", "base", 21), part("GONE", "gone", 31), part("RAM-ONLY", null, null)];
    const draw = async (kit: object) => {
      const screen = gcrb.results({ block: { dataset: {} }, title: el("h1"), chosen: null, choices: "", linkTo: () => "", kits: [{ rank: 1, label: "Best Option", sku: "KIT", title: "Kit", image: null, labels: [], whyItFits: [], lines: [], ...kit }] });
      const links = () => all(screen).filter((one) => one.tag === "a").map((one) => one.href);
      const before = links();
      await new Promise((done) => setTimeout(done, 10));
      return { before, after: links(), nodes: all(screen).filter((one) => one.tag === "a") };
    };
    const arm = "/fr/products/arm-100%25?variant=12"; // The language the shopper is in, and this very variant.
    const base = "/fr/products/base?variant=21"; // Out of stock still has a page.
    const pages = [arm, arm, base, base, undefined, undefined, undefined, undefined];

    const sold = await draw({ soldAs: "parts", separate: true, handle: null, parts });
    expect(sold.before.every((href) => href === undefined)).toBe(true); // Never a link before the store has answered.
    expect(sold.after).toEqual(pages);
    const [photo, name] = sold.nodes;
    expect([photo.target, photo.rel, photo.tabIndex, photo["aria-hidden"]]).toEqual(["_blank", "noopener", -1, "true"]); // One stop for the keyboard and for screen readers: the name.
    expect([name.target, name.rel, name.children[0], name.children[1].hidden]).toEqual(["_blank", "noopener", "Name of ARM", false]);
    expect(sold.nodes[5].children[1].hidden).toBe(true); // No page: nothing about a new tab.

    // A kit that is only sold whole: its parts can still have a page.
    const whole = { soldAs: "kit", separate: false, handle: "kit", lines: [{ sku: "KIT", variantId: "gid://shopify/ProductVariant/41" }] };
    expect((await draw({ ...whole, parts })).after).toEqual(pages);
    // RAM lists no parts: the kit itself.
    expect((await draw({ ...whole, parts: [] })).after).toEqual(Array(2).fill("/fr/products/kit?variant=41"));
    expect(asked.every((url) => url.startsWith("/fr/products/"))).toBe(true);
  });

  it("emails a parts list that every email app can open", () => {
    const words = JSON.parse(read("locales/en.default.json").replace(/{{ (\w+) }}/g, "[$1]")).builder;
    const say = (key: string, values: Record<string, string> = {}) => words[key].replace(/\[(\w+)\]/g, (_: string, name: string) => values[name] ?? "");
    const gcrb: any = { dataOf: () => ({ shop: "Shop & Co", phone: "555" }), wordsOf: () => say };
    new Script(read("assets/ram-builder-share.js")).runInNewContext({ window: { gcrb }, Intl, encodeURIComponent });
    const paper = gcrb.partsList({ dataset: { language: "en" } });
    const list = (count: number) => ({
      sku: "KIT-1",
      notes: ["Special order"],
      choices: "Phone, Car & Truck",
      rows: Array.from({ length: count }, (_, i) => ({ sku: `PART-${i}`, name: "100% Ball + Socket #1?", section: "Other parts", price: "$1.00", notes: [] })),
      total: "$2.00 USD",
      count: `${count} parts`,
      left: ["PART-X"],
      problem: "",
      priced: new Date(2026, 0, 2),
      link: "/pages/build?device=phone&kit=KIT-1",
    });
    const bodyOf = (address: string) => {
      expect(address).toMatch(/^mailto:\?subject=[^&?#\s]+&body=[^&?#+\s]+$/); // Nothing breaks out of its place (RFC 6068).
      expect(address.length).toBeLessThanOrEqual(1900);
      return decodeURIComponent(address.split("&body=")[1]);
    };
    const whole = bodyOf(paper.emailAddress(list(2)));
    expect(whole).toBe(paper.asText(list(2)));
    expect(whole.replace(/\r\n/g, "")).not.toMatch(/[\r\n]|undefined|false|\[/);
    expect(whole).toContain("x1 PART-0 - 100% Ball + Socket #1? - $1.00\r\nx1 PART-1");
    expect(whole).toContain("Left out by you: PART-X");
    expect(whole).toContain("Subtotal: $2.00 USD (2 parts)");
    expect(whole).toContain("January 2, 2026"); // When the prices came, not when it is printed.
    const without = paper.asText({ ...list(2), total: "", problem: "No total", priced: null });
    expect(without).toContain("\r\n\r\nNo total\r\n");
    expect(without).not.toMatch(/Subtotal|They can change/);
    expect(paper.asText({ ...list(1), count: "" })).toContain("$2.00 USD\r\n"); // A kit without a parts list.
    // Long lists lose the names first, then the parts; the link to the kit always stays.
    expect(bodyOf(paper.emailAddress(list(25)))).toBe(paper.asText(list(25), true));
    expect(bodyOf(paper.emailAddress(list(200)))).toMatch(/KIT-1\r\n.*kit=KIT-1$/);
  });

  it("styles only our own block, never the theme", () => {
    for (const f of files.filter((x) => x.endsWith(".css"))) {
      expect(selectors(read(f)).filter((s) => !isOurs(s))).toEqual([]);
    }
    expect([".gcrb ~ *", ".gcrb + footer", ".gcrb-block ~ *", "h1", ".gcrbx a"].filter(isOurs)).toEqual([]);
    expect([".gcrb", ".gcrb .a + .b", ".gcrb :is(h1, h2)"].every(isOurs)).toBe(true);
  });

  it("stays inside Shopify's size limits", () => {
    const size = (ext: string, zip: boolean) =>
      files.filter((f) => f.endsWith(ext)).map((f) => (zip ? gzipSync(read(f)).length : Buffer.byteLength(read(f))));
    expect(blocks.length).toBeLessThanOrEqual(30);
    expect(size(".liquid", false).reduce((a, b) => a + b, 0)).toBeLessThan(100_000);
    for (const n of size(".css", true)) expect(n).toBeLessThan(100_000);
    for (const n of size(".js", true)) expect(n).toBeLessThan(10_000);
  });

  it.each(text)("%s: no secret, outside address or Figma sample data", (f) => {
    const body = read(f);
    expect(body).not.toMatch(/shp(ss|at|ca|pa|ua)_|api[_-]?(secret|key)|client[_-]?secret|access[_-]?token|\bbearer\s/i);
    // Links in the config file's own comments are fine: shoppers never load it.
    const loaded = f.endsWith(".toml") ? body.replace(/^\s*#.*$/gm, "") : body;
    expect(loaded).not.toMatch(/\b(https?|wss?):\/\/(?!www\.w3\.org\/)|["'(]\/\/[a-z0-9-]+\.[a-z]{2,}/i);
    expect(body).not.toMatch(/tactix|cerakote|1,?413\.44|1,?599\.99|64\.97|010-03406|\b12345\b/i);
  });
});
