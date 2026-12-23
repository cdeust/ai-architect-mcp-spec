/** When a repair loop goes on (progress.ts), and which findings are one that came back (define-findings.ts). */
import { describe, expect, it } from "vitest";
import { mayRevise, sameFinding } from "../handlers/define-findings.js";
import { operatorAnswers } from "../semantic-review.js";
import { bringsProgress } from "../progress.js";
import type { ReviewFinding } from "../types/state/define-revision.js";
import type { PipelineState } from "../types/state.js";

describe("bringsProgress", () => {
  it.each<[string, string[][], number, boolean]>([
    ["a first round with a finding", [["a"]], 0, true],
    ["a first round of many findings", [Array.from({ length: 100 }, (_, n) => `f${n}`)], 0, true],
    ["a first round with none", [[]], 9, false],
    ["a later round with none", [["a"], []], 9, false],
    ["fewer findings than ever, all of them known", [["a", "b"], ["a"]], 0, true],
    ["as many findings, all of them known", [["a", "b"], ["b", "a"]], 9, false],
    ["fewer than the round before, not than ever", [["a"], ["b", "c", "d"], ["b", "c"]], 9, false],
    ["a new finding beside a known one", [["a"], ["a", "b"]], 1, true],
    ["a finding known from an earlier round, not the last", [["a"], ["b"], ["a"]], 9, false],
    ["a new finding, with no statement to charge it to", [["a"], ["b"]], 0, false],
    ["a second round charged to the second statement", [["a"], ["b"], ["c"]], 2, true],
    ["a second round charged, with one statement", [["a"], ["b"], ["c"]], 1, false],
    ["a round that left fewer, charged to nothing", [["a", "b"], ["a"], ["c"]], 1, true],
  ])("reads %s", (_, rounds, statements, progress) => expect(bringsProgress(rounds, statements)).toBe(progress));

  it("asks for no more repairs than its proof says, whatever the reviewer finds", () => {
    // Each review finds something new, the case that lasts longest: one repair for the first round, and one for each statement.
    for (const statements of [0, 1, 7, 40]) {
      const rounds = [["f0"]];
      while (bringsProgress(rounds, statements)) rounds.push([`f${rounds.length}`]);
      expect(rounds.length - 1).toBe(1 + statements);
    }
  });
});

describe("sameFinding", () => {
  const judged = (subject: string): ReviewFinding => ({ kind: "judged", subject, reason: "r", spans: [] }) as unknown as ReviewFinding;
  const cited = (quote: string, source_id = "request"): ReviewFinding =>
    ({ ...judged("scope"), cited: { source_id, quote } }) as unknown as ReviewFinding;

  it.each<[string, ReviewFinding, ReviewFinding, boolean]>([
    ["one claim", judged("AC-001"), judged("AC-001"), true],
    ["two claims", judged("AC-001"), judged("AC-002"), false],
    ["one text", cited("keep the draft"), cited("keep the draft"), true],
    ["a longer quote of it", cited("keep the draft"), cited("must keep the draft for a day"), true],
    ["a shorter quote of it", cited("must keep the draft for a day"), cited("keep the draft"), true],
    ["a text in other blanks", cited(" keep\n  the draft"), cited("keep the \t draft for a day"), true],
    ["a text in other blanks, first", cited("keep the \t draft for a day"), cited("keep\n  the draft "), true],
    ["words that only join into it", cited("keep the draft"), cited("keepthedraft"), false],
    ["two texts", cited("keep the draft"), cited("drop the draft"), false],
    ["one text of two sources", cited("keep the draft"), cited("keep the draft", "answer-0"), false],
    ["a cited one and one without", cited("keep the draft"), judged("scope"), false],
    ["one without and a cited one", judged("scope"), cited("keep the draft"), false],
  ])("compares %s", (_, earlier, later, same) => expect(sameFinding(earlier, later)).toBe(same));

  it("goes on for something new as often as the first review read a statement, refused ones included", () => {
    const round = (subject: string, frozen: unknown[] = []) => ({ findings: [judged(subject)], frozen });
    const revises = (...rounds: unknown[]) => mayRevise({ define_revision: { rounds } } as unknown as PipelineState);
    expect(revises(round("AC-001"), round("AC-002"))).toBe(true);
    expect(revises(round("AC-001"), round("AC-002"), round("AC-003"))).toBe(false);
    expect(revises(round("AC-001", [{}]), round("AC-002"), round("AC-003"))).toBe(true);
    expect(revises(round("AC-001", [{}]), round("AC-002"), round("AC-001"))).toBe(false);
  });
});

it("gives a reader the operator's answers without the ids of the scope review", () => {
  const state = { clarifications: [{ question: "Which providers?", answer: "Google" }, { question: "Why?", answer: " " }] } as unknown as PipelineState;
  expect(operatorAnswers(state)).toEqual([{ question: "Which providers?", answer: "Google" }]);
});
