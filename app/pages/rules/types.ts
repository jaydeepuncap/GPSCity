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

export interface PreviewResponse {
  single: { before: Array<{ label: string; sku: string; title: string }>; after: Array<{ label: string; sku: string; title: string }>; changed: boolean } | null;
  sample: { devicesChecked: number; changed: number; changes: Array<{ device: string; before: string[]; after: string[] }> };
}
