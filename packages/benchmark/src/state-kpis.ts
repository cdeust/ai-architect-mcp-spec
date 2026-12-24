/** What a KPI reads in the state and in the last action of a run, whatever drove it (pipeline-kpis.ts, pipeline-kpis-async.ts). */
import type { SectionType } from "@prd-gen/core";
import type { NextAction, PipelineState } from "@prd-gen/orchestration";

interface SectionKpis {
  readonly pass_rate: number;
  readonly fail_count: number;
  readonly fail_ids: ReadonlyArray<SectionType>;
  readonly mean_attempts: number;
}

export function extractSectionKpis(state: PipelineState): SectionKpis {
  // Exclude the synthetic jira_tickets bucket from the denominator — it is
  // appended by handleJiraGeneration outside the section-generation loop.
  const sections = state.sections.filter(
    (s) => s.section_type !== "jira_tickets",
  );
  const passed = sections.filter((s) => s.status === "passed").length;
  const failed = sections.filter((s) => s.status === "failed");
  const planned = sections.length;

  return {
    pass_rate: planned > 0 ? passed / planned : 0,
    fail_count: failed.length,
    fail_ids: failed.map((s) => s.section_type),
    mean_attempts:
      planned > 0
        ? sections.reduce((sum, s) => sum + s.attempt, 0) / planned
        : 0,
  };
}

interface SummaryKpis {
  readonly claims_evaluated: number;
  readonly distribution_pass_rate: number;
  /**
   * True iff the typed verification field was present on the done action.
   * Callers can use this to distinguish "judge phase ran with zero claims"
   * (claims_evaluated=0, has_verification=true) from "judge phase did not
   * run / not a done action" (claims_evaluated=0, has_verification=false).
   * Without this distinction, downstream gates cannot tell whether to
   * suspend distribution_pass_rate_max for being uninstrumented.
   */
  readonly has_verification: boolean;
}

/**
 * Read the verification summary off the typed `done.verification` field.
 *
 * source: cross-audit consensus closure (Phase 3+4, 2026-04). Replaces the
 * previous regex-against-prose parser. The typed field is populated by
 * self-check.ts:finalize; tests covering both populated and absent paths
 * live in pipeline-kpis.test.ts.
 *
 * Postcondition: claims_evaluated >= 0; distribution_pass_rate ∈ [0, 1].
 */
export function parseSummaryKpis(action: NextAction): SummaryKpis {
  // Stryker disable next-line ConditionalExpression: equivalent: no other action holds a verification.
  const v = action.kind === "done" ? action.verification : undefined;
  if (!v) {
    return {
      claims_evaluated: 0,
      distribution_pass_rate: 0,
      has_verification: false,
    };
  }
  const claims = v.claims_evaluated;
  const passVotes = v.distribution.PASS ?? 0;
  return {
    claims_evaluated: claims,
    distribution_pass_rate: claims > 0 ? passVotes / claims : 0,
    has_verification: true,
  };
}
