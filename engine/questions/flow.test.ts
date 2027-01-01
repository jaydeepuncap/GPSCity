import { describe, expect, it } from "vitest";
import { checkFlow, defaultFlow, lockedQuestions, type QuestionFlow } from "./flow";
import { DEFAULT_SETTINGS } from "../types";

/** A fresh copy of the default list to change in a test. */
const flow = (): QuestionFlow => defaultFlow();
const path = (f: QuestionFlow, id: string) => f.paths.find((p) => p.id === id)!;
const move = (f: QuestionFlow, pathId: string, qid: string, to: number) => {
  const qs = path(f, pathId).questions;
  const [q] = qs.splice(qs.findIndex((x) => x.id === qid), 1);
  qs.splice(to, 0, q);
};
const problems = (input: unknown) => {
  const r = checkFlow(input);
  return r.ok ? [] : r.problems;
};

describe("the default question list (approved 21 Dec 2026)", () => {
  it("passes the checker", () => {
    expect(checkFlow(flow()).ok).toBe(true);
  });

  it("asks the approved steps, in order", () => {
    const steps = (id: string) => path(flow(), id).questions.map((q) => q.uses);
    expect(steps("device")).toEqual(["device.type", "device.make", "device.model", "device.withCase", "location.area", "location.spot", "drilling"]);
    expect(steps("vehicle")).toEqual(["vehicle.year", "vehicle.make", "vehicle.model", "device.type", "location.spot", "drilling"]);
    expect(steps("component")).toEqual(["component.group", "component.size", "component.length"]);
  });

  it("offers Not sure / show all on the location questions and on Component size and length (D11, 22 Dec 2026), stops at 3 kits and hides kit counts", () => {
    const f = flow();
    const notSure = f.paths.flatMap((p) => p.questions.filter((q) => q.notSure).map((q) => `${p.id}.${q.uses}`));
    expect(notSure).toEqual(["device.location.area", "device.location.spot", "vehicle.location.spot", "component.component.size", "component.component.length"]);
    expect(f.settings).toEqual({ stopAtKits: 3, showCounts: false });
  });

  it("keeps the Component path off (paths are switched on in Settings, not here)", () => {
    expect(DEFAULT_SETTINGS.enabledPaths).not.toContain("component");
  });

  it("gives a fresh copy each time, so changing one never changes the default", () => {
    const a = flow();
    path(a, "device").questions[0].title.en = "Changed";
    expect(path(flow(), "device").questions[0].title.en).toBe("Select Device Type");
  });

  it("locks Device type, Make and Model (Device) and Year, Make and Model (Vehicle), with a reason", () => {
    const f = flow();
    expect([...lockedQuestions(path(f, "device")).keys()]).toEqual(["device_type", "make", "model"]);
    expect([...lockedQuestions(path(f, "vehicle")).keys()]).toEqual(["year", "make", "model"]);
    expect(lockedQuestions(path(f, "component")).size).toBe(0);
    expect(lockedQuestions(path(f, "device")).get("model")).toMatch(/after Make/);
  });
});

describe("changes staff are allowed to make", () => {
  it("moving Drilling OK? before Where", () => {
    const f = flow();
    move(f, "device", "drilling", 4);
    expect(problems(f)).toEqual([]);
  });

  it("hiding Exact spot, or Where (Exact spot then stands alone)", () => {
    const f = flow();
    path(f, "device").questions.find((q) => q.id === "spot")!.shown = false;
    expect(problems(f)).toEqual([]);
    const g = flow();
    path(g, "device").questions.find((q) => q.id === "where")!.shown = false;
    expect(problems(g)).toEqual([]);
  });

  it("renaming, pinning and hiding answers on a short list, and French wording next to English", () => {
    const f = flow();
    const where = path(f, "device").questions.find((q) => q.id === "where")!;
    where.answers.labels["Car & Truck"] = { en: "Car, Truck or Van", fr: "Auto, camion ou fourgonnette" };
    where.answers.pinned = ["Car & Truck"];
    where.answers.hidden = ["Wheelchair"];
    expect(problems(f)).toEqual([]);
  });

  it("hiding single makes or years, and sorting years newest first", () => {
    const f = flow();
    path(f, "device").questions.find((q) => q.id === "make")!.answers.hidden = ["Getac"];
    path(f, "vehicle").questions.find((q) => q.id === "year")!.answers.sort = "newest_year";
    expect(problems(f)).toEqual([]);
  });
});

