import { z } from "zod";
import { PolicyProofSchema } from "../../policy-skills.js";
import { DefineHandoffV1Schema, JiraResultSchema } from "@prd-gen/core";
import { AcceptedIntentV1Schema } from "../plan-review.js";
import { ERROR_MESSAGE_CHARS } from "./bounded-io.js";

/**
 * The checkpoint fields the architect-os handoff reads.
 * - jira_result: absent on checkpoints made by the Markdown-only ticket generator.
 * - passed_define: the Define projection that passed when the gate advanced
 *   (define-handoff.ts withPassedDefine).
 */
export const HandoffStateFields = {
  // The detail of a failure fits one error entry, however the checkpoint was written.
  jira_result: JiraResultSchema.refine(
    result => result.status !== "failed" || result.detail.length <= ERROR_MESSAGE_CHARS,
    { message: `jira_result.detail exceeds ${ERROR_MESSAGE_CHARS} chars`, path: ["detail"] },
  ).optional(),
  passed_define: z.strictObject({
    policy_skills: PolicyProofSchema.optional(),
    handoff: DefineHandoffV1Schema, intent: z.string(), accepted_intent_v1: AcceptedIntentV1Schema.optional(),
  }).optional(),
};

/** A kept Define belongs to the run that keeps it. */
export function passedDefineInRun(s: { run_id: string; passed_define?: { handoff: { run_id: string } } }): boolean {
  return !s.passed_define || s.passed_define.handoff.run_id === s.run_id;
}
export const PASSED_DEFINE_FOREIGN = "PipelineState: passed_define belongs to another run.";
