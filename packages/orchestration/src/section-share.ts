/**
 * How much of a document each of its sections may take, so that every model
 * action that embeds it fits, before any draft is paid for.
 *
 * A host can page the invocations of a batch, never one of them, so each
 * must fit one model action (MODEL_ACTION_MAX_CHARS); a run with a
 * repository policy stops on one that does not (runner.ts). The PRD is read
 * - whole by the scope review, in one invocation (semantic-review.ts);
 * - in a planning run, whole by every judge invocation, beside the claims it
 *   judges (handlers/self-check-dispatch.ts);
 * - in a planning run, by the drafter of each section, which reads the
 *   sections before it and, when a review refused the Define, its own refused
 *   text and the findings it answers (section-generation/section-draft.ts).
 * A section is also one reply of its drafter, which has a bound of its own
 * (MODEL_REPLY_MAX_CHARS): that reply is read as one more reader, of a single
 * section.
 * Each reader is measured on the action its own builder writes, with every
 * section one character long: what is left of the action is its room R,
 * which section-room.ts divides. A run without a planning request revises
 * nothing, and only its scope review counts: the prompts of its judges are
 * not measured, and one that reads a document near its full share may exceed
 * an action. It is still served whole (page-action-response.ts).
 *
 * What a section will hold is not known before it is drafted. For each reader
 * the room is therefore divided in even shares e, one for each text it may
 * hold:
 * - a judge's batch is split by claims (judgeIndex), so it reads the document
 *   with ONE claim. Its text and its evidence are each a slice of its section
 *   (claim-extractor.ts), so together at most twice that section, beside the
 *   words around them (CLAIM_PROBES): n + 2 shares for n sections;
 * - the drafter that revises section j reads the j - 1 before it, and its own
 *   as refused, then in the spans the review accepted or refused, which are
 *   slices of it, with the numbers and identifiers that name them, in the
 *   revision and in a retry: j + 2 shares;
 * - a revision repairs, so it adds: one share more is kept for the judges and
 *   for each drafter, and one for the findings a drafter reads. The scope
 *   review reads each section once and no claim, so what they keep leaves it
 *   more than its own share would.
 *
 * Once drafted, a section is no guess: its claims are read from it, and it
 * costs its judges and the drafter that would revise it what their actions
 * measure (`repeated`). A section over its share whose claims are short passes
 * when all still fits, and one whose identifiers alone outgrow the bound (an
 * identifier is repeated up to four times, and nothing limits its digits)
 * is refused there, where its drafter can shorten it.
 *
 * In a revision nothing is a guess: the findings are in the action measured,
 * and each section still to draft again keeps the room of the text it
 * revises, most of which it must reproduce. A revision opens only when that
 * fits (revisionOverrun), so its findings are never found too large after a
 * draft. Each draft of a revision is measured as its retry, with what
 * worstRetry says; the violations of the other rules of a section
 * (@prd-gen/validation) are not measured.
 */
import type { SectionType } from "@prd-gen/core";
import { promptData } from "@prd-gen/meta-prompting";
import { documentExcerpt, extractClaimSpansFromDocument } from "@prd-gen/verification";
import { emptiedDefinitions, projectionViolation, unseenDefinitions, unseenViolation } from "./define-draft.js";
import { documentRuleViolations, unruledDefinitions } from "./document-rules.js";
import { carelessRevision, revisionSectionViolations } from "./define-revision.js";
import { sectionDraft, sectionStrategy } from "./handlers/section-generation/section-draft.js";
import { planJudges, planPanelBudget, verifyAction, verifyIds, type JudgedSection } from "./handlers/self-check-dispatch.js";
import { invocationIdFor, judgeSlots } from "./handlers/self-check-verdicts.js";
import { reduceJudgeRequests, resolveVerifyBudget } from "./handlers/self-check-verify-budget.js";
import { routeBatch } from "./plan-routing.js";
import { prdSections } from "./section-plan.js";
import { excess, overrunOf, roomOf, type Reader, type Sizes } from "./section-room.js";
import { scopeReviewChars } from "./semantic-review.js";
import type { PlanningRequest } from "./types/plan-review.js";
import type { PipelineState, SectionStatus } from "./types/state.js";
import { largestActionChars, MODEL_ACTION_MAX_CHARS, MODEL_REPLY_MAX_CHARS } from "./types/state/bounded-io.js";
import type { ReviewRound } from "./types/state/define-revision.js";
import { REFUSAL_READINGS, REVIEW_REPLY_RETRIES } from "./types/state/verification-plan.js";

