/**
 * The revision of a refused Define, as the steps that carry it read it.
 *
 * A planning run whose independent review refuses its Define asks the
 * operator about each finding (handlers/define-findings.ts), then drafts
 * every section again as a revision of the text the review refused. This
 * module answers, from the state alone, what those steps need: which
 * document the run is on and how its files are named, what a section draft
 * is shown of the review, and whether a draft kept what the review accepted.
 *
 * It decides nothing: the findings, the operator's answers and the claims a
 * revision may not reword are recorded on the state when the review is
 * refused (types/state/define-revision.ts).
 */
import { projectDefineDocument } from "@prd-gen/validation";
import { clarificationSourceId } from "./define-decisions.js";
import { semanticReviewDigest } from "./semantic-review.js";
import type { PipelineState, SectionStatus } from "./types/state.js";
import type { ReviewFinding, ReviewRound, SourceSpan } from "./types/state/define-revision.js";

type Revised = Pick<PipelineState, "define_revision">;

/**
 * The number of the document a run is on: 0 for the first, one more each
 * time a refused review was settled and the Define drafted again. A round
 * is settled when each of its findings has its resolution; the review being
 * asked about, or stopped on, is not.
 */
export function revisionNumber(state: Revised): number {
  return (state.define_revision?.rounds ?? [])
    .filter(({ findings }) => findings.every(({ resolution }) => resolution !== undefined)).length;
}

/**
 * The name of an exported file for the document a run is on: `filename` for
 * the first document, `<stem>.rev<N><extension>` for revision N. A host that
 * keeps what it wrote (architect-os refuses to write other bytes under a
 * name it holds) keeps every document a verdict was given on, beside the
 * report that gives it.
 */
export function revisionFileName(state: Revised, filename: string): string {
  const revision = revisionNumber(state);
  return revision === 0 ? filename : filename.replace(/(\.[^.]*)?$/, `.rev${revision}$1`);
}

/**
 * How a draft's action names the document it is for: nothing for the first,
 * ` (revision N)` for the others. A host refuses to run again a batch it has
 * already answered (architect-os, SPEC_ACKNOWLEDGED_BATCH_REISSUED), and two
 * revisions may ask for the same section from the same text and findings.
 */
export function revisionLabel(state: Revised): string {
  const revision = revisionNumber(state);
  return revision === 0 ? "" : ` (revision ${revision})`;
}

/** Whether `span` appears verbatim as complete line(s) in `content`. */
export function containsSpan(content: string, span: string): boolean {
  const hay = content.split(/\r?\n/);
  const needle = span.split(/\r?\n/);
  return hay.some((_, i) => needle.every((line, j) => hay[i + j] === line));
}

/** Unique verbatim spans belonging to `sectionType`, in order of first appearance. */
function sectionSpans(spans: readonly SourceSpan[], sectionType: SectionStatus["section_type"]): string[] {
  return [...new Set(spans.filter(({ section }) => section === sectionType).map(({ span }) => span))];
}

/** The verbatim spans of a section any review of the run refused. */
export const refusedSpans = (rounds: readonly ReviewRound[], sectionType: SectionStatus["section_type"]): string[] =>
  sectionSpans(rounds.flatMap(({ findings }) => findings.flatMap(({ spans }) => spans)), sectionType);

/**
 * Whether the draft of `sectionType` answers a finding: it holds a text the
 * finding refuses. One that refuses no span (what the Define leaves
 * undefined, two texts that conflict) names no section that must answer it,
 * so each does. A section that only cites a refused item reads its new text
 * among the sections before it.
 */
const answersFinding = ({ spans }: ReviewFinding, sectionType: SectionStatus["section_type"]): boolean =>
  spans.length === 0 || spans.some(({ section }) => section === sectionType);

/**
 * What the draft of a section under revision is shown, as data for its
 * prompt (buildSectionPrompt, `revision`): the text the review refused, the
 * findings it answers (answersFinding) with the source id of the operator's answer to each (or
 * null when the operator left the repair to the drafter), the verbatim spans
 * of this section the review accepted, and the verbatim spans refused in any
 * earlier round. Undefined for a section that is not under revision.
 */
export function draftRevision(state: PipelineState, section: SectionStatus) {
  const rounds = state.define_revision?.rounds;
  const round = rounds?.at(-1);
  if (section.revises === undefined || round === undefined) return undefined;
  return {
    previous: section.revises,
    findings: round.findings.filter((finding) => answersFinding(finding, section.section_type)).map(({ subject, text, verdicts, claims, resolution }) => ({
      subject, text, verdicts, claims,
      answer: resolution?.by === "operator"
        ? clarificationSourceId(state.clarifications[resolution.clarification]!.round, resolution.clarification)
        : null,
    })),
    frozen: sectionSpans(round.frozen, section.section_type),
    refused: refusedSpans(rounds!, section.section_type),
  };
}

/**
 * What a draft of a section under revision did that the revision forbids,
 * checked by verbatim source span (id-free):
 *   - an accepted span of the latest review is missing or modified;
 *   - a span refused in ANY earlier round reappears verbatim;
 *   - an acceptance criterion in `acceptance_criteria` drops its trailing
 *     requirement reference (e.g. `(FR-001)` or `(NFR-001)`);
 *
 * One violation per broken rule, fed to the retry like a validation
 * violation; none for a section that is not under revision. The spans that
 * break a rule are quoted together, so what a retry is told of them is never
 * longer than the text they are cut from (section-share.ts reserves it).
 */
export function revisionSectionViolations(state: PipelineState, section: SectionStatus, draft: string): string[] {
  const rounds = state.define_revision?.rounds;
  const round = rounds?.at(-1);
  if (section.revises === undefined || round === undefined) return [];
  const violations: string[] = [];
  const lost = sectionSpans(round.frozen, section.section_type).filter((span) => !containsSpan(draft, span));
  if (lost.length > 0) violations.push(`[define_revision] accepted text must stay verbatim: ${lost.join("\n")}`);
  const back = refusedSpans(rounds!, section.section_type).filter((span) => containsSpan(draft, span));
  if (back.length > 0) violations.push(`[define_revision] refused text must change or go: ${back.join("\n")}`);
  if (section.section_type === "acceptance_criteria") {
    for (const { id, requirement_ids } of projectDefineDocument([{ type: "acceptance_criteria", content: draft }]).acceptance) {
      if (requirement_ids.length === 0) {
        violations.push(
          `[define_revision] acceptance criterion ${id} must end with a requirement reference, e.g. (FR-001) or (NFR-001)`,
        );
      }
    }
  }
  return violations;
}

/** Draft checks plus the no-repeat check when the whole revision is assembled. */
export function revisionViolations(state: PipelineState, section: SectionStatus, draft: string): string[] {
  const rounds = state.define_revision?.rounds;
  if (section.revises === undefined || !rounds?.length) return [];
  const violations = revisionSectionViolations(state, section, draft);
  if (state.sections.every((s) =>
    s.section_type === section.section_type || s.status === "passed" || s.status === "failed")) {
    const candidate: PipelineState = {
      ...state,
      sections: state.sections.map((s) =>
        s.section_type === section.section_type ? { ...s, status: "passed" as const, content: draft } : s),
    };
    const digest = semanticReviewDigest(candidate);
    if (rounds.some((r) => r.reviewed_sha256 === digest)) {
      violations.push("[define_revision] this draft reproduces a document already refused by an earlier review; it must differ");
    }
  }
  return violations;
}
