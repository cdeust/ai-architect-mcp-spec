/**
 * How much of a document each of its sections may take, so that the whole of
 * it fits the independent reviews that read it, before any draft is paid for.
 *
 * Two reviewers read the whole PRD: the scope review, in one invocation
 * (semantic-review.ts), and, in a planning run, every judge invocation, which
 * reads it beside the claims it judges (handlers/self-check-dispatch.ts). A
 * host can page the invocations of a batch, never one of them, so each must
 * fit one model action (MODEL_ACTION_MAX_CHARS); a run with a repository
 * policy stops on one that does not (runner.ts). Both are measured on the
 * actions their own builders write. A run without a planning request sends
 * its judges whole prompts, as before, and reserves nothing for them.
 *
 * A judge's batch is split by claims (judgeIndex), so what must fit is the
 * document with ONE claim. Which claims a section will hold is not known
 * before it is drafted, but what one may cost is: its text and its evidence
 * are each a slice of its section (claim-extractor.ts), so together at most
 * twice that section, beside the words the extractor and the prompt put
 * around them (CLAIM_PROBES). Hence, for n sections and a room R for the
 * document beside an empty claim:
 *
 * - each section still to draft is reserved an even share e = R / (n + 2),
 *   and its costliest claim 2e, so n even shares and that claim fit;
 * - a section of s characters is told a share that also leaves room for a
 *   claim of 2s: taken + 3s + (even shares after it) <= R;
 * - a claim already drafted is known, and costs what its action measures.
 *
 * Once drafted, a section is held to what its own claims measure, not to the
 * bound: a section over its share whose claims are short passes when all
 * still fits, and one whose identifiers alone outgrow the bound (an
 * identifier is repeated up to four times, and nothing limits its digits)
 * is refused there, where its drafter can shorten it.
 */
import type { SectionType } from "@prd-gen/core";
import { promptData } from "@prd-gen/meta-prompting";
import { documentExcerpt } from "@prd-gen/verification";
import { planJudges, planPanelBudget, verifyAction, verifyIds, type JudgedSection } from "./handlers/self-check-dispatch.js";
import { invocationIdFor, judgeSlots } from "./handlers/self-check-verdicts.js";
import { reduceJudgeRequests, resolveVerifyBudget } from "./handlers/self-check-verify-budget.js";
import { prdSections } from "./section-plan.js";
import { scopeReviewChars } from "./semantic-review.js";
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
  return roomFor(planned, Math.max(...alone));
}

/** What an action of `chars` characters leaves the sections, when it was measured with each of them one character long. */
const roomFor = (planned: readonly SectionStatus[], chars: number): number => MODEL_ACTION_MAX_CHARS - (chars - planned.length);

/** One reviewer of the whole document, in reviewChars. */
interface Reader {
  /** What its action leaves the document, beside an empty claim for a judge. */
  readonly room: number;
  /** How many times more than in the document its action may repeat one section: a claim's text and its evidence. */
  readonly repeats: 0 | 2;
  /** What its action leaves the document beside the costliest claim already drafted: no bound while a judge has none to read. */
  readonly beside: number;
}

function readers(state: PipelineState, planned: readonly SectionStatus[], drafted: readonly JudgedSection[]): readonly Reader[] {
  const blank = { ...state, sections: planned.map((section) => ({ ...section, status: "passed" as const, content: "x" })) };
  const room = roomFor(planned, scopeReviewChars(blank));
  const scope: Reader = { room, repeats: 0, beside: room };
  if (!state.planning_request) return [scope];
  return [scope, { room: roomBesideClaims(state, planned, CLAIM_PROBES), repeats: 2, beside: roomBesideClaims(state, planned, drafted) }];
}

/** The even share each of `count` sections may take, so that all of them fit with the costliest claim of one. */
const evenShare = ({ room, repeats }: Reader, count: number): number => Math.floor(Math.max(room, 0) / (count + repeats));

/** What `reader` leaves the sections, `drafted` once written, with an even share kept for each of the `after` still to draft. */
function left(reader: Reader, { planned, after }: Place, drafted: readonly JudgedSection[]): { total: number; besideClaims: number } {
  const even = evenShare(reader, planned.length);
  const total = reader.room - after * even - drafted.reduce((sum, { content }) => sum + reviewChars(content), 0);
  // The costliest claim is one already drafted, or that of a section still to draft: twice its even share.
  const claims = Math.max(reader.room - reader.beside, after > 0 ? reader.repeats * even : -Infinity);
  return { total, besideClaims: total - claims };
}

/** A section among those its run plans: those drafted before it, and how many come after it. */
interface Place {
  readonly planned: readonly SectionStatus[];
  readonly before: readonly JudgedSection[];
  readonly after: number;
}

/** Undefined for a run whose scope review is not requested, or for a section the run does not plan. */
function placeOf(state: PipelineState, section: SectionType): Place | undefined {
  const planned = prdSections(state.sections);
  const index = planned.findIndex(({ section_type }) => section_type === section);
  if (!state.semantic_review_requested || index < 0) return undefined;
  const before = planned.slice(0, index).flatMap(({ section_type, status, content }) =>
    status === "passed" && content ? [{ type: section_type, content }] : []);
  return { planned, before, after: planned.length - index - 1 };
}

/**
 * The characters the draft of `section` may take, in reviewChars: the tightest
 * of what its reviewers leave it (see the module). It may take what the
 * sections before it left, never the even share of a section after it.
 * Undefined where placeOf is.
 *
 * postcondition: a section within its share passes sectionOverrun, unless its
 *                identifiers outgrow those of CLAIM_PROBES.
 */
export function sectionShare(state: PipelineState, section: SectionType): number | undefined {
  const place = placeOf(state, section);
  if (!place) return undefined;
  return Math.min(...readers(state, place.planned, place.before).map((reader) => {
    const { total, besideClaims } = left(reader, place, place.before);
    return Math.min(besideClaims, Math.floor(total / (1 + reader.repeats)));
  }));
}

/**
 * By how many characters `draft`, as the text of `section`, exceeds what the
 * reviewers can read with the sections still to draft: 0 when it fits, and
 * where placeOf is undefined.
 *
 * postcondition: when it is 0 for each section, drafted in plan order, every
 *                section was left its even share at least, and once the last
 *                is drafted the scope review's action fits one model action,
 *                and so does the action of a judge for any one claim.
 */
export function sectionOverrun(state: PipelineState, section: SectionType, draft: string): number {
  const place = placeOf(state, section);
  if (!place) return 0;
  const drafted = [...place.before, { type: section, content: draft }];
  return Math.max(0, ...readers(state, place.planned, drafted).map((reader) => -left(reader, place, drafted).besideClaims));
}
