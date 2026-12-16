import { clarificationSourceId } from "./define-decisions.js";
import type { PipelineState } from "./types/state.js";
import { contentSha256 } from "./write-integrity.js";

/**
 * Private digest-bound intent artifact exported alongside `01-prd.md` when a
 * planning host supplied `accepted_intent_v1` (playbook p. 12).
 *
 * Spec verifies `feature_sha256` against the exact UTF-8 `feature_description`
 * bytes before emitting the file (defence-in-depth fail-closed on drift).
 * Originator identity, pre-design correction and publishing a shared
 * `intent.md` to Git belong to the host (architect-os `--intent`, journal §240).
 * Spec never includes `policy_skills` bodies or adds host filesystem paths;
 * clarification turns are blockquoted and marked outside the two digests.
 */
export type IntentArtifact =
  | { readonly kind: "ok"; readonly content?: string }
  | { readonly kind: "mismatch"; readonly expected: string; readonly actual: string };

function quoteLines(text: string): string {
  return text.split(/\r?\n/).map((line) => `> ${line}`).join("\n");
}

export function renderIntentArtifact(
  state: Pick<PipelineState, "run_id" | "feature_description" | "clarifications" | "planning_request">,
): IntentArtifact {
  const accepted = state.planning_request?.accepted_intent_v1;
  if (!accepted) return { kind: "ok" };

  const actual = contentSha256(state.feature_description);
  if (actual !== accepted.feature_sha256) {
    return { kind: "mismatch", expected: accepted.feature_sha256, actual };
  }

  const lines = [
    "# Intent",
    "",
    `Run ID: ${state.run_id}`,
    `Source SHA-256: ${accepted.source_sha256}`,
    `Feature SHA-256: ${accepted.feature_sha256}`,
    "Acceptance: host-attested (feature bytes verified by Spec; originator identity and Git publication belong to the host)",
    "",
    "## Feature Description",
    "",
    state.feature_description,
  ];

  const answered = state.clarifications.flatMap(({ round, question, answer }, index) =>
    answer?.trim() ? [{ id: clarificationSourceId(round, index), question, answer }] : [],
  );
  if (answered.length > 0) {
    lines.push(
      "",
      "## Clarifications",
      "",
      "Recorded during the run; outside `Source SHA-256` and `Feature SHA-256`.",
    );
    for (const item of answered) {
      lines.push(
        "",
        `### ${item.id}`,
        "",
        "**Question:**",
        quoteLines(item.question),
        "",
        "**Answer:**",
        quoteLines(item.answer),
      );
    }
  }

  return { kind: "ok", content: lines.join("\n") };
}
