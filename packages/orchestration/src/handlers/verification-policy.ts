/**
 * Verification-policy evaluation — turns `pending_completion.verification`
 * (VerificationSummarySchema) plus a `VerificationPolicyConfig` into a
 * single `PolicyVerdict`. `implementation-gate.ts` (gate question shape) and
 * `verification-report.ts` (report rendering) both call `evaluateRunPolicy`
 * independently rather than threading a shared value between them — it is a
 * pure function of state already available to both, so the two consumers
 * can never disagree about what the policy concluded (Move 5: evaluation is
 * a distinct concern from EITHER consumer's rendering).
 *
 * source: design-phases-3-5.md §7; e2e run run_mrlqa0aj_u2rh15 (2026-07-15).
 */

import { jiraTicketsRefusal } from "../jira-refusal.js";
import { validateDefineReadiness } from "@prd-gen/validation";
import { runDocumentReport } from "../document-rules.js";
import { findDefineDecisionConflicts } from "../define-decisions.js";
import { documentSections } from "../section-plan.js";
import { semanticReviewFindings } from "../semantic-review.js";
import { DETERMINISTIC_VIOLATIONS_PREFIX, deterministicViolationsLine } from "./deterministic-violations.js";
import type { VerificationSummary } from "../types/actions.js";
import type { PipelineState } from "../types/state.js";
import {
  blocksOn, hearJudges, policyStatus, select, type PolicyCheck, type PolicyStatus,
} from "../decisions/verification-policy.js";
import type { VerificationPolicyConfig } from "../types/state/verification-policy.js";

/**
 * Default acceptance policy (used whenever `PipelineState.verification_policy`
 * is null — the composition root has not injected an override). Mirrors
 * `DEFAULT_VERIFY_BUDGET` (self-check-verify-budget.ts) — see
 * `VerificationPolicySchema` field docs for each default's rationale.
 */
export const DEFAULT_VERIFICATION_POLICY: VerificationPolicyConfig = {
  block_on: ["FAIL"],
  min_subjective_sampled_ratio: 0.5,
  on_unsampled_below_ratio: "ask",
  on_cross_model_disagreement: "ask",
};

/**
 * precondition:  none — `override` may be the composition-root injection or null.
 * postcondition: returns `override` unchanged when non-null, else
 *                DEFAULT_VERIFICATION_POLICY. Pure; no I/O.
 */
export function resolveVerificationPolicy(
  override: VerificationPolicyConfig | null,
): VerificationPolicyConfig {
  return override ?? DEFAULT_VERIFICATION_POLICY;
}

export type { PolicyStatus };

export interface PolicyVerdict {
  readonly status: PolicyStatus;
  /** claim_ids whose verdict is in `policy.block_on`, dedup'd, first-seen order. */
  readonly blocking_claims: readonly string[];
  /**
   * Fraction of SUBJECTIVE-tier claims (denominator: `total_subjective_claims`)
   * that received NO judge verdict at all (dropped by `sampleWithinCap`
   * before dispatch). 0 when `total_subjective_claims` is 0 — vacuous truth,
   * no subjective claims existed to sample.
   */
  readonly unsampled_ratio: number;
  /** claim_ids where subjective judges disagreed across >=1 distinct model pair. */
  readonly disagreements: readonly string[];
  /** Human-readable reasons contributing to `status`, in evaluation order. */
  readonly reasons: readonly string[];
}

/**
 * precondition:  none — `verification` may be undefined (no judge phase ran
 *                for this run: zero-claim short-circuit, or "Skip
 *                verification" chosen at the budget gate).
 *                `hasDefineFinding` is true when a rule of the Define refused
 *                the document, whatever its judges said.
 * postcondition: pure function. The facts and `status` are the answers of the
 *                proved decision tables (decisions/verification-policy.ts).
 *                `"warn"`-configured gates never change `status` — they are
 *                still surfaced via `reasons` (prefixed `(warn only)`) so
 *                the report can render them without escalating the gate.
 */