/**
 * The characters a section's text adds to a reviewer's action. The prompt
 * embeds the text as prompt data, and the action is measured as JSON again: a
 * character counts as it is escaped twice, so a line break counts 3, a double
 * quote or a backslash 4, and a "<" 7. Escaping is per character, so the
 * count of a document is the sum of the counts of its sections, and the count
 * of a slice is at most the count of the text it is cut from.
 */
export function reviewChars(text: string): number {
  return JSON.stringify(promptData(text)).length - JSON.stringify(promptData("")).length;
}

/**
 * For each kind of claim, the shortest section that yields it: read by the
 * real extractor and prompted by the real builder, they measure the words
 * around a claim (its identifiers, its type, its section, its label) at their
 * longest. Where a kind has several labels or sections, the longest is taken;
 * where the text names the claim, a name as long as its identifier keeps
 * (testClaimId, 32 characters) or as PostgreSQL does (63 bytes,
 * source: https://www.postgresql.org/docs/current/limits.html, "identifier
 * length"). They only set the share a drafter is told: its draft is held to
 * what its own claims measure (sectionOverrun).
 */
export const CLAIM_PROBES: readonly JudgedSection[] = [
  { type: "api_specification", content: "- FR-001: x" },
  { type: "user_stories", content: "total: 1" },
  { type: "technical_specification", content: "ports and adapters" },
  { type: "acceptance_criteria", content: "- AC-001: x" },
  { type: "data_model", content: `CREATE TABLE ${"x".repeat(63)} (id int);` },
  { type: "security_considerations", content: "authentication" },
  { type: "performance_requirements", content: "1 rps" },
  { type: "testing", content: `def ${"test_".padEnd(32, "x")}(` },
  { type: "risks", content: "- a risk x" },
];

/** What an action of `chars` characters leaves the sections, when it was measured with `held` characters of them. */
const roomFor = (chars: number, held: number): number => MODEL_ACTION_MAX_CHARS - (chars - held);

/** What the costliest claim of `sections` leaves a document of `planned` sections in its judge's action; no bound without a claim. */
function roomBesideClaims(state: PipelineState, planned: readonly SectionStatus[], sections: readonly JudgedSection[]): number {
  const config = planPanelBudget(state, resolveVerifyBudget(state.verify_budget));
  // The longest ids a batch may take: those of the last retry of the last reading.
  const { batch_id, invocation_suffix } = verifyIds(state, REVIEW_REPLY_RETRIES, REFUSAL_READINGS);
  const invocation_id = invocationIdFor(0, invocation_suffix);
  const prd_excerpt = documentExcerpt(planned.map(({ section_type }) => ({ type: section_type, content: "x" })));
  const alone = judgeSlots(reduceJudgeRequests(planJudges(state, sections).judge_requests, config), config)
    .map(({ request, model }) => largestActionChars(verifyAction(
      [{ request: { ...request, context: { ...request.context, prd_excerpt } }, model, invocation_id }],
      config, state.planning_request, batch_id)));
  return roomFor(Math.max(...alone), planned.length);
}

/** The sections a run plans, and the text of each: undefined while it is still to be drafted. */
interface Draft {
  readonly planned: readonly SectionStatus[];
  readonly texts: ReadonlyArray<string | undefined>;
  /** Whether the run drafts its Define again: what the revision adds is then in the actions measured. */
  readonly revising: boolean;
}

const sizesOf = ({ texts }: Draft): Sizes => texts.map((text) => text === undefined ? undefined : reviewChars(text));

function scopeReader(state: PipelineState, { planned }: Draft): Reader {
  const blank = { ...state, sections: planned.map((section) => ({ ...section, status: "passed" as const, content: "x" })) };
  return { room: roomFor(scopeReviewChars(blank), planned.length), embeds: planned.map(() => true), repeats: planned.map(() => 0), repeated: 0, kept: 0 };
}

function judgeReader(state: PipelineState, { planned, texts, revising }: Draft): Reader {
  const written = planned.flatMap(({ section_type }, at) => (texts[at] ? [{ type: section_type, content: texts[at] }] : []));
  const room = roomBesideClaims(state, planned, CLAIM_PROBES);
  return {
    room, embeds: planned.map(() => true), repeats: planned.map(() => 2),
    repeated: room - roomBesideClaims(state, planned, written), kept: revising ? 0 : 1,
  };
}

