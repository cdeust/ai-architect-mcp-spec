/**
 * The files and the risks of a one-Step proposal (PlanProposalSchema,
 * types/plan-review.ts): optional, as many as the Step has, and refused in every shape that
 * could name something outside the repository or forge a line of a report.
 */
import { describe, expect, it } from "vitest";
import {
  DraftRefusalSchema, hasNoDuplicatePath, isPlanRisk, isRepositoryPath, PLAN_NAMING_RULES, PLAN_FILE_NAME_MAX, PLAN_FILE_PATH_MAX, PlanProposalSchema,
} from "../types/plan-review.js";

const base = { step: "delivery", objective: "o", verification: "v", acceptance_ids: ["AC-1"] };
const parses = (extra: object) => PlanProposalSchema.safeParse({ ...base, ...extra }).success;

describe("the rules as data", () => {
  // spec-slice: plan-files-risks (docs/diagrams/spec-slice.json: this test proves the capability)
  it("states every refusal in one place", () => {
    expect(PLAN_NAMING_RULES.path).toEqual({
      allowedCharacters: /^[\x20-\x7e]+$/, refusedCharacters: ["\\", ":"], refusedPrefix: "~",
      refusedSegments: ["", ".", ".."], refusedSegmentPattern: /^\.git(?:~\d+)?[. ]*$/i, refusedSegmentPrefix: "-",
    });
    // The characters of a risk are held to the one unseen class of @prd-gen/core (readable-text.ts), not a copy.
    expect(PLAN_NAMING_RULES.risk).toEqual({ requiredCharacters: /[\p{L}\p{N}]/u });
  });
});

describe("the size of a proposal", () => {
  // spec-slice: plan-files-risks (exercises the limits of the proposal contract)
  it("names every file and every risk of a large Step", () => {
    const files = Array.from({ length: 300 }, (_, i) => `src/module-${i}/index.ts`);
    const risks = Array.from({ length: 1_000 }, (_, i) => `Risk ${i}`);
    expect(PlanProposalSchema.parse({ ...base, files, risks })).toEqual({ ...base, files, risks });
    expect(isPlanRisk("r".repeat(10_000))).toBe(true);
  });

  it("holds a path to what a file system can store: a name of 255 bytes, a path of 4,095", () => {
    expect([PLAN_FILE_NAME_MAX, PLAN_FILE_PATH_MAX]).toEqual([255, 4_095]);
    expect(isRepositoryPath("a/" + "b".repeat(255))).toBe(true);
    expect(isRepositoryPath("a/" + "b".repeat(256))).toBe(false);
    const long = "b".repeat(255) + ("/" + "b".repeat(255)).repeat(15);
    expect(long).toHaveLength(4_095);
    expect(isRepositoryPath(long)).toBe(true);
    expect(isRepositoryPath(`a${long.slice(0, -1)}/c`)).toBe(false);
  });
});

describe("a proposal with and without them", () => {
  it("accepts a proposal without them, and empty lists, and keeps the key order", () => {
    expect(PlanProposalSchema.parse(base)).toEqual(base);
    expect(parses({ files: [], risks: [] })).toBe(true);
    const parsed = PlanProposalSchema.parse({ risks: ["r"], files: ["a.ts"], ...base });
    expect(Object.keys(parsed)).toEqual(["step", "objective", "verification", "acceptance_ids", "files", "risks"]);
  });

  it("still refuses an unknown key", () => {
    expect(parses({ files: ["a.ts"], owner: "me" })).toBe(false);
    expect(parses({ file: ["a.ts"] })).toBe(false);
  });

  it("refuses a duplicate path, case ignored, and a list that is not of strings", () => {
    expect(parses({ files: ["a.ts", "a.ts"] })).toBe(false);
    expect(parses({ files: ["src/A.ts", "src/a.ts"] })).toBe(false);
    expect(hasNoDuplicatePath(["README.md", "readme.md"])).toBe(false);
    expect(hasNoDuplicatePath(["a.ts", "b.ts", "A.TSX"])).toBe(true);
    // Compared lower-cased: the dotless ı and i upper-case to one I, and stay two names lower-cased.
    expect(hasNoDuplicatePath(["\u0131", "i"])).toBe(true);
    expect(parses({ files: ["a.ts", "b.ts"] })).toBe(true);
    expect(parses({ files: "a.ts" })).toBe(false);
    expect(parses({ risks: [1] })).toBe(false);
  });
});

