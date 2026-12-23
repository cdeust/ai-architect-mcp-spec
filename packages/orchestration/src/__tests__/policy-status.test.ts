/**
 * `rattle/policy_status` is proved to print this table and nothing else. That
 * the server finds each status in the right row is checked here, against the
 * policy written a second way.
 */

import { expect, it } from "vitest";
import { policyStatus, type PolicySignal } from "../decisions/policy-status.js";
import { POLICY_STATUS_TABLE } from "../decisions/policy-status.table.js";

const SEVERITY: Record<PolicySignal, number> = { quiet: 0, warn: 0, ask: 1, block: 2 };
const STATUS = ["pass", "needs_attention", "blocked"];
const SIGNALS = Object.keys(SEVERITY) as PolicySignal[];

const evidence = [false, true].flatMap(hasDefineFinding =>
  [false, true].flatMap(hasBlockingClaim =>
    SIGNALS.flatMap(unsampled =>
      SIGNALS.map(disagreement => ({ hasDefineFinding, hasBlockingClaim, unsampled, disagreement })))));

it("holds one row for each combination and no other", () => {
  expect(evidence).toHaveLength(64);
  expect(Object.keys(POLICY_STATUS_TABLE)).toHaveLength(64);
});

it.each(evidence)("gives the most severe demand its status: %o", seen => {
  const demands = [
    seen.hasDefineFinding || seen.hasBlockingClaim ? 2 : 0,
    SEVERITY[seen.unsampled],
    SEVERITY[seen.disagreement],
  ];
  expect(policyStatus(seen)).toBe(STATUS[Math.max(...demands)]);
});
