/**
 * What the independent Plan review adds to a run's outcome. Kept apart from
 * reviewed-plan.ts so the Define read, the completion and the report depend
 * on the outcome alone, not on the review's dispatch.
 */
import type { DoneOutcome } from "./types/actions.js";
import type { PlanProposal } from "./types/plan-review.js";
import type { PipelineState } from "./types/state.js";

/**
 * Text written by a model (the drafter's proposal, the reviewer's findings)
 * on one line, its HTML inert: every run of whitespace, line breaks and
 * Unicode line separators included, becomes one space, then `&` becomes
 * `&amp;` and `<` becomes `&lt;`. The report and the outcome render it
 * inline in markdown, so a line break in it could otherwise forge a line of
 * their own (the line that says the proposal is clear, a heading), and an
 * inline tag (`<h2>`, `<br>`) a block of its own. `&` first, so an entity
 * the model wrote (`&lt;h2>`) shows as written and is not read as a tag. The
 * plan_review page serves the text as the model wrote it.
 */
export function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim().replace(/&/g, "&amp;").replace(/</g, "&lt;");
}

/**
 * One reason per review error or per finding of a verdict that is not clear,
 * then why a later revision was refused, if one was; none otherwise.
 */
export function planReviewReasons(planning: PipelineState["planning"]): readonly string[] {
  if (!planning) return [];
  if (planning.error) return [oneLine(planning.error)];
  const verdict = planning.verdict;
  const refused = planning.revision_refused;
  return [
    ...verdict?.findings.map(({ acceptance_id, detail }) =>
      `plan_review: ${verdict.status} ${oneLine(acceptance_id)}: ${oneLine(detail)}`) ?? [],
    ...refused ? [`${oneLine(refused.error)} (revision ${refused.revision} refused; the verdict of revision ${refused.revision - 1} stands)`] : [],
  ];
}

/**
 * A proposal on one line (oneLine): its step, objective, verification and the
 * acceptance criteria it covers, then the files and the risks it names when it
 * names them (`none` for an empty list). A proposal without them reads as it
 * did before they existed.
 */
export function describePlanProposal({ step, objective, verification, acceptance_ids, files, risks }: PlanProposal): string {
  const named = [
    ...files ? [`; files: ${files.join(", ") || "none"}`] : [],
    ...risks ? [`; risks: ${risks.join(" | ") || "none"}`] : [],
  ].join("");
  return oneLine(`${step}: ${objective} (verification: ${verification}; acceptance: ${acceptance_ids.join(", ") || "none"}${named})`);
}

/**
 * The attempts the reviewer sent back before the saved verdict, oldest first:
 * for each, the proposal sent back, then one line per finding; none without a
 * revision.
 */
export function planRevisionHistory(planning: PipelineState["planning"]): readonly string[] {
  return (planning?.revisions ?? []).flatMap(({ proposal, verdict }, revision) => [
    `revision ${revision} proposed ${describePlanProposal(proposal)}`,
    ...verdict.findings.map(({ acceptance_id, detail }) =>
      `revision ${revision}: ${verdict.status} ${oneLine(acceptance_id)}: ${oneLine(detail)}`),
  ]);
}

/**
 * The run's outcome: the Define outcome, which keeps its own evidence, with
 * the Plan review's reasons after its own. A run with no reason from the
 * review keeps the Define outcome unchanged.
 */
export function withPlanReview(define: DoneOutcome | undefined, planning: PipelineState["planning"]): DoneOutcome | undefined {
  const reasons = planReviewReasons(planning);
  return reasons.length > 0 ? { status: "needs_attention", reasons: [...(define?.reasons ?? []), ...reasons] } : define;
}
