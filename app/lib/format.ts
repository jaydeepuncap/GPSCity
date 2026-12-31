// Plain-English formatting for the admin screens (no field names, no codes).

export const num = (n: number | null | undefined) => (n === null || n === undefined ? "—" : n.toLocaleString("en-US"));

export function when(v: number | string | null | undefined): string {
  if (v === null || v === undefined || v === "") return "—";
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return String(v);
  return d.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });
}

export function ago(v: number | string | null | undefined, now = Date.now()): string {
  if (v === null || v === undefined) return "";
  const ms = now - new Date(v).getTime();
  if (!Number.isFinite(ms)) return "";
  const min = Math.round(ms / 60000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
}

/** Who started something, in plain words. Staff are shown by Shopify user ID until names are available. */
export function who(startedBy: string | null | undefined): string {
  if (!startedBy) return "Unknown";
  if (startedBy === "schedule") return "Nightly schedule";
  if (startedBy === "system") return "The app";
  if (startedBy === "webhook") return "A Shopify update";
  if (startedBy.startsWith("cli")) return "Developer (command line)";
  if (startedBy === "test") return "Automated test";
  if (startedBy === "staff") return "Staff member";
  if (startedBy === "other-store") return "Staff of another store";
  if (/^\d+$/.test(startedBy)) return `Staff member #${startedBy}`;
  return startedBy;
}

export const bytes = (n: number | null | undefined) => (n === null || n === undefined ? "—" : n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);

export const IMPORT_STATUS: Record<string, { label: string; tone: "success" | "critical" | "warning" | "info" | "neutral" }> = {
  live: { label: "Live", tone: "success" },
  rejected: { label: "Rejected", tone: "critical" },
  failed: { label: "Failed", tone: "critical" },
  running: { label: "Running", tone: "info" },
  validating: { label: "Checking", tone: "info" },
  archived: { label: "Earlier", tone: "neutral" },
  rolled_back: { label: "Rolled back", tone: "warning" },
};
