/**
 * `rattle/verification_policy` is proved to print its decisions, and
 * `proofs/Judges.antt` says what its loops come to. What is checked here is the
 * TypeScript around it: that the constant is the printed text, that each fact
 * goes in the right cell, and that the loops hand each answer on. The policy is
 * written a second way for that.
 */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { JudgeVerdict, Verdict } from "@prd-gen/core";
import {
  answer, blocksOn, hearJudges, policyStatus, select, type PolicyCheck,
} from "../decisions/verification-policy.js";
import { VERIFICATION_POLICY_TABLE } from "../decisions/verification-policy.table.js";

const BOOLEANS = [false, true];

/** Every list of these items, up to this length. */
function lists<Item>(items: readonly Item[], length: number): Item[][] {
  if (length === 0) return [[]];
  const shorter = lists(items, length - 1);
  return [...shorter, ...shorter.filter(list => list.length === length - 1).flatMap(list => items.map(item => [...list, item]))];
}

describe("the table", () => {
  it("is the text that the program printed between the quotes", () => {
    const printed = readFileSync(new URL("../decisions/verification-policy.table.ts", import.meta.url), "utf8");
    const [begins, table, ends, ...more] = printed.split("`");
    expect(begins).toMatch(/^\/\/ .*\nexport const VERIFICATION_POLICY_TABLE = $/);
    expect(table).toBe(VERIFICATION_POLICY_TABLE);
    expect(ends).toBe(";\n");
    expect(more).toEqual([]);
  });

  it("has one line for each combination of each decision, and a title", () => {
    const lines = VERIFICATION_POLICY_TABLE.split("\n");
    const count = (name: string) => lines.filter(line => line.startsWith(`${name}\t`)).length;
    expect([count("status"), count("held"), count("heard")]).toEqual([1 + 2 ** 8, 1 + 2 ** 2, 1 + 2 ** 8]);
    expect(new Set(lines).size).toBe(lines.length);
  });

  it("gives the rest of a line, and an error for a line that it lacks", () => {
    expect(answer("held\t0\t1\t")).toBe("1");
    expect(answer("held\t0\t1\t")).toBe("1");
    expect(() => answer("held\t2\t")).toThrow('the table of the verification policy has no line that begins with "held\t2\t"');
  });
});

describe("policyStatus", () => {
  const demands: PolicyCheck["demand"][] = ["warn", "ask", "block"];
  const checks = BOOLEANS.flatMap(fails => demands.map(demand => ({ fails, demand })));
  const severity = ({ fails, demand }: PolicyCheck) => (fails ? demands.indexOf(demand) : 0);

  it("gives the most severe demand its status", () => {
    for (const hasDefineFinding of BOOLEANS) for (const hasBlockingClaim of BOOLEANS) {
      for (const unsampled of checks) for (const disagreement of checks) {
        const found = hasDefineFinding || hasBlockingClaim ? 2 : 0;
        const most = Math.max(found, severity(unsampled), severity(disagreement));
        expect(policyStatus({ hasDefineFinding, hasBlockingClaim, unsampled, disagreement }))
          .toBe(["pass", "needs_attention", "blocked"][most]);
      }
    }
  });
});

describe("select", () => {
  it("keeps the rows that count, and finds one exactly when there is one", () => {
    for (const rows of lists([1, 2, 3], 4)) {
      const odd = rows.filter(row => row % 2 === 1);
      expect(select(rows, row => row % 2 === 1)).toEqual({ rows: odd, found: odd.length > 0 });
    }
  });

  it("blocks on the verdicts of the list and no other", () => {
    const blockOn: Verdict[] = ["FAIL", "INCONCLUSIVE"];
    expect((["PASS", "FAIL", "INCONCLUSIVE"] as const).map(verdict => blocksOn(blockOn, verdict))).toEqual([false, true, true]);
    expect(blocksOn([], "FAIL")).toBe(false);
  });
});

describe("hearJudges", () => {
  const speakers = [
    { judge: { kind: "rule", name: "rule-tier" } }, { judge: { kind: "rule", name: "rule-tier" }, model: "a" },
    { judge: { kind: "genius", name: "x" } }, { judge: { kind: "genius", name: "x" }, model: "" },
    { judge: { kind: "genius", name: "x" }, model: "a" }, { judge: { kind: "genius", name: "y" }, model: "b" },
  ] as const;
  const saying = (claims: readonly string[]): JudgeVerdict[] => claims.flatMap(claim_id =>
    speakers.flatMap(speaker => (["PASS", "FAIL"] as const).map(verdict =>
      ({ ...speaker, claim_id, verdict, rationale: "canned", caveats: [], confidence: 0.8 }))));

  /** Two models gave different verdicts: said of each pair, as `ModelsDiffer` in `specs/Lib.antt` says it. */
  function secondWay(verdicts: readonly JudgeVerdict[]) {
    const claims = [...new Set(verdicts.map(it => it.claim_id))];
    const ofJudges = verdicts.filter(it => it.judge.kind !== "rule");
    const ofModels = ofJudges.filter(it => it.model);
    const rows = claims.filter(claim => ofModels.some(one => one.claim_id === claim && ofModels.some(other =>
      other.claim_id === claim && one.model !== other.model && one.verdict !== other.verdict)));
    return {
      judged: claims.filter(claim => ofJudges.some(it => it.claim_id === claim)).length,
      disagreements: { rows, found: rows.length > 0 },
    };
  }

  it.each([
    { claims: ["FR-001"], length: 4 },
    { claims: ["FR-001", "FR-002"], length: 3 },
  ])("finds two models with different verdicts in every list of up to $length verdicts on $claims", ({ claims, length }) => {
    const wrong = lists(saying(claims), length).filter(verdicts =>
      JSON.stringify(hearJudges(verdicts)) !== JSON.stringify(secondWay(verdicts)));
    expect(wrong).toEqual([]);
  });
});