describe("changes that are refused, with a plain reason", () => {
  it("Model before Make", () => {
    const f = flow();
    move(f, "device", "model", 1);
    expect(problems(f)).toEqual([
      'Device path: "Make" must be question 2. Model depends on it: the model list depends on the make.',
      'Device path: "Model" must be question 3. It must come after Make: the model list depends on the make.',
    ]);
  });

  it("hiding a locked question", () => {
    const f = flow();
    path(f, "vehicle").questions.find((q) => q.id === "year")!.shown = false;
    expect(problems(f)).toEqual(['Vehicle path: "Year" can\'t be hidden. Make depends on it: the make list depends on the year.']);
  });

  it("moving a question above the locked ones", () => {
    const f = flow();
    move(f, "device", "drilling", 0);
    expect(problems(f).join(" ")).toMatch(/"Device type" must be question 1/);
  });

  it("Exact spot before Where (when Where is shown)", () => {
    const f = flow();
    move(f, "device", "spot", 4);
    expect(problems(f)).toEqual(['Device path: "Exact spot" must come after "Where".']);
  });

  it("With case without Model", () => {
    const f = flow();
    const v = path(f, "vehicle");
    v.questions.push({ ...path(f, "device").questions.find((q) => q.id === "case")! });
    expect(problems(f)).toContain('Vehicle path: "With case or without" can\'t be asked without "Model".');
  });

  it("a path with no questions, or with every question hidden", () => {
    const f = flow();
    path(f, "component").questions = [];
    expect(problems(f)).toEqual(["Component path: it has no questions."]);
    const g = flow();
    for (const q of path(g, "component").questions) q.shown = false;
    expect(problems(g)).toEqual(["Component path: every question is hidden, so shoppers would get no questions."]);
  });

  it("a question the Builder doesn't know, or two questions asking the same thing", () => {
    const f = flow();
    (path(f, "component").questions[0] as { uses: string }).uses = "push_to_talk.radio";
    expect(problems(f)[0]).toMatch(/doesn't know\. Adding a new kind of question is a developer job/);
    const g = flow();
    const qs = path(g, "component").questions;
    qs.push({ ...qs[1], id: "size_again" });
    expect(problems(g)).toContain('Component path, question "Select Size": two questions ask about Size.');
  });

  it("two questions with the same id", () => {
    const f = flow();
    path(f, "device").questions[6].id = "where";
    expect(problems(f)).toContain('Device path, question "Is drilling OK?": two questions use the id "where".');
  });

  it("renaming or pinning entries of a long list", () => {
    const f = flow();
    const make = path(f, "device").questions.find((q) => q.id === "make")!;
    make.answers.labels.Apple = { en: "Apple Inc." };
    make.answers.pinned = ["Apple"];
    expect(problems(f)).toEqual([
      'Device path, question "Select Make": Make is a long list that changes with every import: it can be sorted, but answers can\'t be pinned.',
      'Device path, question "Select Make": Make is a long list that changes with every import: answers can\'t be renamed.',
    ]);
  });

  it("an answer that is both pinned and hidden", () => {
    const f = flow();
    const where = path(f, "device").questions.find((q) => q.id === "where")!;
    where.answers.pinned = ["Boat"];
    where.answers.hidden = ["Boat"];
    expect(problems(f)).toEqual(['Device path, question "Where will you mount it?": "Boat" is both pinned and hidden.']);
  });

  it("a Drilling answer that doesn't exist, or newest-year order on a short list", () => {
    const f = flow();
    const drilling = path(f, "device").questions.find((q) => q.id === "drilling")!;
    drilling.answers.hidden = ["maybe"];
    drilling.answers.sort = "newest_year";
    expect(problems(f)).toEqual([
      'Device path, question "Is drilling OK?": the answer order can\'t be "newest_year" here.',
      'Device path, question "Is drilling OK?": "maybe" isn\'t one of its answers (ok, no).',
    ]);
  });

  it("a 'same as' spelling that points to another 'same as'", () => {
    const f = flow();
    path(f, "device").questions[0].answers.sameAs = { Fishfinder: "Fish Finder", "Fish Finder": "Fish-finder" };
    expect(problems(f).join(" ")).toMatch(/itself counts as something else/);
  });

  it("missing English wording, or wording that's too long", () => {
    const f = flow();
    const where = path(f, "device").questions.find((q) => q.id === "where")!;
    where.title = { en: " " } as never;
    where.answers.labels.Boat = { en: "x".repeat(81) };
    expect(problems(f)).toEqual([
      'Device path, question "Where": The question title needs English wording.',
      'Device path, question "Where": The wording for "Boat" (en) is longer than 80 characters.',
    ]);
  });

  it("a component label in two groups, or an empty group", () => {
    const f = flow();
    f.componentGroups[1].ramLabels.push("Socket Arm");
    f.componentGroups[2].ramLabels = [];
    expect(problems(f)).toEqual([
      'Component type "Base": RAM\'s label "Socket Arm" is also in "Socket Arm". A label can be in one group only.',
      'Component type "Ball": it has no RAM labels in it, so shoppers would find nothing under it.',
    ]);
  });

  it("a misspelt setting", () => {
    const f = flow() as unknown as { paths: Array<{ questions: Array<Record<string, unknown>> }> };
    f.paths[0].questions[4].shwon = true;
    expect(problems(f)).toEqual(['Device path, question "Where will you mount it?": "shwon" isn\'t a setting the Builder knows (a typo?).']);
  });

  it("bad flow settings", () => {
    const f = flow();
    f.settings.stopAtKits = -1;
    expect(problems(f)).toEqual(['Flow settings: "Stop early" must be a whole number from 0 to 50.']);
  });

  it("anything that isn't a question list at all, without crashing", () => {
    for (const bad of [null, undefined, 42, "text", [], { formatVersion: 2 }]) {
      expect(problems(bad).length).toBeGreaterThan(0);
    }
    expect(problems(null)).toEqual(["The question list is missing or isn't in the right format."]);
  });

  describe("answer pictures", () => {
    const pic = { id: "gid://shopify/MediaImage/123", url: "https://cdn.shopify.com/s/files/1/0001/files/boat_card.png?v=17" };
    const set = (id: string, change: (a: QuestionFlow["paths"][number]["questions"][number]["answers"]) => void) => {
      const f = flow();
      change(path(f, "device").questions.find((q) => q.id === id)!.answers);
      return f;
    };
    it("a picture from Shopify's Files is accepted, for an answer and for devices with no type", () => {
      expect(problems(set("where", (a) => (a.pictures = { Boat: pic })))).toEqual([]);
      const f = flow();
      const first = path(f, "device").questions[0].answers;
      first.noValueOption = { en: "Other" };
      first.noValuePicture = pic;
      expect(problems(f)).toEqual([]);
    });
    it("a picture from anywhere else is refused", () => {
      const bad = [
        "http://cdn.shopify.com/s/files/1/a.png",
        "https://example.com/s/files/1/a.png",
        "https://cdn.shopify.com.example.com/s/files/1/a.png",
        "https://cdn.shopify.com@example.com/s/files/1/a.png",
        "javascript:alert(1)",
        'https://cdn.shopify.com/s/files/1/a.png" onerror="x',
        "",
      ];
      for (const url of bad) {
        expect(problems(set("where", (a) => (a.pictures = { Boat: { ...pic, url } })))).toEqual([
          'Device path, question "Where will you mount it?": The picture for "Boat" must be a picture from Shopify\'s Files. Choose it again.',
        ]);
      }
      expect(problems(set("where", (a) => (a.pictures = { Boat: { ...pic, id: "gid://shopify/GenericFile/1" } })))).toHaveLength(1);
      expect(problems(set("where", (a) => (a.pictures = { Boat: null as never })))).toHaveLength(1);
    });
    it("not on long lists, unknown fixed answers, or a missing no-type answer", () => {
      expect(problems(set("make", (a) => (a.pictures = { Acme: pic }))).join()).toMatch(/answers can't have pictures/);
      expect(problems(set("drilling", (a) => (a.pictures = { maybe: pic }))).join()).toMatch(/isn't one of its answers/);
      expect(problems(set("where", (a) => (a.noValuePicture = pic))).join()).toMatch(/no answer for them/);
    });
  });
});

describe("make and model only when needed", () => {
  it("is a list of device types, on Device type only", () => {
    const f = flow();
    path(f, "device").questions[0].answers.modelWhenNeeded = ["Radio (Handheld)"];
    expect(problems(f)).toEqual([]);
    path(f, "device").questions[0].answers.modelWhenNeeded = ["Phone", "Phone"];
    expect(problems(f).join()).toContain('lists "Phone" twice');
    const g = flow();
    path(g, "device").questions.find((x) => x.id === "where")!.answers.modelWhenNeeded = ["Boat"];
    const v = defaultFlow();
    path(v, "device").questions[0].answers.vehicleNotAsked = ["Laptop"];
    expect(checkFlow(v).ok).toBe(true);
    path(v, "device").questions[0].answers.vehicleNotAsked = ["Phone"];
    expect(checkFlow(v)).toMatchObject({ ok: false, problems: [expect.stringContaining("Phone\" can't skip the vehicle")] });
    expect(problems(g).join()).toContain('Only "Device type" can say when make and model are asked.');
  });
});
