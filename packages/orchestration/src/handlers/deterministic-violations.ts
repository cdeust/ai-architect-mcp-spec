/**
 * The summary line of the deterministic rules over the whole document.
 *
 * Two counts of violations reach a reader, and they measure different
 * things. A section's `violation_count` is the number of BLOCKING violations
 * of its last draft (validate-and-advance.ts): a section passes only at 0,
 * so a passed section always shows 0. This line counts every violation the
 * rules find in the whole document, advisory ones included: an advisory
 * violation (a lexicon found none of a topic's words) blocks nothing and
 * never fails a section (issue #117). The architect-os rehearsal of
 * 2026-12-18 showed "Deterministic violations: 5" beside four sections that
 * passed with 0: the five were advisory findings of the testing section, and
 * the line written when the gate refreshed the summary had lost the split.
 * The self-check and that refresh both write it here, so each says how many
 * block.
 */
import { isBlockingViolation, type ValidationReport } from "@prd-gen/core";

export const DETERMINISTIC_VIOLATIONS_PREFIX = "Deterministic violations: ";

export function deterministicViolationsLine({ violations }: Pick<ValidationReport, "violations">): string {
  const blocking = violations.filter(isBlockingViolation);
  const critical = blocking.filter(({ isCritical }) => isCritical).length;
  const advisory = violations.length - blocking.length;
  return `${DETERMINISTIC_VIOLATIONS_PREFIX}${violations.length} in the whole document ` +
    `(${blocking.length} blocking, ${critical} of them critical; ${advisory} advisory, which block nothing)`;
}