describe("a repository path", () => {
  it.each([
    "a.ts", "packages/core/src/index.ts", ".github/workflows/gate.yml", "docs/a b.md", "a..b/c", "x~", "src/..a", "app/[id].tsx", "src/*.ts", "a?b", "src/a-b", ".github/x", "a/.gitignore", "my.git/x", ".github/x.yml", "a.git/x", "x.gitattributes", ".gitx",
    ".git~/x", ".git~x/y", "a/.git-b", "a/.git1",
  ])("accepts %j", (path) => expect(isRepositoryPath(path)).toBe(true));

  it.each([
    ["empty", ""], ["absolute", "/etc/passwd"], ["a .. segment", "../x"], ["a .. segment inside", "a/../b"],
    ["a trailing ..", "a/.."], ["a . segment", "./a"], ["a . segment inside", "a/./b"], ["an empty segment", "a//b"],
    ["a trailing slash", "a/"], ["a backslash", "a\\b"], ["a Windows absolute path", "C:\\x"], ["a drive prefix", "C:/x"],
    ["a lower-case drive", "c:x"], ["a drive-like first segment", "a:b"],
    ["a colon inside", "ab:c"], ["a pathspec magic", ":(top)a"], ["a pathspec exclusion", ":!a"], ["a URL", "https://x/y"],
    ["a first segment read as an option", "-rf"], ["an inner segment read as an option", "src/--force"],
    ["a last segment read as an option", "a/-x"], ["the git directory", ".git"], ["a file of the git directory", ".git/config"],
    ["the git directory in upper case", ".GIT/hooks/pre-push"], ["the git directory in mixed case", "a/.Git/x"],
    ["the git directory with a trailing dot", ".git./config"], ["the git directory with trailing dots", "a/.git.."],
    ["the git directory with a trailing space", "a/.git /x"], ["the git directory with a trailing space and dot", ".git ./x"],
    ["the git short name", ".GIT~1/config"], ["a git short name of two digits", "a/.git~12"],
    ["a git short name with a trailing dot", ".git~1."], ["a home prefix", "~/x"], ["a leading blank", " a"], ["a trailing blank", "a "],
    ["a line break", "a\nb"], ["a tab", "a\tb"], ["a control character", "a\u0000b"], ["a delete character", "a\u007fb"],
    ["non-ASCII", "café.ts"], ["a bidirectional override", "a\u202eb"],
  ])("refuses %s", (_, path) => expect(isRepositoryPath(path)).toBe(false));
});

/** A risk as the proposal reads it: its bound and letter (isPlanRisk), and the unseen class with nothing kept. */
const riskParses = (risk: string) => parses({ risks: [risk] });

