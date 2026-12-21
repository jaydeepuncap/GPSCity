// Shapes from /api/rules (worker/routes/rules.ts).

export interface RulesResponse {
  rules: Array<{ id: "ball_size" | "hole_pattern" | "holder_parts"; label: string; description: string; on: boolean }>;
  ranking: Array<{ id: string; label: string }>;
  rankingSteps: Array<{ id: string; label: string }>;
  rankingIsDefault: boolean;
  rankingNote: string;
  pins: Array<{
    id: string;
    kitSku: string;
    kitTitle: string | null;
    inRamData: boolean;
    isPart: boolean;
    action: "pin" | "hide";
    device: { make: string; model: string } | null;
    position: number | null;
    reason: string | null;
    by: string;
    at: number;
  }>;
}

export interface TopOption {
  label: string;
  sku: string;
  title: string;
}

export interface PreviewResponse {
  single: { before: TopOption[]; after: TopOption[]; changed: boolean } | null;
  /** null when the request asked for { sample: false } */
  sample: {
    devicesChecked: number;
    changed: number;
    changes: Array<{ device: string; before: string[]; after: string[]; beforeTop: TopOption[]; afterTop: TopOption[] }>;
  } | null;
}
