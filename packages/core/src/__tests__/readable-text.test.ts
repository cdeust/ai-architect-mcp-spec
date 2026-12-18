/**
 * The one class of characters a person cannot read as written
 * (readable-text.ts), held to the list of cases shared with architect-os:
 * `fixtures/unseen-characters.json`, copied byte for byte into architect-os's
 * contracts and pinned in each repository by `unseen-characters.sha256`. No
 * check reads the other repository: a change of the class is the same change
 * of both copies and of their record.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  codePointName, isUnseenCharacterIssue, readableLine, readableText, UNSEEN_CHARACTER_CLASS, UNSEEN_CHARACTER_REFUSAL, unseenCharacter, unseenTextRefusal,
} from "../domain/readable-text.js";
import { DefineHandoffV1Schema } from "../domain/define-handoff.js";

const FIXTURES = join(__dirname, "fixtures");
const bytes = readFileSync(join(FIXTURES, "unseen-characters.json"));
const fixture = JSON.parse(bytes.toString("utf8")) as {
  class: string; cases: Array<{ name: string; text: string; lines: string | null; line: string | null }>;
};

describe("the list of cases shared with architect-os", () => {
  it("is the file its record pins, in ASCII", () => {
    expect(`${createHash("sha256").update(bytes).digest("hex")}  unseen-characters.json\n`)
      .toBe(readFileSync(join(FIXTURES, "unseen-characters.sha256"), "utf8"));
    expect([...bytes].every((byte) => byte >= 0x0a && byte < 0x7f)).toBe(true);
  });

  it("states the class as Spec writes it", () => {
    expect(fixture.class).toBe(UNSEEN_CHARACTER_CLASS);
    expect(UNSEEN_CHARACTER_CLASS).toBe("[\\p{Cc}\\p{Cf}\\p{Cs}\\p{Co}\\p{Cn}\\p{Zl}\\p{Zp}\\p{Default_Ignorable_Code_Point}\\u2800]");
  });

  it.each(fixture.cases.map((c) => [c.name, c] as const))("%s", (_, { text, lines, line }) => {
    const named = (character: string | undefined) => character === undefined ? null : codePointName(character);
    expect(named(unseenCharacter(text, true))).toBe(lines);
    expect(named(unseenCharacter(text, false))).toBe(line);
  });

  it("holds both kinds of case", () => {
    expect(fixture.cases.filter(({ line }) => line === null).length).toBeGreaterThanOrEqual(15);
    expect(fixture.cases.filter(({ lines }) => lines !== null).length).toBeGreaterThanOrEqual(40);
  });
});

describe("the refusal", () => {
  it("names a code point as Unicode does", () => {
    expect(["\u00ad", "\ufe0f", "\u{e0139}", "\u{10ffff}", "\u0009"].map(codePointName))
      .toEqual(["U+00AD", "U+FE0F", "U+E0139", "U+10FFFF", "U+0009"]);
  });

  it("is one issue on the field, by its code point, for a text of several lines and one of one line", () => {
    const schema = z.strictObject({ text: readableText(z.string()), name: readableLine(z.string()) });
    expect(schema.safeParse({ text: "one\ntwo", name: "run_x" }).success).toBe(true);
    const refused = schema.safeParse({ text: "a\u200db\u00ad", name: "run\nx" });
    expect(refused.error?.issues).toEqual([
      expect.objectContaining({ code: "custom", path: ["text"], message: `${UNSEEN_CHARACTER_REFUSAL}: U+200D` }),
      expect.objectContaining({ code: "custom", path: ["name"], message: "TEXT_UNSEEN_CHARACTER: U+000A" }),
    ]);
    expect(unseenTextRefusal(refused.error!.issues)).toBe("TEXT_UNSEEN_CHARACTER: U+200D at text");
  });

  it("is told from another issue by its refusal and code point", () => {
    const issue = (message: string) => ({ code: "custom", message, path: [], input: "" }) as z.core.$ZodIssue;
    expect(isUnseenCharacterIssue(issue("TEXT_UNSEEN_CHARACTER: U+00AD"))).toBe(true);
    expect(["TEXT_UNSEEN_CHARACTER", "TEXT_UNSEEN_CHARACTERS: U+00AD", "Too small", " TEXT_UNSEEN_CHARACTER: U+00AD"]
      .map((message) => isUnseenCharacterIssue(issue(message)))).toEqual([false, false, false, false]);
  });

  it("is read only from an issue of the class, by its path", () => {
    const issue = (message: string, path: PropertyKey[]) => ({ code: "custom", message, path, input: "" }) as z.core.$ZodIssue;
    expect(unseenTextRefusal([])).toBeUndefined();
    expect(unseenTextRefusal([issue("Too small", ["risks", 0])])).toBeUndefined();
    expect(unseenTextRefusal([issue("TEXT_UNSEEN_CHARACTER", ["x"])])).toBeUndefined();
    expect(unseenTextRefusal([issue("Too small", ["a"]), issue("TEXT_UNSEEN_CHARACTER: U+0009", ["risks", 3])]))
      .toBe("TEXT_UNSEEN_CHARACTER: U+0009 at risks.3");
  });
});

describe("the Define the class is held to (architect-os §282)", () => {
  const define = {
    version: 1, run_id: "run_readable",
    requirements: [{ id: "FR-1", text: "Keep the commit.\nShow it." }],
    acceptance: [{ id: "AC-1", text: "The commit is kept (FR-1).", requirement_ids: ["FR-1"] }],
  };
  const issues = (change: object) => DefineHandoffV1Schema.safeParse({ ...define, ...change }).error?.issues
    .filter(({ message }) => message.startsWith("TEXT_UNSEEN_CHARACTER")).map(({ path, message }) => `${message} at ${path.join(".")}`);

  it("keeps a line feed in a requirement and a criterion, and refuses the class in each, by its path", () => {
    expect(DefineHandoffV1Schema.safeParse(define).success).toBe(true);
    expect(issues({ requirements: [{ id: "FR-1", text: "Keep\tthe commit." }] })).toEqual(["TEXT_UNSEEN_CHARACTER: U+0009 at requirements.0.text"]);
    expect(issues({ acceptance: [{ ...define.acceptance[0]!, text: "Kept ⚠\ufe0f (FR-1)." }] }))
      .toEqual(["TEXT_UNSEEN_CHARACTER: U+FE0F at acceptance.0.text"]);
  });

  it("holds the name of the run to one line", () => {
    expect(issues({ run_id: "run\nx" })).toEqual(["TEXT_UNSEEN_CHARACTER: U+000A at run_id"]);
    expect(issues({ run_id: "run\u200bx" })).toEqual(["TEXT_UNSEEN_CHARACTER: U+200B at run_id"]);
  });
});
