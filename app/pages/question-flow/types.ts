// Shapes used by the Question flow screen (worker/routes/question-flow.ts).
import type { AdminAnswer, AdminAnswers } from "../../../engine/questions/answers";
import type { ComponentMap } from "../../../engine/questions/component-map";
import type { KitDetailLists } from "../../../engine/questions/kit-details";
import type { QuestionFlow } from "../../../engine/questions/flow";

export type { QuestionFlow };

export interface QuestionFlowResponse {
  live: { version: number; flow: QuestionFlow; publishedBy: string; publishedAt: number | null; source: "database" | "fallback" };
  draft: { flow: QuestionFlow; basedOnVersion: number; revision: number; updatedBy: string; updatedAt: number; restoredFrom: number | null } | null;
  draftProblems: string[];
  draftRevision: number;
  /** The signed-in staff member's Shopify user ID */
  you: string;
}

export interface AnswersResponse {
  from: "draft" | "live";
  market: "US" | "CA";
  question: AdminAnswers["question"];
  /** Kits (or parts) on this path */
  items: number;
  sameAs: Record<string, string>;
  makeModel?: AdminAnswers["makeModel"];
  vehicleInstead?: AdminAnswers["vehicleInstead"];
  answers: AdminAnswer[];
  /** Answers in the whole list (or matching the search) */
  total: number;
  offset: number;
  search: string;
}

/** What the answers of staff's own questions can go by */
export interface KitDetailsResponse {
  market: "US" | "CA";
  /** By path id: the kits shoppers can reach there */
  paths: Record<string, { items: number; details: KitDetailLists } | undefined>;
}

export type ComponentTypesResponse = ComponentMap & { from: "draft" | "live"; market: "US" | "CA" };
