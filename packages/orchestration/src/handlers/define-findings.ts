/**
 * The findings of a Define review that refuses, and the operator's answers
 * to them, in a planning run.
 *
 * A planning run is automatic: when its independent review refused the
 * Define, the run ended `needs_attention` and the only move left was to
 * start again with other words (architect-os end-to-end runs 3 and 4 of
 * 2026-12-01). Here the refusal becomes one question per finding, on the
 * question and answer path the host already drives and journals. The
 * operator answers each in their own words (a decision, or a fact the draft
 * cannot see), or leaves its repair to the drafter, or stops. Once every
 * finding of the review is settled, every section is drafted again as a
 * revision of the refused text (define-revision.ts) and the whole Define is
 * judged again by the same gate: no answer passes a Define.
 *
 * A question is bound to the run, to what the review read and to the
 * finding: its id is a digest of the three, and only an answer under the id
 * of the open question is read (implementation-gate.ts).
 */
import { createHash } from "node:crypto";
import { projectDefineDocument } from "@prd-gen/validation";
import { extractClaimsFromDocument, extractClaimSpansFromDocument, type ClaimSpan } from "@prd-gen/verification";
import { projectJudgedDefine } from "../define-handoff.js";
import type { ScopeFinding } from "../scope-review-findings.js";
import { scopeReviewFindings } from "../semantic-review.js";
import { revisionFileName, revisionNumber } from "../define-revision.js";
import { documentSections } from "../section-plan.js";
import { revisionOverrun } from "../section-share.js";
import { reusableDefinePrefix } from "../define-reuse.js";
import type { AskUserAction, UserAnswer } from "../types/actions.js";
import type { ClarificationTurn, PipelineState } from "../types/state.js";
import { CLARIFICATION_TURN_CHARS, MAX_CLARIFICATION_TURNS, MODEL_ACTION_MAX_CHARS } from "../types/state/bounded-io.js";
import type { ReviewFinding, ReviewRound, SourceSpan } from "../types/state/define-revision.js";
import { matchOfferedOption } from "./match-offered-option.js";
import { evaluatePolicy, resolveVerificationPolicy } from "./verification-policy.js";
import { VERIFICATION_REPORT_FILENAME } from "./verification-report.js";

export const DEFINE_FINDING_PREFIX = "define_finding_";
/** The drafter repairs the finding from the reviewer's reason alone: the operator adds no decision and no fact. */
export const REPAIR_FROM_REVIEW = "Repair from the review";
/** The Define stays refused and the run ends. */
export const STOP_REVISION = "Stop";
/**
 * How many times a hosted Define is drafted again from its reviews before it
 * is left refused. It has no operator to ask: the drafter repairs each
 * finding from the reviewer's reason alone, and every revision is judged in
 * full by the same gate. The bound is the one architect-os gives a refused
 * Step, two relaunches: past it, a person reads the reports.
 */
export const HOSTED_REVISIONS = 2;
/**
 * Why a refused review is not asked about: each finding may take one
 * operator turn, and a run keeps at most MAX_CLARIFICATION_TURNS of them
 * (the measured budget of an MCP response, types/state/bounded-io.ts).
 */
export const TURNS_SPENT = `define_revision: the ${MAX_CLARIFICATION_TURNS} operator turns of this run are spent`;

/**
 * Why a revision is not opened: its draft actions, with the findings and the
 * operator's answers they carry, do not all fit one model action
 * (section-share.ts revisionOverrun). Undefined when they do.
 */
export function revisionRefusal(opened: PipelineState): string | undefined {
  const over = revisionOverrun(opened);
  return over === 0 ? undefined : `define_revision: the findings of this review, their answers and the text to revise take ${over} characters more ` +
    `than the ${MODEL_ACTION_MAX_CHARS} of one model action, so no revision was drafted`;
}

/** The two options of a finding's question. Neither passes a Define. */
export const FINDING_OPTIONS = [
  { label: REPAIR_FROM_REVIEW, description: "The drafter repairs this from the reviewer's reason alone. You add no decision and no fact." },
  { label: STOP_REVISION, description: "Leave this Define refused and end the run." },
] as const;

