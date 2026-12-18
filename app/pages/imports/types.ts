// Shapes from /api/imports (worker/routes/imports.ts).

export interface ImportListItem {
  id: string;
  feedType: string;
  source: string;
  fileName: string | null;
  fileGeneratedAt: string | null;
  fileBytes: number | null;
  status: string;
  isLive: boolean;
  productsTotal: number | null;
  added: number | null;
  changed: number | null;
  removed: number | null;
  warningsCount: number;
  startedBy: string | null;
  startedAt: number;
  finishedAt: number | null;
}

export interface ImportDetail extends ImportListItem {
  counts: Record<string, number> | null;
  problems: string[];
  warnings: string[];
}

export interface ImportChanges {
  comparedWith: string | null;
  counts: { added: number; changed: number; removed: number };
  added: Array<{ sku: string; title: string }>;
  changed: Array<{ sku: string; title: string }>;
  removed: Array<{ sku: string; title: string }>;
  note: string | null;
}

/** Plain labels for the counts the importer records. */
export const COUNT_LABELS: Record<string, string> = {
  products: "Products",
  kits: "Complete kits",
  kitsWithParts: "Kits with parts listed",
  partReferences: "Kit part references",
  brokenPartReferences: "Kit parts missing from the file",
  devices: "Devices",
  vehicleProducts: "Products with vehicle fit",
  legacy: '"(Legacy)" products',
};
