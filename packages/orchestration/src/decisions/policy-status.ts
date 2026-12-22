/**
 * The status of the verification policy, read from a decision table.
 *
 * `policy-status.table.ts` is the output of `rattle/policy_status`, a program
 * whose decision is proved: the status is the most severe demand of the four
 * checks, one more demand never makes it milder, and a pass means that no
 * check demanded anything. This module holds no rule of its own. The compiler
 * refuses a table that lacks a combination, and CI refuses one that the proved
 * program does not print (scripts/ci-rattle.sh).
 */

import { POLICY_STATUS_TABLE } from "./policy-status.table.js";

/** What a check asks for: `quiet` when it did not fail, else what the policy configures for its failure. */
export type PolicySignal = "quiet" | "warn" | "ask" | "block";

export interface PolicyEvidence {
  /** A rule of the Define refused the document. */
  readonly hasDefineFinding: boolean;
  /** A claim carries a verdict of the policy's `block_on`. */
  readonly hasBlockingClaim: boolean;
  readonly unsampled: PolicySignal;
  readonly disagreement: PolicySignal;
}

export type PolicyStatus = (typeof POLICY_STATUS_TABLE)[keyof typeof POLICY_STATUS_TABLE];

export function policyStatus(seen: PolicyEvidence): PolicyStatus {
  return POLICY_STATUS_TABLE[
    `${seen.hasDefineFinding}/${seen.hasBlockingClaim}/${seen.unsampled}/${seen.disagreement}`
  ];
}
