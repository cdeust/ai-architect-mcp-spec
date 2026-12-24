/** What a KPI reads in the state and in the last action of a run, whatever drove it (pipeline-kpis.ts, pipeline-kpis-async.ts). */
import type { SectionType } from "@prd-gen/core";
import type { NextAction, PipelineState } from "@prd-gen/orchestration";

interface SectionKpis {
  readonly pass_rate: number;
  readonly fail_count: number;
  readonly fail_ids: ReadonlyArray<SectionType>;
  readonly mean_attempts: number;
}

/** `total` over `count`, and 0 of nothing. */
const perOne = (total: number, count: number): number => (count === 0 ? 0 : total / count);

export function extractSectionKpis(state: PipelineState): SectionKpis {
  // Exclude the synthetic jira_tickets bucket from the denominator — it is
  // appended by handleJiraGeneration outside the section-generation loop.
  const sections = state.sections.filter((s) => s.section_type !== "jira_tickets");
  const passed = sections.filter((s) => s.status === "passed");
  const failed = sections.filter((s) => s.status === "failed");
  return {
    pass_rate: perOne(passed.length, sections.length),
    fail_count: failed.length,
    fail_ids: failed.map((s) => s.section_type),
    mean_attempts: perOne(sections.reduce((sum, s) => sum + s.attempt, 0), sections.length),
  };
}

interface SummaryKpis {
  readonly claims_evaluated: number;
  readonly distribution_pass_rate: number;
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
  if (!v) return { claims_evaluated: 0, distribution_pass_rate: 0 };
  return {
    claims_evaluated: v.claims_evaluated,
    distribution_pass_rate: perOne(v.distribution.PASS, v.claims_evaluated),
  };
}
