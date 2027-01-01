import type { AdminAnswers } from "../../../engine/questions/answers";

export type MakeModelRow = NonNullable<AdminAnswers["makeModel"]>[number];

const canon = (s: string) => s.trim().toLowerCase();

export const isWhenNeeded = (chosen: string[], ramValue: string) => chosen.some((v) => canon(v) === canon(ramValue));

/** The setting with one device type switched on or off, A to Z: on and off again is no change. */
export function switched(chosen: string[], ramValue: string, on: boolean): string[] {
  const others = chosen.filter((v) => canon(v) !== canon(ramValue));
  return (on ? [...others, ramValue] : others).sort((a, b) => a.localeCompare(b, "en"));
}

/** What staff read under a device type's switch: what the model changes right now, and so what shoppers get. */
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
