import { createHash } from "node:crypto";
import { containsSpan, revisionSectionViolations } from "./define-revision.js";
import { SECTION_GENERATE_INV_PREFIX } from "./handlers/protocol-ids.js";
import { latestReceipt } from "./plan-routing.js";
import { prdSections } from "./section-plan.js";
import { semanticReviewDigest } from "./semantic-review.js";
import type { PipelineState } from "./types/state.js";

function repairTargets(state: PipelineState) {
  const round = state.define_revision?.rounds.at(-1);
  if (!round || round.findings.length === 0 || round.reviewed_sha256 !== semanticReviewDigest(state)) return undefined;
  if (round.findings.some(({ resolution, spans }) => resolution?.by !== "drafter" || spans.length === 0)) {
    return undefined;
  }
  const spans = round.findings.flatMap((finding) => finding.spans);
  const visible = new Map(prdSections(state.sections).map(({ section_type, content }) => [section_type, content]));
  if (spans.some(({ section, span }) => {
    const content = visible.get(section);
    return content === undefined || !containsSpan(content, span);
  })) return undefined;
  return new Set(spans.map(({ section }) => section));
}

/** Every draft receives all earlier passed sections. Keep only the checked
 * prefix before the first affected section; redraft its entire dependent
 * suffix. New decisions or incomplete footing fall back to a full redraft.
 * This never accepts the assembled revision; the ordinary review still runs.
 *
 * This is the older rule on purpose: here a finding affects its own section
 * and those after it, while in an ordinary revision the sections before it
 * answer it too (draftRevision, define-revision.ts). Under that rule no
 * prefix is ever unaffected, so this arm would redraft everything, as the arm
 * it is measured against does. The pair exists to measure what reuse saves
 * and which defects it lets through, cross-section ones included
 * (docs/ROADMAP.md, issue #460).
 * Only the benchmark sets `define_revision_experiment` (run-bench.ts); a run
 * started by start_pipeline cannot carry it (planning-surface.test.ts). */
export function reusableDefinePrefix(state: PipelineState) {
  const planning = state.planning_request;
  if (!planning || !state.define_revision_experiment) return [];
  const targets = repairTargets(state);
  if (!targets) return [];

  const sections = prdSections(state.sections);
  const types = new Set(sections.map(({ section_type }) => section_type));
  if (types.size !== sections.length) return [];
  const first = sections.findIndex(({ section_type }) => targets.has(section_type));
  const prefix = sections.slice(0, first);
  if (prefix.some((section) => {
    const { content, section_type, status } = section;
    return status !== "passed" || !content?.trim() ||
      !latestReceipt(state, SECTION_GENERATE_INV_PREFIX + section_type, planning.drafter) ||
      revisionSectionViolations(state, { ...section, revises: content }, content).length > 0;
  })) return [];

  return prefix.map(({ section_type, content }) => ({
    section: section_type,
    content_sha256: createHash("sha256").update(content!).digest("hex"),
  }));
}
