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
 * Each reader is measured on the action its own builder writes, with every
 * section one character long: what is left of the action is its room R,
 * which section-room.ts divides. A run
 * without a planning request revises nothing and sends its judges whole
 * prompts, as before: only its scope review counts.
 *
 * What a section will hold is not known before it is drafted. For each reader
 * the room is therefore divided in even shares e, one for each time it may
 * embed a section, and one for each text a revision may add:
 * - a judge's batch is split by claims (judgeIndex), so it reads the document
 *   with ONE claim. Its text and its evidence are each a slice of its section
 *   (claim-extractor.ts), so together at most twice that section, beside the
 *   words around them (CLAIM_PROBES): n + 2 shares for n sections;
 * - the drafter that revises section j reads the j - 1 before it, and its own
 *   text three times: as refused, in the spans the review accepted or refused,
 *   which are slices of it, and in what a retry is told of those spans
 *   (worstRevision): j + 2 shares;
 * - a revision repairs, so it adds: one share more is kept for the judges and
 *   for each drafter, and one for the findings a drafter reads. The scope
 *   review reads each section once and no claim, so what they keep leaves it
 *   more than its own share would.
 * A section of s characters is told a share that leaves every section after
 * it its even share, and a judge a claim of 2s. A claim already drafted is
 * known, and costs what its action measures.
 *
 * Once drafted, a section is held to what its own claims measure, not to the
 * bound: a section over its share whose claims are short passes when all
 * still fits, and one whose identifiers alone outgrow the bound (an
 * identifier is repeated up to four times, and nothing limits its digits)
 * is refused there, where its drafter can shorten it.
 *
 * In a revision nothing is a guess: the findings are in the action measured,
 * and each section still to draft again keeps the room of the text it
 * revises, most of which it must reproduce. A revision opens only when that
 * fits (revisionOverrun), so its findings are never found too large after a
 * draft.
 */
import type { SectionType } from "@prd-gen/core";
import { promptData } from "@prd-gen/meta-prompting";
import { documentExcerpt } from "@prd-gen/verification";
import { refusedSpans, revisionSectionViolations } from "./define-revision.js";
import { sectionDraft, sectionStrategy } from "./handlers/section-generation/section-draft.js";
import { planJudges, planPanelBudget, verifyAction, verifyIds, type JudgedSection } from "./handlers/self-check-dispatch.js";
import { invocationIdFor, judgeSlots } from "./handlers/self-check-verdicts.js";
import { reduceJudgeRequests, resolveVerifyBudget } from "./handlers/self-check-verify-budget.js";
import { routeBatch } from "./plan-routing.js";
import { prdSections } from "./section-plan.js";
import { excess, roomOf, type Reader, type Sizes } from "./section-room.js";
import { scopeReviewChars } from "./semantic-review.js";
import type { PlanningRequest } from "./types/plan-review.js";
import type { PipelineState, SectionStatus } from "./types/state.js";
import { largestActionChars, MODEL_ACTION_MAX_CHARS } from "./types/state/bounded-io.js";
import { REVIEW_REPLY_RETRIES } from "./types/state/verification-plan.js";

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
  const { batch_id, invocation_suffix } = verifyIds(state, REVIEW_REPLY_RETRIES);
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
  const room = roomFor(scopeReviewChars(blank), planned.length);
  return { room, embeds: planned.map(() => 1), repeats: 0, beside: room, kept: 0 };
}

function judgeReader(state: PipelineState, { planned, texts, revising }: Draft): Reader {
  const written = planned.flatMap(({ section_type }, at) => (texts[at] ? [{ type: section_type, content: texts[at] }] : []));
  return {
    room: roomBesideClaims(state, planned, CLAIM_PROBES), embeds: planned.map(() => 1), repeats: 2,
    beside: roomBesideClaims(state, planned, written), kept: revising ? 0 : 1,
  };
}

/** A round without a finding: what a first draft is measured with, since a review may refuse it. */
const EMPTY_ROUND = { reviewed_sha256: "", findings: [], frozen: [] };

/** What a retry is told at most of the text its revision kept or refused: every span refused is back, every other is lost. */
function worstRevision(state: PipelineState, section: SectionStatus): string[] {
  const refused = refusedSpans(state.define_revision!.rounds, section.section_type);
  return revisionSectionViolations(state, section, refused.join("\n"));
}

/** The drafter that revises the section at `own`: in a revision, with the text it revises and its findings as they are. */
function drafterReader(state: PipelineState, routing: PlanningRequest, { planned, revising }: Draft, own: number): Reader {
  const section = planned[own]!;
  const revised = { ...section, status: "generating" as const, attempt: 1,
    revises: revising ? section.revises : "x", strategy_assignment: sectionStrategy(state, section) };
  const before = planned.slice(0, own).map((prior) => ({ ...prior, status: "passed" as const, content: "x" }));
  const action = sectionDraft(
    { ...state, sections: [...before, revised], define_revision: revising ? state.define_revision : { rounds: [EMPTY_ROUND] } },
    revised, { recall_summary: "", prior_violations: revising ? worstRevision(state, section) : [], review_share: MODEL_ACTION_MAX_CHARS });
  const room = roomFor(largestActionChars(routeBatch(action, routing)), revising ? own : own + 1);
  const itself = revising ? 0 : 3;
  return { room, embeds: planned.map((_, at) => (at < own ? 1 : at === own ? itself : 0)), repeats: 0, beside: room, kept: revising ? 0 : 2 };
}

function readers(state: PipelineState, draft: Draft): readonly Reader[] {
  const routing = state.planning_request;
  if (!routing) return [scopeReader(state, draft)];
  const drafters = draft.planned.map((_, own) => drafterReader(state, routing, draft, own));
  return [scopeReader(state, draft), judgeReader(state, draft), ...drafters];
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

/** The readers of `draft` that embed the section at `at`. */
const readersOf = (state: PipelineState, { draft, at }: { draft: Draft; at: number }): readonly Reader[] =>
  readers(state, draft).filter(({ embeds }) => embeds[at]! > 0);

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
  // An action that embeds the section three times is relieved of three characters by each one the section loses.
  return Math.max(...readersOf(state, written).map((reader) => Math.ceil(excess(reader, sizesOf(written.draft)) / reader.embeds[written.at]!)));
}

/**
 * By how many characters the actions of the revision `state` has just opened
 * exceed one model action, with each section as long as the text it revises:
 * its findings, the answers to them and the refused text do not fit. 0 when
 * every section can be drafted again, and reviewed.
 */
export function revisionOverrun(state: PipelineState): number {
  const planned = prdSections(state.sections);
  const draft: Draft = { planned, texts: planned.map(({ content }) => content), revising: true };
  return Math.max(...readers(state, draft).map((reader) => excess(reader, sizesOf(draft))));
}
