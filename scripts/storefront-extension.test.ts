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

  it("asks every question of the default flow somewhere on its path", () => {
    const js = read("assets/ram-builder-steps.js");
    for (const path of defaultFlow().paths.filter((one) => ["device", "vehicle"].includes(one.id))) {
      const steps = js.match(new RegExp(`\\n {4}${path.id}: \\[\\n([\\s\\S]*?)\\n {4}\\],`))![1];
      expect(path.questions.map((q) => q.id).filter((id) => !steps.includes(`"${id}"`))).toEqual([]);
    }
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
