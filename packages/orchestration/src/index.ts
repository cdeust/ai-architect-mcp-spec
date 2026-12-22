// Re-export core domain types consumed by the benchmark layer.
// The benchmark must depend on orchestration, not directly on core (§2.2).
// source: B3 layer-compliance fix — Wave C integration.
export { type SectionType, SectionTypeSchema } from "@prd-gen/core";

// Types
export {
  PipelineStepSchema,
  SectionStatusSchema,
  ClarificationTurnSchema,
  PipelineStateSchema,
  newPipelineState,
  touch,
  appendError,
  MAX_CLARIFICATION_TURNS,
  MAX_PIPELINE_ERRORS,
  MAX_RESPONSE_CHARS,
  ACTION_PAGE_CHARS,
  largestActionChars,
  MODEL_ACTION_MAX_CHARS,
  MODEL_REPLY_MAX_CHARS,
  SemanticReviewReplySchema,
  PostSpecsStateSchema,
  ImpactQueryResultSchema,
  initialPostSpecs,
  type PipelineStep,
  type SectionStatus,
  type ClarificationTurn,
  type PipelineState,
  type PostSpecsState,
  type ImpactQueryResult,
} from "./types/state.js";

export {
  AskUserActionSchema,
  CallPipelineToolActionSchema,
  CallCortexToolActionSchema,
  SpawnSubagentsActionSchema,
  WriteFileActionSchema,
  EmitMessageActionSchema,
  DoneActionSchema,
  DoneOutcomeSchema,
  FailedActionSchema,
  NextActionSchema,
  UserAnswerSchema,
  ToolResultSchema,
  SubagentBatchResultSchema,
  FileWrittenSchema,
  ActionResultSchema,
  type AskUserAction,
  type CallPipelineToolAction,
  type CallCortexToolAction,
  type SpawnSubagentsAction,
  type WriteFileAction,
  type EmitMessageAction,
  type DoneAction,
  type DoneOutcome,
  type FailedAction,
  type NextAction,
  type UserAnswer,
  type ToolResult,
  type SubagentBatchResult,
  type FileWritten,
  type ActionResult,
} from "./types/actions.js";

// Section plan
export {
  SECTIONS_BY_CONTEXT,
  plannedSections,
  plansArchitectureClaims,
  runRequestSize,
  SECTION_RECALL_TEMPLATES,
} from "./section-plan.js";

// Runner
export { step, type StepInput, type StepOutput, type StepHandler } from "./runner.js";
export { contentSha256, judgeFileWritten, recordFileWritten, withContentDigest, type FileWrittenVerdict, type WriteRefusal } from "./write-integrity.js";
export {
  ARCHITECT_OS_BOUNDARY,
  isLegacyExecutionCheckpoint,
  isRetiredImplementationAnswer,
  recordLegacyDefineRefusal,
} from "./architect-os-boundary.js";
export { refreshImplementationGateQuestion } from "./handlers/implementation-gate.js";
export { QUESTION_ID_CONTINUE as CLARIFICATION_CONTINUE_QUESTION_ID } from "./handlers/protocol-ids.js";

// Run store (bounded-I/O Phase 3: TTL + max-runs eviction of terminal runs)
export {
  InMemoryRunStore,
  type RunStore,
  type RunStoreOptions,
  type Clock,
  RUN_STORE_RESIDENT_CHAR_CEILING,
  RUN_STORE_TTL_MS,
  RUN_STORE_MAX_RUNS,
  isTerminalRun,
} from "./run-store.js";

// Section-generation constants (exported for benchmark layer — benchmark → orchestration direction per §2.2)
export { MAX_ATTEMPTS } from "./handlers/section-generation.js";

// Canned dispatcher (test/benchmark utility — not for production host wiring)
export {
  makeCannedDispatcher,
  type CannedDispatcher,
  type CannedDispatcherOptions,
} from "./canned-dispatcher.js";
export { defaultFakeSectionDraft } from "./canned-responses.js";
// A host that answers a judge batch (one prompt per judge, issue #119) reads
// the claim_ids it must answer for from the prompt with this helper.
export { claimIdsInJudgePrompt } from "@prd-gen/verification";

// Wave F2 — production-mode dispatcher (real subagents via AgentInvoker).
// Companion to makeCannedDispatcher; consumed by
// @prd-gen/benchmark calibrate-gates-production.ts.
export {
  makeProductionDispatcher,
  makeStubAgentInvoker,
  type AgentInvoker,
  type AgentInvocationRequest,
  type AgentInvocationResponse,
  type CortexRecallRequest,
  type CortexRecallResponse,
  type CortexRecallHit,
  type ProductionDispatcher,
  type ProductionDispatcherOptions,
  type StubAgentInvokerOptions,
} from "./production-dispatcher.js";
export { readReviewedDefine } from "./reviewed-define.js";
export { ReviewedDefineFilesSchema } from "./types/plan-review.js";
export { defineEnvelopeText, readDefineHandoff, readHostedDefineReview, readPlanReviewRecord } from "./define-handoff.js";
export {
  ACCEPT_DEFINE, awaitsDefineAcceptance, DEFINE_ACCEPTANCE_QUESTION, DEFINE_ACCEPTANCE_QUESTION_ID, DEFINE_ACCEPTANCE_UNREAD,
  DEFINE_CHANGED, DEFINE_DECLINED, DEFINE_NOT_ACCEPTED, defineSha256, STOP_DEFINE,
} from "./define-acceptance.js";
export { renderIntentArtifact, type IntentArtifact } from "./intent-artifact.js";
export { renderedSectionBody } from "./handlers/file-export.js";
export { DefineGroundingSchema, groundingProof, ImpactEvidenceInputSchema, projectImpact } from "./impact-evidence.js";
export { PolicySkillsSchema, policyFits, policyProof } from "./policy-skills.js";
export { buildVerifiedPlan } from "./verified-plan.js";
export {
  acceptPlanClarification,
  readReviewedPlan,
  readReviewedPlanReply,
  type ReviewedPlanProjection,
  type ReviewedPlanReply,
} from "./reviewed-plan.js";
export {
  PLAN_ACTION_TOO_LARGE,
  PLAN_DRAFT_REFUSED,
  PLAN_RECORD_UNBOUND,
  PLAN_REVIEW_REFUSED,
  PLAN_REVIEW_REQUIRED,
  PLAN_REVIEW_STALE,
  PlanModelSchema,
  PlanRevisionSchema,
  PlanStepNameSchema,
  AcceptedIntentV1Schema,
  PlanningRequestSchema,
  type PlanModel,
  type PlanningRequest,
  type PlanRevision,
} from "./types/plan-review.js";
export {
  projectAcceptanceVerdicts,
  readReviewAuthority,
  reviewDigest,
  ReviewIdSchema,
  type AcceptanceReviewStatus,
  type StepReviewRecord,
  type VerifiedPlan,
} from "./implementation-review.js";

export { DEFINE_FINDING_PREFIX, REPAIR_FROM_REVIEW } from "./handlers/define-findings.js";
