/**
 * What a person cannot read as written: a control, a format character
 * (bidirectional, zero width, the soft hyphen), a lone surrogate, a private use
 * or unassigned code point (as the Unicode of the running Node knows it), a
 * line or paragraph separator, a default-ignorable code point (the fillers
 * U+115F, U+1160, U+3164, U+FFA0, U+034F, the variation selectors U+FE00 to
 * U+FE0F and U+E0100 to U+E01EF, the emoji presentation selector U+FE0F
 * included) and the blank Braille pattern U+2800.
 *
 * The one definition of the class in Spec. It is architect-os's
 * (packages/contracts/src/text.ts, `unseenCharacters`, at 2271b2b0, journal
 * §282), which refuses a Define or a Plan text that holds one: the operator
 * approves what the model that builds the change reads. Spec refuses the same
 * class in the same texts where they are drafted, so it never signs a Define
 * or a Plan that architect-os then refuses. The pattern is the text of
 * `unseen-characters.json` (beside the tests), a file shared with architect-os
 * and pinned by its digest.
 */
import type { z } from "zod";

export const UNSEEN_CHARACTER_CLASS =
  "[\\p{Cc}\\p{Cf}\\p{Cs}\\p{Co}\\p{Cn}\\p{Zl}\\p{Zp}\\p{Default_Ignorable_Code_Point}\\u2800]";

/** The name of a refusal for a character of the class, before its code point. */
export const UNSEEN_CHARACTER_REFUSAL = "TEXT_UNSEEN_CHARACTER";

/**
 * The first character of the class in `text`, the line feed apart in a text
 * of several lines (`lines`). A tab is refused everywhere, as architect-os
 * refuses it (text.ts at 2271b2b0): its layout would show it as its code,
 * which is not the text as written.
 */
export function unseenCharacter(text: string, lines: boolean): string | undefined {
  return [...text.matchAll(new RegExp(UNSEEN_CHARACTER_CLASS, "gu"))]
    .map(([character]) => character)
    .find((character) => !(lines && character === "\n"));
}

/** A code point as Unicode names it: `U+00AD`, `U+E0139`. */
export function codePointName(character: string): string {
  return "U+" + character.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0");
}

/**
 * A text a model wrote, refused when it holds a character of the class (the
 * line feed apart when `lines`), with one issue whose message names the code
 * point: `TEXT_UNSEEN_CHARACTER: U+FE0F`. The issue's path is the field's.
 */
const refusingUnseen = <Schema extends z.ZodType<string>>(schema: Schema, lines: boolean) =>
  schema.superRefine((text, context) => {
    const character = unseenCharacter(text, lines);
    if (character !== undefined) {
      context.addIssue({ code: "custom", message: `${UNSEEN_CHARACTER_REFUSAL}: ${codePointName(character)}` });
    }
  });

/** A text of several lines (a requirement, a criterion, a Plan's objective): its line feeds stay. */
export const readableText = <Schema extends z.ZodType<string>>(schema: Schema) => refusingUnseen(schema, true);

/** A text of one line (the name of a run, a risk): a line feed is refused too. */
export const readableLine = <Schema extends z.ZodType<string>>(schema: Schema) => refusingUnseen(schema, false);

/** Whether `issue` is the refusal of a character of the class (readableText, readableLine). */
export function isUnseenCharacterIssue({ message }: z.core.$ZodIssue): boolean {
  return message.startsWith(UNSEEN_CHARACTER_REFUSAL + ": ");
}

/**
 * The refusal a drafter reads for the first issue of the class among
 * `issues`, by its code point and the path of its field:
 * `TEXT_UNSEEN_CHARACTER: U+FE0F at objective`. Undefined when no issue is of
 * the class.
 */
export function unseenTextRefusal(issues: readonly z.core.$ZodIssue[]): string | undefined {
  const issue = issues.find(isUnseenCharacterIssue);
  return issue && `${issue.message} at ${issue.path.map(String).join(".")}`;
}
