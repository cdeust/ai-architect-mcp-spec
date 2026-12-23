/**
 * When a loop asks a model or a person once more, and when it stops, read from
 * a table.
 *
 * `asked-again.table.ts` is the output of `rattle/asked_again`, a program that
 * is proved to print its decisions and nothing else. This module holds no rule
 * of its own: it gives the facts, and the one reader of the proved tables gives
 * the answer (`provedTable` of @prd-gen/core). What the loops come to over any
 * number of rounds and of replies is proved in `proofs/Rounds.antt` and
 * `proofs/Replies.antt`, and when a finding came back in
 * `proofs/Findings.antt` (docs/design/proved-limits.md).
 */

import { provedTable } from "@prd-gen/core";
import { ASKED_AGAIN_TABLE } from "./asked-again.table.js";

const { decide, select } = provedTable("what is asked again", ASKED_AGAIN_TABLE);

/** Whether `counts` holds for some row, as the step `held` of the table goes through them. */
export const some = <Row>(rows: readonly Row[], counts: (row: Row) => boolean): boolean => select(rows, counts).found;

/** What a review left open, after the rounds before it. */
export interface Round {
  readonly nothingOpen: boolean;
  /** Fewer findings are open than after every round before it. A first round has none before it. */
  readonly fewer: boolean;
  /** Fewer rounds were charged to the allowance than what is reviewed has statements. */
  readonly allowanceLeft: boolean;
  /** It holds a finding that no round before it held. */
  readonly bringsNew: boolean;
}

/** `fewer` and `charged` are sent for repair, the second against the allowance. */
export type AfterRound = "settled" | "fewer" | "charged" | "ended";

export const afterRound = ({ nothingOpen, fewer, allowanceLeft, bringsNew }: Round): AfterRound =>
  decide("round", [nothingOpen, fewer, allowanceLeft, bringsNew]) as AfterRound;

export type AfterReply = "taken" | "again" | "refused";

/** `heardBefore`: the same reason, or the same words, came before in this loop. */
export const afterReply = ({ usable, heardBefore }: { readonly usable: boolean; readonly heardBefore: boolean }): AfterReply =>
  decide("reply", [usable, heardBefore]) as AfterReply;

export interface PlanDraft {
  /** It is a plan, and covers every criterion of the Define. */
  readonly covered: boolean;
  /** The review sent back a plan of the same bytes before. */
  readonly sentBack: boolean;
  /** The reason it is no such plan can be named to its drafter. */
  readonly namesRefusal: boolean;
  /** The drafter has read that reason. */
  readonly heardBefore: boolean;
}

export type AfterPlanDraft = "reviewed" | "repeated" | "again" | "unusable";

export const afterPlanDraft = ({ covered, sentBack, namesRefusal, heardBefore }: PlanDraft): AfterPlanDraft =>
  decide("plan_draft", [covered, sentBack, namesRefusal, heardBefore]) as AfterPlanDraft;

export interface SectionDraft {
  /** No rule that blocks refuses it. */
  readonly passes: boolean;
  /** The run measures how many attempts are worth it, and so counts them. The server starts no such run. */
  readonly calibrated: boolean;
  /** Fewer attempts were made than such a run allows. */
  readonly attemptLeft: boolean;
  /** The round of its violations is sent for repair. */
  readonly progress: boolean;
}

export type AfterSectionDraft = "passed" | "again" | "failed";

export const afterSectionDraft = ({ passes, calibrated, attemptLeft, progress }: SectionDraft): AfterSectionDraft =>
  decide("section_draft", [passes, calibrated, attemptLeft, progress]) as AfterSectionDraft;

/** A finding of a review, and one of a review before it. */
export interface TwoFindings {
  /** They name one claim, or one axis of the scope review. */
  readonly sameSubject: boolean;
  readonly earlierCites: boolean;
  readonly laterCites: boolean;
  /** The two cited texts are of one source. */
  readonly sameSource: boolean;
  /** One quote holds the other. */
  readonly oneInOther: boolean;
}

/** Whether the finding is one that came back after its repair. */
export const cameBack = ({ sameSubject, earlierCites, laterCites, sameSource, oneInOther }: TwoFindings): boolean =>
  decide("finding", [sameSubject, earlierCites, laterCites, sameSource, oneInOther]) === "came_back";
