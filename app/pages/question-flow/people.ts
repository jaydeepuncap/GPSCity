import { who } from "../../lib/format";

/** Staff by ID only (decision Q5), with "You" for the viewer. */
export const person = (id: string, you: string) => (id === you ? "You" : id === "system" ? "The app (default steps)" : who(id));
