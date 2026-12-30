/** No number of a picture is typed by hand: each is read where the code holds it, and one that cannot be read is refused by name. */

import { describe, expect, it } from "vitest";
import { numberOf, withFacts } from "./code-facts.mjs";
import { CHANGE_PATH } from "./change-model.mjs";
import { SLICE_PATH, generate, staleViews } from "./spec-diagrams.mjs";
import { STRUCTURE_PATH } from "./structure-model.mjs";
import { HERO_PATH } from "./hero-view.mjs";
import { PAGES } from "./doc-block.mjs";
import { REPO, overlay, source } from "./test-support.mjs";

const repo = { read: (path) => ({ "limits.ts": "export const TRIES = 3;\nexport const SIZE: number = 2 * 1_024;\nconst one = { cap: 1 };\nconst other = { cap: 7 };\n" })[path] };
const TRIES = { path: "limits.ts", symbol: "TRIES" };
const read = (facts, prose) => withFacts({ facts, ...prose }, repo);
const refusals = (facts, prose) => read(facts, prose).errors.map(({ code, where }) => `${code} ${where}`);

describe("a number is read from the text that gives it", () => {
  it("in TypeScript, Python and YAML, as a whole number or a product of them", () => {
    expect(numberOf("export const TRIES = 3;", "TRIES")).toBe(3);
    expect(numberOf("const TRIES: number = 1_000;", "TRIES")).toBe(1000);
    expect(numberOf("PART_BYTES = 512 * 1024\n", "PART_BYTES")).toBe(524288);
    expect(numberOf('  "cap": 3,\n', '"cap"')).toBe(3);
    expect(numberOf("timeout-minutes: 15 # minutes", "timeout-minutes")).toBe(15);
    expect(numberOf("TRIES = 3 // of a model", "TRIES")).toBe(3);
  });

  it("and not when the text gives none, two, a part of another name, or something it does not compute", () => {
    for (const text of ["", "TRIES", "TRIES = LIMIT", "TRIES = 1\nTRIES = 2", "MAX_TRIES = 3", "TRIES_LEFT = 3", "TRIES = 3.5", "TRIES = 3 + 1", "TRIES = 9 / 3", "TRIES = 3 * more"]) {
      expect(numberOf(text, "TRIES"), text).toBeUndefined();
    }
  });
});

describe("a sentence takes its numbers by name", () => {
  it("as a number, as times, as more and as a size, wherever it stands", () => {
    const facts = { tries: TRIES, size: { path: "limits.ts", symbol: "SIZE" }, other: { path: "limits.ts", within: "const other = {", symbol: "cap" }, rows: { list: "drawn.rows" } };
    const prose = { drawn: { rows: ["a", "b"], says: "{tries} tries, {tries:times}, {rows:times}, {rows:more}, {size:KiB}, {other}" }, n: 12, none: null };
    expect(read(facts, prose)).toEqual({
      value: { drawn: { rows: ["a", "b"], says: "3 tries, 3 times, twice, twice more, 2 KiB, 7" }, n: 12, none: null }, errors: [],
    });
    expect(read({ one: { path: "limits.ts", within: "const one = {", symbol: "cap" } }, { says: "{one:times}, {one:more}" }).value).toEqual({ says: "once, once more" });
  });

  it("and is left as it is without any", () => {
    expect(withFacts({ says: "No number, one article, SHA-256, e2e." }, repo)).toEqual({ value: { says: "No number, one article, SHA-256, e2e." }, errors: [] });
  });
});