/** What a drafter is told of a section too long: its characters, how many are too many, and its share. */
const shareMessage = (chars: number, over: number, share: number): string =>
  `[review_share] This section takes ${chars} characters of a model action that reads the PRD ` +
  `(a line break counts 3, a double quote or a backslash 4, a "<" 7), ${over} more than it may; ` +
  `its share is ${share}. Shorten it: state each item once.`;

/**
 * The most the retry of a revision is told of the items of the text it
 * revises: the spans refused are all back, the others lost, each definition
 * is empty in one rule, holds an unseen character in another and breaks the
 * rules on the whole document in the others, and the draft is too long. Items a draft invents are not counted.
 * `state` holds the sections before it as they are written. A section
 * without a text yet is told what does not depend on it: its share counts the
 * rest (the module, j + 2).
 */
function worstRetry(state: PipelineState, section: SectionStatus, revises: string): string[] {
  return [
    ...revisionSectionViolations(state, section, carelessRevision(state.define_revision!.rounds, section.section_type)),
    shareMessage(MODEL_ACTION_MAX_CHARS, MODEL_ACTION_MAX_CHARS, MODEL_ACTION_MAX_CHARS),
    ...(revises === "" ? [] : [
      ...projectionViolation(state, section.section_type, emptiedDefinitions(section.section_type, revises)),
      ...unseenViolation(state, section.section_type, unseenDefinitions(section.section_type, revises)),
      ...documentRuleViolations(state, section.section_type, unruledDefinitions(section.section_type, revises)),
    ]),
  ];
}

/** The characters of the action that asks again for the section at `own` as a revision of `revises`, each section before it one character long. */
function drafterChars(state: PipelineState, routing: PlanningRequest, { planned, texts }: Draft, own: number, revises: string, rounds: readonly ReviewRound[]): number {
  const section = { ...planned[own]!, status: "generating" as const, attempt: 1, revises, strategy_assignment: sectionStrategy(state, planned[own]!) };
  const holding = (text: (at: number) => string | undefined): PipelineState => ({
    ...state, define_revision: { rounds: [...rounds] },
    sections: planned.map((other, at) => at === own ? section
      : { ...other, status: at < own ? "passed" : "pending", content: text(at) ?? "" }),
  });
  // The section whose share is asked has no text yet: in a revision, the one it revises is what those after it cite.
  const prior_violations = worstRetry(holding((at) => texts[at] || planned[at]!.revises), section, revises);
  return largestActionChars(routeBatch(sectionDraft(holding(() => "x"), section,
    { recall_summary: "", prior_violations, review_share: MODEL_ACTION_MAX_CHARS }), routing));
}

/** A round without a finding: what a first draft is measured with, since a review may refuse it. */
const roundOf = (frozen: ReviewRound["frozen"]): ReviewRound => ({ reviewed_sha256: "", findings: [], frozen });

/** The drafter that revises the section at `own`: in a revision, its text and its findings as they are; before, the draft it has, as if accepted whole. */
function drafterReader(state: PipelineState, routing: PlanningRequest, draft: Draft, own: number): Reader {
  const { planned, texts, revising } = draft;
  const { section_type } = planned[own]!;
  const chars = (text: string, rounds: readonly ReviewRound[]) => drafterChars(state, routing, draft, own, text, rounds);
  const blank = chars("", [roundOf([])]);
  const text = texts[own];
  const rounds = revising ? state.define_revision!.rounds : [roundOf(extractClaimSpansFromDocument([{ type: section_type, content: text ?? "" }])
    .map(({ span }) => ({ section: section_type, span })))];
  return {
    room: roomFor(blank, own), embeds: planned.map((_, at) => at < own), repeats: planned.map((_, at) => at === own && !revising ? 3 : 0),
    repeated: text ? chars(text, rounds) - blank : 0, kept: revising ? 0 : 2,
  };
}

/** The reply that drafts the section at `own`: it holds no other text, and is no longer than one model reply. */
const replyReader = ({ planned }: Draft, own: number): Reader =>
  ({ room: MODEL_REPLY_MAX_CHARS, embeds: planned.map((_, at) => at === own), repeats: planned.map(() => 0), repeated: 0, kept: 0 });

