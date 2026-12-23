/**
 * The operator's decision on the scope of the request, recorded beside it
 * (handlers/feasibility-gate.ts): the request is never replaced, so an
 * accepted intent stays the source of the run, and the restriction is an
 * operator source of every later draft, review and Plan.
 */
import { z } from "zod";

/** Optional field of PipelineStateSchema. Only a run whose operator answered the feasibility question has it. */
export const ScopeDecisionStateFields = {
  scope_decision: z.strictObject({
    /** The feasibility question as it was asked. */
    question: z.string(),
    /** The operator's words, whole. */
    answer: z.string().min(1),
  }).optional(),
};
