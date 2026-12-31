// Shapes returned by GET /api/overview (worker/routes/overview.ts).

export interface ImportInfo {
  id: string;
  feedType: string;
  source: string;
  fileName: string | null;
  fileGeneratedAt: string | null;
  status: string;
  productsTotal: number | null;
  added: number | null;
  changed: number | null;
  removed: number | null;
  counts: Record<string, number> | null;
  problems: string[];
  warningsCount: number;
  startedBy: string | null;
  startedAt: number;
  finishedAt: number | null;
}

export interface MatchingInfo {
  gpsRamProducts: number;
  matched: number;
  unmatched: number;
  ramSkusCarried: number;
  ramSkusLinkedTwice: number;
  computedAt: number;
}

export interface ProductReadInfo {
  id: string;
  status: string;
  variantsSaved: number | null;
  note: string | null;
  startedBy: string | null;
  startedAt: number;
  finishedAt: number | null;
}

export interface AttentionItem {
  level: "critical" | "warning" | "info";
  text: string;
  screen: "imports" | "matching" | "settings" | "question-flow" | null;
}

export interface OverviewData {
  liveImport: ImportInfo | null;
  lastImport: ImportInfo | null;
  matching: MatchingInfo | null;
  lastProductRead: ProductReadInfo | null;
  /** For the "Set up this store" card; null once the store is set up and no longer new. */
  setup: SetupInfo | null;
  attention: AttentionItem[];
}

export interface SetupInfo {
  /** The vendor names whose products are matched to RAM */
  vendors: string[];
  /** Whether all its products were ever read (a read that found some) */
  read: boolean;
  /** RAM products found in the store, and how many are matched to RAM */
  products: number;
  matched: number;
}
