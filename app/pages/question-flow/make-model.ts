// "When to ask" for make and model, and for the vehicle that laptops are asked for
// instead: plain functions, tested on their own. Both are settings of Device type.
import type { AdminAnswers } from "../../../engine/questions/answers";
import type { FlowPath, FlowQuestion, QuestionFlow } from "../../../engine/questions/flow";
import { vehicleInstead } from "../../../engine/questions/next-step";

export type MakeModelRow = NonNullable<AdminAnswers["makeModel"]>[number];
export type VehicleRow = NonNullable<AdminAnswers["vehicleInstead"]>[number];

/** model: asked only when it changes the kits. vehicle: not asked. */
export type Timing = "model" | "vehicle";
const SETTING = { model: "modelWhenNeeded", vehicle: "vehicleNotAsked" } as const;

const canon = (s: string) => s.trim().toLowerCase();

const typeOf = (path: FlowPath | undefined): FlowQuestion | undefined => path?.questions.find((q) => q.uses === "device.type");

/** Which pop-up a question's "When to ask" button opens: make and model on the Device path share one. Null: the ordinary one. */
export const timingOf = (path: FlowPath, q: FlowQuestion): Timing | null => ((q.uses === "device.make" || q.uses === "device.model") && typeOf(path) ? "model" : null);

/** The device types the setting is on for, as saved. */
export const timingChosen = (path: FlowPath | undefined, kind: Timing): string[] => typeOf(path)?.answers[SETTING[kind]] ?? [];

export const isOn = (chosen: string[], ramValue: string) => chosen.some((v) => canon(v) === canon(ramValue));

/** The setting with one device type switched on or off, A to Z: on and off again is no change. */
export function switched(chosen: string[], ramValue: string, on: boolean): string[] {
  const others = chosen.filter((v) => canon(v) !== canon(ramValue));
  return (on ? [...others, ramValue] : others).sort((a, b) => a.localeCompare(b, "en"));
}

/** The list with the pop-up's choice. None left takes the setting away. */
export function withTiming(flow: QuestionFlow, pathId: string, kind: Timing, chosen: string[]): QuestionFlow {
  const change = (q: FlowQuestion): FlowQuestion => (q.uses === "device.type" ? { ...q, answers: { ...q.answers, [SETTING[kind]]: chosen.length ? chosen : undefined } } : q);
  return { ...flow, paths: flow.paths.map((p) => (p.id === pathId ? { ...p, questions: p.questions.map(change) } : p)) };
}

/** What staff read for a device type: what the model changes right now, and so what shoppers get. */
export function makeModelNote(row: MakeModelRow, on: boolean): string {
  const count = `${row.models.toLocaleString("en-US")} model${row.models === 1 ? "" : "s"}`;
  if (row.changes === null) return `${count}, all with the same kits. ${on ? "Shoppers aren't asked." : "Shoppers are asked, but the answer changes nothing right now."}`;
  const why = {
    kits: "the kits depend on the model",
    pin: "a kit is pinned for one model",
    best_fit: "RAM marks a best fit for some models",
  }[row.changes];
  return `${count}: ${why}. Shoppers are asked${on ? " for now" : ""}.`;
}

/** What staff read under "Don't ask" for the vehicle. */
export function vehicleNote({ kits, free }: VehicleRow): string {
  const n = (x: number) => x.toLocaleString("en-US");
  if (!free) return `${kits === 1 ? "The only kit is" : `All ${n(kits)} kits are`} for certain vehicles now, so shoppers are asked all the same.`;
  if (free === kits) return kits === 1 ? "The only kit isn't for certain vehicles, so shoppers see it." : `None of the ${n(kits)} kits is for certain vehicles, so shoppers see them all.`;
  const gone = kits - free;
  return `Shoppers see only the ${n(free)} kit${free === 1 ? "" : "s"} that ${free === 1 ? "isn't" : "aren't"} for certain vehicles. The other ${n(gone)} ${gone === 1 ? "isn't" : "aren't"} shown to them.`;
}

/** The row for the vehicle questions the Device path borrows from the Vehicle path. Null when no device type gets them. */
export function vehicleRow(flow: QuestionFlow, path: FlowPath): { types: string[]; after: string; title: string; notAsked: string[] } | null {
  const types = vehicleInstead(flow, path);
  const title = flow.paths.flatMap((p) => p.questions).find((q) => q.uses === "vehicle.model")?.title.en;
  const after = path.questions.filter((q) => q.uses.startsWith("device.")).at(-1);
  if (!types.length || !title || !after) return null;
  const off = timingChosen(path, "vehicle");
  return { types, after: after.id, title, notAsked: types.filter((t) => isOn(off, t)) };
}

export const VEHICLE_NAME = "Vehicle year, make and model";
