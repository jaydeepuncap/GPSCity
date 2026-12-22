// Shapes used by the Question flow screen (worker/routes/question-flow.ts).
import type { QuestionFlow } from "../../../engine/questions/flow";

export type { QuestionFlow };

export interface QuestionFlowResponse {
  live: { version: number; flow: QuestionFlow; publishedBy: string; publishedAt: number | null; source: "database" | "fallback" };
  draft: { flow: QuestionFlow; basedOnVersion: number; revision: number; updatedBy: string; updatedAt: number } | null;
  draftProblems: string[];
  draftRevision: number;
  /** The signed-in staff member's Shopify user ID */
  you: string;
}