describe("a number the code does not hold is refused, by name", () => {
  it("a file that is gone, a name it does not give once, a list that is not one", () => {
    const says = { says: "{n}" };
    expect(refusals({ n: { path: "gone.ts", symbol: "TRIES" } }, says)).toEqual(["FACT_FILE_MISSING n: gone.ts"]);
    expect(refusals({ n: { path: "limits.ts", symbol: "RETRIES" } }, says)).toEqual(["FACT_NOT_READ n: limits.ts gives RETRIES no single number"]);
    expect(refusals({ n: { path: "limits.ts", symbol: "cap" } }, says)).toEqual(["FACT_NOT_READ n: limits.ts gives cap no single number"]);
    expect(refusals({ n: { path: "limits.ts", within: "const third = {", symbol: "cap" } }, says)).toEqual(["FACT_NOT_READ n: limits.ts gives cap no single number"]);
    expect(refusals({ n: { list: "gone.rows" } }, says)).toEqual(["FACT_NOT_A_LIST n: gone.rows"]);
  });

  it("a name or a form no fact gives, and a fact no sentence uses", () => {
    expect(refusals({ n: TRIES }, { says: "{n}, {m}" })).toEqual(["FACT_UNKNOWN says: {m}"]);
    expect(refusals({ n: TRIES }, { says: "{n:minutes}" })).toEqual(["FACT_UNKNOWN says: {n:minutes}"]);
    expect(refusals({ n: TRIES }, { says: "none" })).toEqual(["FACT_UNUSED n"]);
    expect(refusals(undefined, { says: "{n}" })).toEqual(["FACT_UNKNOWN says: {n}"]);
  });

  it("a number typed by hand in a sentence, in digits or in words, but not in evidence", () => {
    for (const says of ["3 tries", "Two tries", "twice at most", "{n} of 4", "a dozen"]) {
      expect(refusals({ n: TRIES }, { used: "{n}", says })).toEqual([`FACT_TYPED_BY_HAND says: ${says}`]);
    }
    expect(refusals(undefined, { rows: [["name", "2 parts"]] })).toEqual(["FACT_TYPED_BY_HAND rows[0][1]: 2 parts"]);
    expect(refusals(undefined, { code: [{ path: "a2.ts", symbol: "TRIES = 3" }], example: { says: [["You", "twice"]] } })).toEqual([]);
  });
});

describe("a constant that moves makes the committed pages stale, and one that is gone refuses them", () => {
  const [HOW, WORKS, CHANGES] = [PAGES["spec-structure"], PAGES["spec-slice"], PAGES["spec-change"]];
  // Each number a page states: where the code holds it, the line that gives it, the pages that say it and what they then say.
  const held = [
    ["the repairs of a hosted Define", "packages/orchestration/src/handlers/define-findings.ts", "HOSTED_REVISIONS = 2", "HOSTED_REVISIONS = 5", [HOW, WORKS], "5 times at most"],
    ["the revisions of a Plan", "packages/orchestration/src/types/plan-review.ts", "MAX_PLAN_REVISIONS = 2", "MAX_PLAN_REVISIONS = 1", [HOW], "go back to A, once at most"],
    ["the retries of a judge's reply", "packages/orchestration/src/types/state/verification-plan.ts", "REVIEW_REPLY_RETRIES = 1", "REVIEW_REPLY_RETRIES = 2", [HOW], "asked for twice more"],
    ["the readings of a refused claim", "packages/orchestration/src/types/state/verification-plan.ts", "REFUSAL_READINGS = 3", "REFUSAL_READINGS = 5", [HOW], "at most 5 readings"],
    ["the reviews of a pull request", "scripts/ci_review_runs.py", '"cap": 3,', '"cap": 4,', [CHANGES], "gets 4 reviews, and one more"],
  ];
  it.each(held)("%s", (_name, path, given, moved, stale, says) => {
    const text = REPO.read(path);
    expect(text.split(given)).toHaveLength(2);
    const changed = overlay({ [path]: text.replace(given, moved) });
    const { errors, views } = generate(changed);
    expect(errors).toEqual([]);
    expect(staleViews(changed, views)).toEqual(stale);
    for (const page of stale) expect(views.get(page)).toContain(says);
    const gone = generate(overlay({ [path]: text.replace(given, "") }));
    expect([...new Set(gone.errors.map((error) => error.code))]).toEqual(["FACT_NOT_READ"]);
    expect(gone.views.size).toBe(0);
  });

  it("and a number typed back into a source refuses every view", () => {
    for (const path of [HERO_PATH, SLICE_PATH, STRUCTURE_PATH, CHANGE_PATH]) {
      const typed = { ...source(path), title: "Seven steps" };
      const { errors, views } = generate(overlay({ [path]: JSON.stringify(typed) }));
      expect(errors).toEqual([{ code: "FACT_TYPED_BY_HAND", where: "title: Seven steps" }]);
      expect(views.size).toBe(0);
    }
  });
});