export function evaluatePolicy(
  verification: VerificationSummary | undefined,
  policy: VerificationPolicyConfig,
  hasDefineFinding = false,
): PolicyVerdict {
  const verdicts = verification?.judge_verdicts ?? [];
  const totalSubjective = verification?.total_subjective_claims ?? 0;

  const blocking = select(verdicts, ({ verdict }) => blocksOn(policy.block_on, verdict));
  const blockingClaims = [...new Set(blocking.rows.map(({ claim_id }) => claim_id))];

  const { judged, disagreements } = hearJudges(verdicts);
  // A run without such claims has judged them all.
  const sampledRatio = totalSubjective > 0 ? judged / totalSubjective : 1;
  const unsampled: PolicyCheck = {
    fails: sampledRatio < policy.min_subjective_sampled_ratio,
    demand: policy.on_unsampled_below_ratio,
  };
  const disagreement: PolicyCheck = { fails: disagreements.found, demand: policy.on_cross_model_disagreement };

  return {
    status: policyStatus({
      hasDefineFinding,
      hasBlockingClaim: blocking.found,
      unsampled,
      disagreement,
    }),
    blocking_claims: blockingClaims,
    unsampled_ratio: 1 - sampledRatio,
    disagreements: disagreements.rows,
    reasons: [
      ...(blockingClaims.length === 0 ? [] : [
        `${blockingClaims.length} claim(s) carry a blocked verdict (${policy.block_on.join(", ")}): ${blockingClaims.join(", ")}.`,
      ]),
      ...reasonFor(
        unsampled,
        `Only ${(sampledRatio * 100).toFixed(0)}% of subjective claims received a judge verdict ` +
          `(threshold: ${(policy.min_subjective_sampled_ratio * 100).toFixed(0)}%).`,
      ),
      ...reasonFor(disagreement, `${disagreements.rows.length} claim(s) show cross-model judge disagreement: ${disagreements.rows.join(", ")}.`),
    ],
  };
}

/** The claims the policy of the run refuses: blocking verdicts, then the cross-model disagreements it asks about. */
export function refusedClaims(state: PipelineState, verification: VerificationSummary): ReadonlySet<string> {
  const config = resolveVerificationPolicy(state.verification_policy);
  const policy = evaluatePolicy(verification, config);
  return new Set([...policy.blocking_claims, ...(config.on_cross_model_disagreement === "ask" ? policy.disagreements : [])]);
}

/** What a check that failed says, none when it did not. One that only warns says so: it does not explain the status. */
function reasonFor({ fails, demand }: PolicyCheck, message: string): readonly string[] {
  if (!fails) return [];
  return [demand === "warn" ? `(warn only) ${message}` : message];
}

/** The gate and its report share the same verdict, including for old pending runs. */
export function defineFindings(state: PipelineState) {
  const sections = documentSections(state.sections);
  return [
    ...validateDefineReadiness(sections),
    ...findDefineDecisionConflicts(state, sections).map(message => ({ message })),
    ...[jiraTicketsRefusal(state)].flatMap(message => message ? [{ message }] : []),
    ...semanticReviewFindings(state),
  ];
}

export function evaluateRunPolicy(state: PipelineState, findings = defineFindings(state)): PolicyVerdict {
  const verdict = evaluatePolicy(
    state.pending_completion?.verification,
    resolveVerificationPolicy(state.verification_policy),
    findings.length > 0,
  );
  return { ...verdict, reasons: [...findings.map(({ message }) => message), ...verdict.reasons] };
}

/**
 * A reason of several lines as one line: its lines without the blanks around
 * them, the empty ones left out, a space between them. It is cut at the line
 * breaks and not matched by a pattern: a reason is the text of a finding, of
 * any length, and a pattern of blanks around a line break takes a time that
 * grows with the square of a run of blanks.
 */
function onOneLine(reason: string): string {
  return reason.split("\n").map(line => line.trim()).filter(line => line !== "").join(" ");
}

/** Refresh a checkpoint saved under older validation rules before it can finalize. */
export function refreshDefineOutcome(state: PipelineState, findings: ReturnType<typeof defineFindings>): PipelineState {
  const pending = state.pending_completion;
  if (!pending) return state;
  const priorReasons = pending.outcome?.reasons ?? [];
  const recorded = new Set(priorReasons);
  const added = findings.map(({ message }) => message).filter(message => !recorded.has(message));
  if (added.length === 0) return state;
  const reasons = [...priorReasons, ...added];
  const report = runDocumentReport(state.sections);
  const recalculated = ["Self-check complete", "Hard-output score: ", DETERMINISTIC_VIOLATIONS_PREFIX];
  const summary = pending.summary.split("\n").filter(line =>
    !recalculated.some(prefix => line.startsWith(prefix))).join("\n");
  return {
    ...state,
    pending_completion: {
      ...pending,
      summary: [
        // The summary is read back by line (above): a reason of several lines is written on one.
        `Self-check complete: NEEDS ATTENTION (${reasons.map(onOneLine).join("; ")}).`,
        `Hard-output score: ${report.totalScore.toFixed(2)} / 1.00`,
        deterministicViolationsLine(report),
        summary,
      ].join("\n"),
      outcome: { status: "needs_attention", reasons },
    },
  };
}

/**
 * The label the specification question offers to finish a run, and the three
 * labels of the retired implementation choices. No question offers those
 * three any more: they are named so that an answer which still carries one
 * is recognised and refused (architect-os-boundary.ts, retiredOptions).
 */
export const GATE_OPTION_PRD_ONLY = "PRD only";
export const GATE_OPTION_IMPLEMENT = "Implement";
export const GATE_OPTION_IMPLEMENT_ANYWAY = "Implement anyway (dérogation explicite)";
export const GATE_OPTION_OVERRIDE_POLICY = "Override policy (explicit)";
