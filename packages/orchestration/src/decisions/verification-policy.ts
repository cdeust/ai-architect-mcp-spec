/**
 * The decisions of the verification policy, read from a table.
 *
 * `verification-policy.table.ts` is the output of `rattle/verification_policy`,
 * a program that is proved to print its decisions and nothing else. This module
 * holds no rule of its own. It gives the cells of a line and takes the rest of
 * that line as the answer, which is the reading that `reads_back` proves right.
 * What the two loops come to over any number of verdicts is proved in
 * `proofs/Search.antt` and `proofs/Judges.antt`
 * (docs/design/proved-verification-policy.md).
 */

import type { JudgeVerdict, Verdict } from "@prd-gen/core";
import { VERIFICATION_POLICY_TABLE } from "./verification-policy.table.js";

export type PolicyStatus = "pass" | "needs_attention" | "blocked";

/** A check of coverage or of agreement, and what the policy asks for when it fails. */
export interface PolicyCheck {
  readonly fails: boolean;
  readonly demand: "warn" | "ask" | "block";
}

export interface PolicyEvidence {
  /** A rule of the Define refused the document. */
  readonly hasDefineFinding: boolean;
  /** A claim carries a verdict of the policy's `block_on`. */
  readonly hasBlockingClaim: boolean;
  /** Too few of the claims were judged. */
  readonly unsampled: PolicyCheck;
  /** Two models gave different verdicts on a claim. */
  readonly disagreement: PolicyCheck;
}

const LINES = VERIFICATION_POLICY_TABLE.split("\n");
const answers = new Map<string, string>();

/** What follows `beginning` on the first line that begins with it. There is no default answer. */
export function answer(beginning: string): string {
  const rest = answers.get(beginning) ?? lookUp(beginning);
  answers.set(beginning, rest);
  return rest;
}

function lookUp(beginning: string): string {
  const line = LINES.find(text => text.startsWith(beginning));
  if (line === undefined) throw new Error(`the table of the verification policy has no line that begins with "${beginning}"`);
  return line.slice(beginning.length);
}

function cell(holds: boolean): string {
  return holds ? "1\t" : "0\t";
}

function checkCells({ fails, demand }: PolicyCheck): string {
  return cell(fails) + cell(demand === "ask") + cell(demand === "block");
}

export function policyStatus(seen: PolicyEvidence): PolicyStatus {
  const facts = cell(seen.hasDefineFinding) + cell(seen.hasBlockingClaim);
  // The program prints no other answer: `status_name` has these three.
  return answer(`status\t${facts}${checkCells(seen.unsampled)}${checkCells(seen.disagreement)}`) as PolicyStatus;
}

/** The rows that count, and whether there is one. */
export interface Selection<Row> {
  readonly rows: readonly Row[];
  readonly found: boolean;
}

/** Each answer is the first cell of the next step. */
export function select<Row>(rows: readonly Row[], counts: (row: Row) => boolean): Selection<Row> {
  const kept: Row[] = [];
  let found = "0";
  for (const row of rows) {
    const isCounted = counts(row);
    found = answer(`held\t${found}\t${cell(isCounted)}`);
    if (isCounted) kept.push(row);
  }
  return { rows: kept, found: found === "1" };
}

/** Whether the policy blocks on this verdict. */
export function blocksOn(blockOn: readonly Verdict[], verdict: Verdict): boolean {
  return select(blockOn, listed => listed === verdict).found;
}

/** What is kept of a claim: the first verdict of a model, and the last answer, the first cells of the next step. */
interface Heard {
  readonly first?: JudgeVerdict;
  readonly soFar: string;
}

const NOTHING_YET: Heard = { soFar: "0\t0\t0\t0" };
/** How an answer begins once a judge gave a verdict, and once a model did. */
const JUDGED = "1";
const OF_A_MODEL = "1\t1";
/** The answer when two models gave different verdicts. */
const DISAGREEMENT = "1\t1\t1\t1";

function listen({ first, soFar }: Heard, it: JudgeVerdict): Heard {
  const compared = first ?? it;
  const cells = cell(it.judge.kind === "rule") + cell(Boolean(it.model)) +
    cell(it.model === compared.model) + cell(it.verdict === compared.verdict);
  const next = answer(`heard\t${soFar}\t${cells}`);
  return { first: first ?? (next.startsWith(OF_A_MODEL) ? it : undefined), soFar: next };
}

export interface JudgedClaims {
  /** How many claims have a verdict of a judge. A rule is no judge: what it checks is never sampled. */
  readonly judged: number;
  /** The claims on which two models gave different verdicts. */
  readonly disagreements: Selection<string>;
}

/** One pass over the verdicts. The claims are in the order of their first verdict. */
export function hearJudges(verdicts: readonly JudgeVerdict[]): JudgedClaims {
  const claims = new Map<string, Heard>();
  for (const it of verdicts) claims.set(it.claim_id, listen(claims.get(it.claim_id) ?? NOTHING_YET, it));
  const heard = [...claims].map(([claim, { soFar }]) => ({ claim, soFar }));
  const apart = select(heard, ({ soFar }) => soFar === DISAGREEMENT);
  return {
    judged: heard.filter(({ soFar }) => soFar.startsWith(JUDGED)).length,
    disagreements: { rows: apart.rows.map(({ claim }) => claim), found: apart.found },
  };
}
