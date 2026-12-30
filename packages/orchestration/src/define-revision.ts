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
import { clarificationSourceId } from "./define-decisions.js";
import { semanticReviewDigest } from "./semantic-review.js";
import type { PipelineState, SectionStatus } from "./types/state.js";
import type { ReviewRound, SourceSpan } from "./types/state/define-revision.js";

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

/**
 * The accepted spans a revision can be held to. One that holds a refused span
 * would bring it back, and one that stands in a refused span is part of the
 * text to rewrite: an item of a nested list and the item around it are two
 * spans on the same lines. A span is nested in itself.
 */
export function holdableSpans(accepted: readonly SourceSpan[], refused: readonly SourceSpan[]): SourceSpan[] {
  const nested = (one: SourceSpan, other: SourceSpan): boolean =>
    one.section === other.section && (containsSpan(one.span, other.span) || containsSpan(other.span, one.span));
  return accepted.filter((span) => !refused.some((other) => nested(span, other)));
}

/** Unique verbatim spans belonging to `sectionType`, in order of first appearance. */
function sectionSpans(spans: readonly SourceSpan[], sectionType: SectionStatus["section_type"]): string[] {
  return [...new Set(spans.filter(({ section }) => section === sectionType).map(({ span }) => span))];
}

/** The verbatim spans of a section the last review accepted, and those any review of the run refused, each list in the order that numbers it. */
const revisionSpans = (rounds: readonly ReviewRound[], sectionType: SectionStatus["section_type"]) => ({
  frozen: sectionSpans(rounds.at(-1)!.frozen, sectionType),
  refused: sectionSpans(rounds.flatMap(({ findings }) => findings.flatMap(({ spans }) => spans)), sectionType),
});

/** `spans` by number, from 1: a retry names the ones its draft broke by it (revisionSectionViolations). */
const numbered = (spans: readonly string[]): Record<string, string> =>
  Object.fromEntries(spans.map((span, at) => [at + 1, span]));

/**
 * What the draft of a section under revision is shown, as data for its
 * prompt (buildSectionPrompt, `revision`): the text the review refused, the
 * findings it answers with the source id of the operator's answer to each (or
 * null when the operator left the repair to the drafter), the verbatim spans
 * of this section the review accepted, and the verbatim spans refused in any
 * earlier round, both by number. Undefined for a section that is not under
 * revision.
 *
 * A section answers a finding that refuses a text of its own or of a section
 * drafted after it: that text may contradict what this section says, and once
 * the later one is drafted this one no longer changes. A section drafted
 * after the refused text reads its new form among the sections before it. A
 * finding that refuses no span (what the Define leaves undefined, two texts
 * that conflict) names no section that must answer it, so each does.
 */
export function draftRevision(state: PipelineState, section: SectionStatus) {
  const rounds = state.define_revision?.rounds;
  const round = rounds?.at(-1);
  if (section.revises === undefined || round === undefined) return undefined;
  const order = state.sections.map(({ section_type }) => section_type);
  const fromHere = order.slice(order.indexOf(section.section_type));
  const answered = round.findings.filter(({ spans }) => spans.length === 0 || spans.some((span) => fromHere.includes(span.section)));
  const { frozen, refused } = revisionSpans(rounds!, section.section_type);
  return {
    previous: section.revises,
    findings: answered.map(({ subject, text, verdicts, claims, resolution }) => ({
      subject, text, verdicts, claims,
      answer: resolution?.by === "operator"
        ? clarificationSourceId(state.clarifications[resolution.clarification]!.round, resolution.clarification)
        : null,
    })),
    frozen: numbered(frozen),
    refused: numbered(refused),
  };
}

/**
 * What a draft of a section under revision did that the revision forbids,
 * checked by verbatim source span (id-free):
 *   - an accepted span of the latest review is missing or modified;
 *   - a span refused in ANY earlier round reappears verbatim.
 *
 * One violation per broken rule, fed to the retry like a validation
 * violation. It names the spans by the number they have in the revision the
 * retry reads (draftRevision), so their text is in its prompt once.
 *
 * precondition: the run holds a refused review.
 */
export function revisionSectionViolations(state: PipelineState, section: SectionStatus, draft: string): string[] {
  const { frozen, refused } = revisionSpans(state.define_revision!.rounds, section.section_type);
  const numbersOf = (spans: readonly string[], present: boolean) =>
    spans.flatMap((span, at) => containsSpan(draft, span) === present ? [at + 1] : []).join(", ");
  const lost = numbersOf(frozen, false);
  const back = numbersOf(refused, true);
  return [
    ...(lost ? [`[define_revision] these items of "frozen" must stay verbatim: ${lost}`] : []),
    ...(back ? [`[define_revision] these items of "refused" must change or go: ${back}`] : []),
  ];
}

/** The draft of a revision that breaks the most of its rules: it brings back every span refused, and loses every other. */
export const carelessRevision = (rounds: readonly ReviewRound[], sectionType: SectionStatus["section_type"]): string =>
  revisionSpans(rounds, sectionType).refused.join("\n");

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
