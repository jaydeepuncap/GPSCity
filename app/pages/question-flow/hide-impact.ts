// The warning shown before an answer is hidden on the Question flow screen
// (admin plan, test 6). Plain text, so it can be tested on its own.
import type { AdminAnswer } from "../../../engine/questions/answers";
import { FACTS, type FlowQuestion } from "../../../engine/questions/flow";

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

/** What hiding an answer does, before it's hidden (admin plan, test 6). */
export function hideImpact(q: FlowQuestion, a: AdminAnswer): string {
  const name = `"${a.label}"`;
  const lost: Partial<Record<FlowQuestion["uses"], string>> = {
    "device.make": "shoppers with a device from this make would no longer find it",
    "device.model": "shoppers with this device would no longer find it",
    "vehicle.make": "shoppers with a vehicle from this make would no longer find it",
    "vehicle.model": "shoppers with this vehicle would no longer find it",
    "vehicle.year": "shoppers with a vehicle from this year would no longer find it",
  };
  // Make, Model, Year: hiding one means shoppers with that device or vehicle can't find it, whatever happens to the kits.
  const lostText = lost[q.uses];
  if (lostText) {
    const kits = a.onlyHere
      ? `${plural(a.onlyHere, "kit is", "kits are")} listed only under it.`
      : `Its ${plural(a.kits, "kit")} ${a.kits === 1 ? "is" : "are"} also listed under other ${FACTS[q.uses].name.toLowerCase()}s, so ${a.kits === 1 ? "it stays" : "they stay"} available there.`;
    return `Hiding ${name}: ${lostText}. ${kits}`;
  }
  if (!a.onlyHere) return `Hiding ${name}: every kit under it is also listed under another answer, so shoppers can still reach all ${plural(a.kits, "kit")}.`;
  const them = a.onlyHere === 1 ? "it" : "them";
  const after = q.notSure
    ? `Shoppers could still reach ${them} through "${q.notSureLabel?.en?.trim() || "Not sure / show all"}".`
    : `Shoppers would not reach ${them} at all.`;
  return `Hiding ${name}: ${plural(a.onlyHere, "kit is", "kits are")} listed only under ${a.label}. ${after}`;
}
