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
import { extractClaims } from "@prd-gen/verification";
import { clarificationSourceId } from "./define-decisions.js";
import type { PipelineState, SectionStatus } from "./types/state.js";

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

/** The text of each claim the extractor reads in a section, by claim id: what a judge is shown as the claim. */
function claimTexts(section: SectionStatus, content: string): ReadonlyMap<string, string> {
  return new Map(extractClaims(section.section_type, content).map(({ claim_id, text }) => [claim_id, text]));
}

/**
 * What the draft of a section under revision is shown, as data for its
 * prompt (buildSectionPrompt, `revision`): the text the review refused, the
 * review's findings with the source id of the operator's answer to each (or
 * null when the operator left the repair to the drafter), and the ids of
 * this section the review accepted. Undefined for a section that is not
 * under revision.
 */
export function draftRevision(state: PipelineState, section: SectionStatus) {
  const round = state.define_revision?.rounds.at(-1);
  if (section.revises === undefined || round === undefined) return undefined;
  const own = claimTexts(section, section.revises);
  return {
    previous: section.revises,
    findings: round.findings.map(({ subject, text, verdicts, claims, resolution }) => ({
      subject, text, verdicts, claims,
      answer: resolution?.by === "operator"
        ? clarificationSourceId(state.clarifications[resolution.clarification]!.round, resolution.clarification)
        : null,
    })),
    frozen: round.frozen.filter((claim) => own.has(claim)),
  };
}

/**
 * What a draft of a section under revision did that the revision forbids:
 * it reworded or dropped a claim the review accepted, or left as it was a
 * claim the review refused. One violation per claim, fed to the retry like
 * a validation violation; none for a section that is not under revision.
 *
 * A claim is compared by its text as the extractor reads it, which is what
 * the judge was shown: the statement of a requirement row, the whole line
 * of a criterion.
 */
export function revisionViolations(state: PipelineState, section: SectionStatus, draft: string): string[] {
  const round = state.define_revision?.rounds.at(-1);
  if (section.revises === undefined || round === undefined) return [];
  const drafted = claimTexts(section, draft);
  const frozen = new Set(round.frozen);
  const refused = new Set(round.findings.flatMap(({ claims }) => claims));
  const violations: string[] = [];
  for (const [claim, text] of claimTexts(section, section.revises)) {
    if (frozen.has(claim) && drafted.get(claim) !== text) {
      violations.push(`[define_revision] ${claim} passed its review and must stay exactly as it was: ${text}`);
    }
    if (refused.has(claim) && drafted.get(claim) === text) {
      violations.push(`[define_revision] ${claim} was refused by the review and is unchanged: it must change or go`);
    }
  }
  return violations;
}