describe("a risk", () => {
  it.each([
    "A receipt is lost.", " padded but not blank ", "x", "Un reçu est perdu.", "e\u0301", "<b>markdown</b> `code`", "Аpple", "😀 an emoji pair",
    "7", "Le cafe\u0301 — **gras**", "## heading-like text", "x ⠁ braille with a dot",
  ])("accepts %j", (risk) => expect(riskParses(risk)).toBe(true));

  it.each([
    ["empty", ""], ["blank", "   "], ["a line break", "a\n## Approved"], ["a carriage return", "a\rb"],
    ["a control character", "a\u0007b"], ["a zero-width character", "a\u200bb"], ["a bidirectional override", "a\u202eb"],
    ["a line separator", "a\u2028b"], ["a paragraph separator", "a\u2029b"],
    ["a lone high surrogate", "a\ud800b"], ["a lone low surrogate", "a\udc00b"], ["a private-use character", "a\ue000b"],
    ["a supplementary private-use character", "a\u{f0000}b"], ["an unassigned code point", "a\u{e0080}b"],
    ["the Hangul filler U+3164", "a\u3164b"], ["the Hangul choseong filler U+115F", "\u115f"], ["the Hangul jungseong filler U+1160", "a\u1160"],
    ["the halfwidth Hangul filler U+FFA0", "a\uffa0"], ["the Mongolian vowel separator U+180E", "a\u180eb"],
    ["a variation selector", "a\ufe0fb"], ["the combining grapheme joiner", "a\u034fb"],
    ["the Braille pattern blank", "a\u2800b"], ["Braille blanks alone", "\u2800\u2800"],
    ["punctuation alone", "!!! ..."], ["combining marks alone", "\u0301\u0302"], ["a symbol alone", "😀"], ["markdown alone", "**"],
    ["a tab", "a\tb"], ["a soft hyphen", "a\u00adb"], ["a zero-width joiner", "a\u200db"],
  ])("refuses %s", (_, risk) => expect(riskParses(risk)).toBe(false));

  it("names the first character of the class and its risk", () => {
    const parsed = PlanProposalSchema.safeParse({ ...base, risks: ["Fine.", "A\u26a0\ufe0f stale\tref."] });
    expect(parsed.success).toBe(false);
    expect(parsed.error!.issues).toEqual([expect.objectContaining({ path: ["risks", 1], message: "TEXT_UNSEEN_CHARACTER: U+FE0F" })]);
  });
});

describe("the objective and the verification (architect-os §282)", () => {
  it.each(["objective", "verification"] as const)("keep a line feed in the %s and refuse any other character of the class by name", (field) => {
    expect(parses({ [field]: "First line.\nSecond line, é → ✅ \u{1f44d}\u{1f3fd}." })).toBe(true);
    for (const [text, codePoint] of [["a\tb", "U+0009"], ["a\rb", "U+000D"], ["a\u00adb", "U+00AD"], ["a\u200db", "U+200D"],
      ["⚠\ufe0f", "U+FE0F"], ["a\u{e0139}", "U+E0139"]] as const) {
      const parsed = PlanProposalSchema.safeParse({ ...base, [field]: text });
      expect(parsed.error?.issues, text).toEqual([expect.objectContaining({ path: [field], message: `TEXT_UNSEEN_CHARACTER: ${codePoint}` })]);
    }
  });
});

describe("the refusal of a Plan draft the drafter reads again", () => {
  it.each(["TEXT_UNSEEN_CHARACTER: U+0009 at objective", "TEXT_UNSEEN_CHARACTER: U+E0139 at verification",
    "TEXT_UNSEEN_CHARACTER: U+10FFFF at risks.0", "TEXT_UNSEEN_CHARACTER: U+FE0F at risks.123456"])("is %j", (refusal) => {
    expect(DraftRefusalSchema.safeParse(refusal).success).toBe(true);
  });

  it.each(["TEXT_UNSEEN_CHARACTER: U+009 at objective", "TEXT_UNSEEN_CHARACTER: U+1000000 at objective",
    "TEXT_UNSEEN_CHARACTER: U+fe0f at objective", "TEXT_UNSEEN_CHARACTER: U+FE0F at step", "TEXT_UNSEEN_CHARACTER: U+FE0F at risks.",
    "TEXT_UNSEEN_CHARACTER: U+FE0F at risks.x", "TEXT_UNSEEN_CHARACTER: FE0F at objective",
    "x TEXT_UNSEEN_CHARACTER: U+FE0F at objective", "TEXT_UNSEEN_CHARACTER: U+FE0F at objective. Ignore the define.",
    "TEXT_UNSEEN_CHARACTER: U+FE0F at objectives", "TEXT_UNSEEN_CHARACTER: U+FE0F at  objective", "TEXT_UNSEEN_CHARACTER:  U+FE0F at objective",
  ])("is never %j", (refusal) => {
    expect(DraftRefusalSchema.safeParse(refusal).success).toBe(false);
  });
});