function uniqueSourceSpans(spans: readonly SourceSpan[]): SourceSpan[] {
  const seen = new Set<string>();
  const out: SourceSpan[] = [];
  for (const entry of spans) {
    const key = `${entry.section}\0${entry.span}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(entry);
  }
  return out;
}

/**
 * The claims the policy flags in the saved review, in the policy's order
 * (blocking verdicts, then the cross-model disagreements it asks about),
 * each with its text, its verbatim source spans, and every verdict it was
 * given. The policy is the one that refuses the Define: nothing else decides
 * what is asked.
 *
 * precondition: the Define was judged in full (projectJudgedDefine): the
 *               run holds its verification and a verdict for every claim.
 */
function judgedFindings(state: PipelineState, allSpans: readonly ClaimSpan[]): ReviewFinding[] {
  const verification = state.pending_completion!.verification!;
  const config = resolveVerificationPolicy(state.verification_policy);
  const policy = evaluatePolicy(verification, config);
  const flagged = new Set([
    ...policy.blocking_claims,
    ...(config.on_cross_model_disagreement === "ask" ? policy.disagreements : []),
  ]);
  const texts = new Map(extractClaimsFromDocument(documentSections(state.sections)).map(({ claim_id, text }) => [claim_id, text]));
  return [...flagged].map((claim) => ({
    subject: claim,
    text: texts.get(claim) ?? "",
    verdicts: verification.judge_verdicts!.filter(({ claim_id }) => claim_id === claim)
      .map(({ judge, model, verdict, rationale }) => ({
        reviewer: `${judge.kind}:${judge.name}` + (model === undefined ? "" : `, ${model}`),
        verdict,
        reason: rationale,
      })),
    claims: [claim],
    spans: uniqueSourceSpans(allSpans
      .filter(({ claim_id }) => claim_id === claim)
      .map(({ section_type, span }) => ({ section: section_type, span }))),
  }));
}

/** Why the scope review gives a finding on each axis, as the verdict of the finding reads it. */
const SCOPE_REASONS: Record<ScopeFinding["axis"], string> = {
  missing_edge_case: "A concrete condition is declared, and no requirement or acceptance criterion defines its expected behavior.",
  scope_creep: "An explicit exclusion conflicts with a normative requirement or acceptance criterion.",
};

/**
 * The findings of the scope review on the content (scopeReviewFindings), as
 * findings of the round: the axis, the review's message, its verdict, and
 * the judged claims whose text holds a cited quote, which the revision may
 * have to change, so they are not kept verbatim (acceptedSpans). A finding
 * refuses no verbatim span: what it asks for is a behavior the Define does
 * not define, or one of two texts that conflict.
 *
 * precondition: as judgedFindings; the run is a planning run.
 */
function scopeRoundFindings(state: PipelineState, allSpans: readonly ClaimSpan[]): ReviewFinding[] {
  // The review cites a section by its place among the document's sections (semantic-review.ts, reviewSources).
  const sections = new Map(documentSections(state.sections).map(({ type }, index) => ["section-" + index, type]));
  const reviewer = `scope_review, ${state.planning_request!.reviewer.model}`;
  const findings = new Map<string, ReviewFinding>();
  for (const { axis, citations, message } of scopeReviewFindings(state)!) {
    // A source that is no section of the document (the request, an answer, a policy) names no claim.
    const cited = citations.map(({ source_id, quote }) => ({ type: sections.get(source_id), quote }));
    const claims = [...new Set(allSpans.filter(({ section_type, span }) => cited.some(({ type, quote }) => type === section_type && span.includes(quote)))
      .map(({ claim_id }) => claim_id))];
    // Two citations whose messages clip to the same text, naming the same claims, are one question
    // to the operator, under one id (findingQuestionId): they are asked once.
    findings.set(JSON.stringify([axis, message, claims]), {
      subject: axis, text: message, verdicts: [{ reviewer, verdict: "finding", reason: SCOPE_REASONS[axis] }], claims, spans: [],
    });
  }
  return [...findings.values()];
}

/**
 * The verbatim source spans a revision may not reword: every span of a judged
 * claim that no finding refuses, except a criterion that cites a refused
 * requirement, which may have to follow it (`requirement_ids`, the relation
 * the Define handoff itself carries), and excluding any span that is itself
 * refused by a finding.
 *
 * precondition: as judgedFindings.
 */
function acceptedSpans(state: PipelineState, findings: readonly ReviewFinding[], allSpans: readonly ClaimSpan[]): SourceSpan[] {
  const refused = new Set(findings.flatMap(({ claims }) => claims));
  const refusedSpanKeys = new Set(findings.flatMap(({ spans }) => spans.map(({ section, span }) => `${section}\0${span}`)));
  const following = new Set(projectDefineDocument(documentSections(state.sections)).acceptance
    .filter(({ requirement_ids }) => requirement_ids.some((requirement) => refused.has(requirement)))
    .map(({ id }) => id));
  const judged = new Set(state.pending_completion!.verification!.judge_verdicts!.map(({ claim_id }) => claim_id));
  const accepted = new Set([...judged].filter((claim) => !refused.has(claim) && !following.has(claim)));
  return uniqueSourceSpans(allSpans
    .filter(({ claim_id, section_type, span }) => accepted.has(claim_id) && !refusedSpanKeys.has(`${section_type}\0${span}`))
    .map(({ section_type, span }) => ({ section: section_type, span })));
}

/** Whether a refused review opens a revision: always for an operator to decide, HOSTED_REVISIONS times for a hosted Define. */
export function mayRevise(state: PipelineState): boolean {
  return !state.planning_request?.planning_stage || revisionNumber(state) < HOSTED_REVISIONS;
}

/**
 * Record the review that refuses a planning run's Define, when the review
 * is all that refuses it: the Define was judged in full
 * (projectJudgedDefine) and the policy flags claims, or the scope review
 * found a condition the Define leaves undefined or two texts that conflict.
 * The round is recorded with the report of that review, before any
 * question: a finding of either kind is asked about while the run has
 * operator turns for it, never left as the end of the run.
 *
 * postcondition: the state with one more round, its findings unsettled; or
 *                the state unchanged, with `refusal` when findings exist
 *                and the run has no operator turn left for them, or when
 *                the revision they open does not fit (revisionRefusal), so
 *                that no draft is paid for and no operator is asked for
 *                nothing. A hosted Define takes no operator turn, so none
 *                can be missing.
 */
export function withReviewRound(state: PipelineState): { state: PipelineState; refusal?: string } {
  if (state.define_revision?.stopped || !state.planning_request || "error" in projectJudgedDefine(state)) return { state };
  const allSpans = extractClaimSpansFromDocument(documentSections(state.sections));
  const findings = [...judgedFindings(state, allSpans), ...scopeRoundFindings(state, allSpans)];
  if (findings.length === 0) return { state };
  if (!state.planning_request.planning_stage && state.clarifications.length + findings.length > MAX_CLARIFICATION_TURNS) {
    return { state, refusal: TURNS_SPENT };
  }
  // A Define judged in full has a current scope review (projectDefineState), whose digest names what was reviewed.
  const round: ReviewRound = {
    reviewed_sha256: state.semantic_review!.digest, findings, frozen: acceptedSpans(state, findings, allSpans),
  };
  const reviewed = { ...state, define_revision: { rounds: [...(state.define_revision?.rounds ?? []), round] } };
  const refusal = mayRevise(state) ? revisionRefusal(repairFromReview(reviewed)) : undefined;
  return refusal === undefined ? { state: reviewed } : { state, refusal };
}

export interface OpenFinding {
  readonly round: ReviewRound;
  readonly index: number;
}

/** The first finding of the last refused review that has no resolution yet; none when the operator stopped. */
export function openFinding(state: PipelineState): OpenFinding | undefined {
  if (state.define_revision?.stopped) return undefined;
  const round = state.define_revision?.rounds.at(-1);
  if (round === undefined) return undefined;
  const index = round.findings.findIndex(({ resolution }) => resolution === undefined);
  return index >= 0 ? { round, index } : undefined;
}

/**
 * The id of the question about one finding: a digest of the run, of what
 * the review read and of the finding itself, so that an answer names all
 * three. An answer kept from another run, from an earlier document of this
 * run or from another finding carries another id.
 */
export function findingQuestionId(run_id: string, reviewed_sha256: string, finding: ReviewFinding): string {
  const { subject, text, verdicts, claims } = finding;
  return DEFINE_FINDING_PREFIX + createHash("sha256")
    .update(JSON.stringify({ run_id, reviewed_sha256, finding: { subject, text, verdicts, claims } })).digest("hex");
}

/** A finding as one line of text: what it is about, the text it refuses, each verdict and its reason. */
function findingText({ subject, text, verdicts }: ReviewFinding): string {
  return [`${subject}: ${text}`, ...verdicts.map(({ reviewer, verdict, reason }) => `${verdict} (${reviewer}): ${reason}`)].join("\n");
}

/**
 * The question about the open finding. Everything a host must show and
 * journal is in its id, header, description and options: a host that keeps
 * only those fields of an `ask_user` (architect-os) loses nothing.
 */
export function findingQuestion(state: PipelineState, { round, index }: OpenFinding): AskUserAction {
  const finding = round.findings[index]!;
  const verdicts = [...new Set(finding.verdicts.map(({ verdict }) => verdict))].join(", ");
  return {
    kind: "ask_user",
    question_id: findingQuestionId(state.run_id, round.reviewed_sha256, finding),
    header: `Review finding ${index + 1} of ${round.findings.length}: ${finding.subject} ${verdicts}`,
    description: [
      "The independent review refused this in the Define of this run. Every verdict of the review is in " +
        `${revisionFileName(state, VERIFICATION_REPORT_FILENAME)}, beside the document.`,
      "",
      findingText(finding),
      "",
      "Answer in your own words with a decision, or with a fact the draft cannot see, in at most " +
        `${CLARIFICATION_TURN_CHARS} characters: it is recorded as your answer to this finding. ` +
        `Or choose "${REPAIR_FROM_REVIEW}" or "${STOP_REVISION}". ` +
        "When every finding has its answer, " +
        (state.define_revision_experiment ? "the revision may retain a checked prefix, " : "each section is drafted again, ") +
        "the claims the review accepted are kept as they are, and the whole Define is judged again. No answer passes a Define.",
    ].join("\n"),
    options: [...FINDING_OPTIONS],
    multi_select: false,
  };
}

/**
 * The operator's own words in an answer to a finding's question: text with
 * no option chosen, within the bound of one clarification field.
 *
 * postcondition: `{ text }` for such an answer; `{ refused }`, the reason,
 *                when the words are too long; undefined when the answer
 *                chooses an option, says nothing, or says words beside a
 *                selection (the option question decides those).
 */
export function operatorWords(answer: Pick<UserAnswer, "selected" | "freeform">): { text: string } | { refused: string } | undefined {
  if (matchOfferedOption(FINDING_OPTIONS, answer) !== undefined) return undefined;
  const text = answer.freeform?.trim() ?? "";
  if (text === "" || answer.selected.some((label) => label.trim() !== "")) return undefined;
  if (text.length > CLARIFICATION_TURN_CHARS) {
    return { refused: `Your answer has ${text.length} UTF-16 code units (maximum ${CLARIFICATION_TURN_CHARS}).` };
  }
  return { text };
}

/** Redraft everything except a verified prefix in an explicit benchmark arm. */
function openRevision(state: PipelineState): PipelineState {
  const reused = reusableDefinePrefix(state);
  const define_revision = state.define_revision!;
  const rounds = reused.length ? define_revision.rounds.map((round, index) =>
    index === define_revision.rounds.length - 1 ? { ...round, reused_prefix: reused } : round) : define_revision.rounds;
  const keep = new Set(reused.map(({ section }) => section));
  return {
    ...state,
    define_revision: { ...define_revision, rounds },
    sections: state.sections.map((section) => keep.has(section.section_type) ? section : ({
      ...section, status: "pending" as const, attempt: 0, violation_count: 0, last_violations: [], attempt_log: [],
      revises: section.content,
    })),
    post_specs: null,
    current_step: "section_generation",
  };
}

/** The operator's words as a clarification turn of the run: the finding is its question, the words its answer. */
function answerTurn(state: PipelineState, finding: ReviewFinding, words: string): ClarificationTurn {
  const now = new Date().toISOString();
  return {
    round: (state.clarifications.at(-1)?.round ?? 0) + 1,
    question: `Review finding on ${findingText(finding)}`,
    answer: words,
    asked_at: now,
    answered_at: now,
  };
}

/**
 * Settle the open finding: by the operator's `words`, appended to the run's
 * clarifications as the answer to that finding (an operator source of every
 * later draft and of the scope review), or, without words, by the
 * operator's choice to leave the repair to the drafter.
 *
 * postcondition: the finding has its resolution and the question's count of
 *                unmatched answers is gone. When it was the last unsettled
 *                finding of the review, the revision is open: every section
 *                is pending and the run is back at `section_generation`.
 */
export function settleFinding(state: PipelineState, { round, index }: OpenFinding, words?: string): PipelineState {
  const finding = round.findings[index]!;
  const resolution = words === undefined
    ? { by: "drafter" as const }
    : { by: "operator" as const, clarification: state.clarifications.length };
  const settled: ReviewRound = {
    ...round, findings: round.findings.map((each, at) => (at === index ? { ...each, resolution } : each)),
  };
  const { [findingQuestionId(state.run_id, round.reviewed_sha256, finding)]: _answered, ...unmatched_answers } = state.unmatched_answers;
  const next: PipelineState = {
    ...state,
    unmatched_answers,
    clarifications: words === undefined ? state.clarifications : [...state.clarifications, answerTurn(state, finding, words)],
    define_revision: { rounds: [...state.define_revision!.rounds.slice(0, -1), settled] },
  };
  return settled.findings.every((each) => each.resolution !== undefined) ? openRevision(next) : next;
}

/**
 * Leave every open finding of the last review to the drafter: what a hosted
 * Define does where an interactive run asks its operator.
 *
 * precondition:  the last round has an unsettled finding (openFinding).
 * postcondition: the revision is open, as after the last answer of an
 *                interactive run; no clarification is added.
 */
export function repairFromReview(state: PipelineState): PipelineState {
  let next = state;
  for (let open = openFinding(next); open; open = openFinding(next)) next = settleFinding(next, open);
  return next;
}

/** The operator ended the run on a finding: the round keeps its unsettled findings, and the Define stays refused. */
export function stopRevision(state: PipelineState): PipelineState {
  return { ...state, define_revision: { rounds: state.define_revision!.rounds, stopped: true } };
}