/** The drafters that would revise the sections from the place `first` on: none without a planning request. */
function drafterReaders(state: PipelineState, draft: Draft, first: number): readonly Reader[] {
  const routing = state.planning_request;
  return routing ? draft.planned.flatMap((_, own) => own < first ? [] : [drafterReader(state, routing, draft, own)]) : [];
}

/** The draft of a run with `text` as that of `section`: undefined when its scope review is not requested, or it does not plan it. */
function draftWith(state: PipelineState, section: SectionType, text: string): { draft: Draft; at: number } | undefined {
  const planned = prdSections(state.sections);
  const at = planned.findIndex(({ section_type }) => section_type === section);
  if (!state.semantic_review_requested || at < 0) return undefined;
  // Before it, a section that failed is in no prompt; after it, one to draft again keeps the room of the text it revises.
  // A passed section always holds its content (SectionStatusSchema).
  const texts = planned.map(({ status, content, revises }, place) =>
    place > at ? revises : place === at ? text : status === "passed" ? content! : "");
  return { draft: { planned, texts, revising: planned[at]!.revises !== undefined }, at };
}

/**
 * The readers of `draft` that hold the section at `at`, and no other: each is
 * an action built whole to be measured. A drafter holds the sections before
 * its own, and its own unless the revision under way is in its measure.
 */
const readersOf = (state: PipelineState, { draft, at }: { draft: Draft; at: number }): readonly Reader[] =>
  [scopeReader(state, draft), replyReader(draft, at), ...(state.planning_request ? [judgeReader(state, draft)] : []),
    ...drafterReaders(state, draft, draft.revising ? at + 1 : at)];

/**
 * The characters the draft of `section` may take, in reviewChars: the tightest
 * of what the actions that embed it leave it (see the module). It may take
 * what the sections before it left, never the room of a section after it. A
 * section under revision may always be as long as the text it revises: the
 * revision opened because that text fits. Undefined where draftWith is.
 *
 * postcondition: a section within its share passes sectionOverrun, unless its
 *                identifiers outgrow those of CLAIM_PROBES.
 */
export function sectionShare(state: PipelineState, section: SectionType): number | undefined {
  const blank = draftWith(state, section, "");
  if (!blank) return undefined;
  const share = Math.min(...readersOf(state, blank).map((reader) => roomOf(reader, sizesOf(blank.draft), blank.at)));
  const { revises } = blank.draft.planned[blank.at]!;
  return revises === undefined ? share : Math.max(share, reviewChars(revises));
}

/**
 * By how many characters `text`, as the draft of `section`, exceeds what the
 * actions that embed it can hold with the sections still to draft: 0 when it
 * fits, and where draftWith is undefined.
 *
 * postcondition: when it is 0 for each section, drafted in plan order, every
 *                section was left its even share at least, and once the last
 *                is drafted the scope review's action fits one model action,
 *                and so do the action of a judge for any one claim and,
 *                in a revision, the draft of each section and its retry.
 */
export function sectionOverrun(state: PipelineState, section: SectionType, text: string): number {
  const written = draftWith(state, section, text);
  if (!written) return 0;
  return Math.max(...readersOf(state, written).map((reader) => overrunOf(reader, sizesOf(written.draft), written.at)));
}

/** The violation of a draft of `section` that sectionOverrun refuses, as its retry reads it; none when it fits. */
export function shareViolation(state: PipelineState, section: SectionType, draft: string): string[] {
  const over = sectionOverrun(state, section, draft);
  return over > 0 ? [shareMessage(reviewChars(draft), over, sectionShare(state, section)!)] : [];
}

/**
 * By how many characters the actions of the revision `state` has just opened
 * exceed one model action, with each section as long as the text it revises:
 * its findings, the answers to them and the refused text do not fit. 0 when
 * every section can be drafted again, and its scope reviewed. The judges and
 * the replies are not measured again: each text was held to both as a draft
 * (sectionOverrun), and neither reads the findings or the answers.
 */
export function revisionOverrun(state: PipelineState): number {
  const planned = prdSections(state.sections);
  const draft: Draft = { planned, texts: planned.map(({ content }) => content), revising: true };
  return Math.max(...[scopeReader(state, draft), ...drafterReaders(state, draft, 0)].map((reader) => excess(reader, sizesOf(draft))));
}
