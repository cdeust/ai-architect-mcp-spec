/**
 * What the independent Plan review asks its two model routes
 * (reviewed-plan.ts): the drafter writes a one-Step proposal, the reviewer
 * judges it against the Define. The proposal names the files the Step
 * expects to touch and its risks (Anthropic's AI-native SDLC playbook,
 * p. 19-20), under the rules of PlanProposalSchema, which the drafter is
 * told, since a proposal that breaks one is refused whole; the reviewer judges them
 * as it judges the objective and the verification, on a known criterion,
 * since a finding on any other is refused. At a revision the drafter reads
 * the attempt sent back whole; the reviewer, its verdict only.
 */
import { PLAN_FILE_NAME_MAX, PLAN_FILE_PATH_MAX } from "./types/plan-review.js";

export const DRAFT_INSTRUCTION = "Write a planning proposal. Return only JSON with step, objective, verification, " +
  "acceptance_ids, files and risks. Include each Define acceptance ID exactly once in define.acceptance order, and state an explicit, concrete check in " +
  "verification for every acceptance criterion in define.acceptance without summarizing or omitting any. In files, " +
  "list every repository path the step expects to touch, once: relative to the repository root, " +
  `with / between segments, printable ASCII, at most ${PLAN_FILE_PATH_MAX} characters and ${PLAN_FILE_NAME_MAX} in one segment, no backslash, no colon, no leading /, ` +
  "no . or .. segment, no .git segment or alias of it (.git. or .git~1), no segment that begins with -, and no two " +
  "paths that differ only by case. In risks, list what could go wrong, each on one line with a letter or number. " +
  "Objective, verification and risks are plain text: no " +
  "invisible character, tab, carriage return or emoji variation selector (write ⚠ not ⚠\ufe0f). A draft holding one is " +
  "redone (refused_drafts names it), unless it repeats a refusal it already read; a risk breaking another rule stops the review. " +
  "Name at least one risk when a file is on a security, data or contract path " +
  "(authentication, secrets, permissions, persistence, migrations, schemas, public interfaces). When " +
  "prior_review is present, address every finding from prior_review.verdict.findings while keeping all acceptance " +
  "criteria covered. A finding that only the operator can answer stays open: do not answer it by an assumption " +
  "that define, intent or clarification does not state.";
export const REVIEW_INSTRUCTION = "Compare the exact proposed plan with Define. Return only JSON with plan_sha256, status " +
  "(clear, needs_attention or blocked) and findings. Each finding contains acceptance_id and a specific detail or " +
  "clarification. Clear requires no findings. The plan's files and risks are judged as its objective and " +
  "verification are: a plan that names no files, a file that no requirement or acceptance criterion of define " +
  "scopes, or a file on a security, data or contract path (authentication, secrets, permissions, persistence, " +
  "migrations, schemas, public interfaces) while risks is empty, is a finding. Put such a finding on the " +
  "acceptance criterion it concerns, or on the first criterion of define.acceptance when it concerns none; one " +
  "finding per criterion, so join several points about one criterion in its detail. When prior_review is present, " +
  "it holds the verdict on the plan sent back to the drafter, not that plan: a finding of prior_review.verdict that the " +
  "plan answers by an assumption that define, intent or clarification does not state stays a finding, and the status " +
  "is then needs_attention.";
