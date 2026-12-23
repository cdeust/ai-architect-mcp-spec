/**
 * How much a run asks of its judges and of its user, read from a table.
 *
 * `work-size.table.ts` is the output of `rattle/work_size`, a program that is
 * proved to print its decisions and nothing else. This module holds no rule
 * of its own: it gives the facts, and the one reader of the proved tables
 * gives the answer. What the decisions come to over any number of claims is
 * proved in `proofs/Claims.antt` (docs/design/proved-limits.md).
 */
import { provedTable } from "@prd-gen/core";
import { WORK_SIZE_TABLE } from "./work-size.table.js";

const { decide } = provedTable("how much a run asks", WORK_SIZE_TABLE);

/** The verdicts that the claims of a document need. */
export interface Panel {
  /** The operator set a cap on verdicts. */
  readonly capped: boolean;
  /** The claims need more verdicts than the cap. */
  readonly exceeds: boolean;
  /** Nobody answers a question of this run. */
  readonly automatic: boolean;
}

/** `asked`: the user says which claims are judged. */
export type Judging = "all" | "refused" | "asked";

export const judging = ({ capped, exceeds, automatic }: Panel): Judging =>
  decide("verdicts", [capped, exceeds, automatic]) as Judging;

/** A claim, and the open invocation of its judge. */
export interface Placement {
  readonly opened: boolean;
  /** The open invocation holds this claim already. */
  readonly holdsClaim: boolean;
  /** With this claim it is within one action. */
  readonly withinAction: boolean;
  /** With this claim it is at most twice as long as with its first claim alone. */
  readonly withinTwice: boolean;
}

export const joinsInvocation = ({ opened, holdsClaim, withinAction, withinTwice }: Placement): boolean =>
  decide("group", [opened, holdsClaim, withinAction, withinTwice]) === "joins";

/** Where the questions about a request stand. */
export interface ClarificationTurn {
  /** The user was asked whether to go on. */
  readonly asked: boolean;
  /** They said that they have said enough. */
  readonly proceeds: boolean;
  /** Fewer questions were answered than such a request needs. */
  readonly belowMinimum: boolean;
}

/** `question` is one more about the request, `ask` whether the user has said enough. */
export type AfterClarification = "proceed" | "question" | "ask";

export const afterClarification = ({ asked, proceeds, belowMinimum }: ClarificationTurn): AfterClarification =>
  decide("clarification", [asked, proceeds, belowMinimum]) as AfterClarification;

/** A step of a run that a benchmark drives. */
export interface TakenStep {
  /** The run stands where it stood before the step. */
  readonly movesNothing: boolean;
  /** The run reached its last action. */
  readonly terminal: boolean;
  /** It is the last step that the caller lets the run take. */
  readonly atCap: boolean;
}

export type Driving = "stopped" | "ended" | "goes_on";

export const afterStep = ({ movesNothing, terminal, atCap }: TakenStep): Driving =>
  decide("drive", [movesNothing, terminal, atCap]) as Driving;
