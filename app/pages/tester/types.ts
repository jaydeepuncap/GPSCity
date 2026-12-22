// Shapes used by the Kit tester (worker/routes/tester.ts, engine/run.ts).

export interface Choices {
  liveImportId: string | null;
  devices: Array<{ make: string; model: string; types: string[]; products: number; kits: number }>;
  deviceTypes: Array<{ type: string; products: number; kits: number }>;
  vehicles: Array<{ make: string; model: string; yearFrom: number; yearTo: number; products: number }>;
  locations: Array<{ area: string; spot: string | null; products: number; kits: number }>;
}

export interface Answers {
  path: "device" | "vehicle";
  market: "US" | "CA";
  device?: { make: string; model: string };
  deviceType?: string;
  vehicle?: { year: number; make: string; model: string };
  location?: { area: string; spot: string | null };
  drillingOk?: boolean;
}

export interface Reason {
  rule: string;
  text: string;
}

export interface Candidate {
  sku: string;
  title: string;
  source: "sold_as_kit" | "sold_as_parts" | "assembled";
  parts: Array<{ sku: string; title: string | null; roles: string[] }>;
  lines: Array<{ sku: string; variantId: string }>;
  labels: string[];
  reasons: Reason[];
  facts: { inStock: boolean | null; ramBestFit: boolean; price: number | null; isPoleKit: boolean; armLength: string | null };
}

export interface RunResult {
  answers: Answers;
  options: Array<Candidate & { label: string; rank: number }>;
  ranked: Candidate[];
  duplicates: Array<{ sku: string; title: string; duplicateOf: string; why: string }>;
  rejected: Array<{ sku: string; title: string; source: Candidate["source"] | null; reasons: Reason[] }>;
  stages: { ramKits: number; fitting: number; fittingSoldAsKit: number; fittingSoldAsKitOrParts: number; eligible: number };
  notes: string[];
  noMatch: string | null;
  tookMs: number;
}

export const SOURCE_LABEL: Record<Candidate["source"], string> = {
  sold_as_kit: "Sold as one product",
  sold_as_parts: "Sold as separate parts",
  assembled: "Assembled by the Builder (tester only)",
};

const ROLE_LABEL: Record<string, string> = {
  holder: "Holder",
  case: "Case",
  plate: "Plate",
  arm: "Arm",
  base: "Base",
  lower_pole: "Lower pole",
  upper_pole: "Upper pole",
  pole: "Pole part",
};

/** Plain role names; in a pole kit the holder is the tray. */
export function roleText(roles: string[], poleKit: boolean): string {
  if (!roles.length) return "Part";
  return roles.map((r) => (poleKit && r === "holder" ? "Tray" : ROLE_LABEL[r] ?? r)).join(" / ");
}

// "Question by question" (POST /api/tester/step; engine/questions/next-step.ts).

export interface ChosenAnswer {
  question: string;
  option: string;
}

export interface StepOption {
  id: string;
  label: string;
  kits: number;
}

export interface Crumb {
  question: string;
  questionTitle: string;
  option: string;
  label: string;
  automatic: boolean;
}

export interface TrailStep {
  question: string;
  title: string;
  outcome: "asked" | "automatic" | "skipped" | "hidden" | "not_reached";
  reason?: string;
  options?: StepOption[];
  answer?: string;
  kitsBefore?: number;
}

interface StepBase {
  path: string;
  breadcrumb: Crumb[];
  trail: TrailStep[];
  kitsLeft: number;
  kitSkus: string[];
  back: ChosenAnswer[] | null;
}

export type Screen =
  | (StepBase & { status: "question"; question: { id: string; title: string; help: string | null; options: StepOption[] } })
  | (StepBase & { status: "results"; reason: string });

export type Step = Screen | { status: "error"; code: string; message: string; screen: Screen | null };

export interface StepResponse {
  request: { path: string; market: "US" | "CA"; chosen: ChosenAnswer[] };
  /** The published list (version), or the saved draft (version null) */
  flow: { version: number | null; source: "database" | "fallback" | "draft"; revision?: number; basedOnVersion?: number };
  /** The answers this list used (with byQuestion: in its own question order) */
  chosen?: ChosenAnswer[];
  /** With byQuestion: an answer this list doesn't offer where it asks that question */
  notOffered?: { question: string; title: string; option: string } | null;
  /** With byQuestion: questions answered elsewhere that this list didn't ask */
  unused?: string[];
  liveImportId: string | null;
  factsNotes: string[];
  step: Step;
  results: { ranked: Candidate[]; duplicates: Array<{ sku: string; title: string; duplicateOf: string; why: string }>; notes: string[] } | null;
  parts: Array<{ sku: string; title: string; labels: string[]; partTypes: string[]; ballSize: string | null; armLength: string | null }> | null;
  tookMs: number;
}

// "See other options" preview (POST /api/tester/options; engine/swap.ts, P9).

export type OptionsResponse =
  | { available: false; message: string }
  | {
      available: true;
      /** false while Settings → "See other options" is off for shoppers */
      shoppersSeeThem: boolean;
      kit: { sku: string; title: string };
      replaces: string;
      role: string | null;
      options: Array<{
        sku: string;
        title: string;
        roles: string[];
        lines: Array<{ sku: string; variantId: string }>;
        labels: string[];
        reasons: Reason[];
        facts: { inStock: boolean | null; armLength: string | null };
      }>;
      refused: { code: string; text: string } | null;
      found: number;
    };
