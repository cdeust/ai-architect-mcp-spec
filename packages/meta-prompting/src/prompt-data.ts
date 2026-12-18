/**
 * A value given to a model as data, inside a prompt block: one line of JSON
 * that no text of the value can close the block from, or break across lines.
 * "<" is escaped, so no string can write a closing tag; U+2028 and U+2029,
 * which JSON leaves as they are, are escaped too, so a reader that takes
 * them for line ends sees one line. JSON.parse reads the line back to the
 * value unchanged.
 */
export function promptData(value: unknown): string {
  return JSON.stringify(value).replaceAll("<", "\\u003c").replaceAll("\u2028", "\\u2028").replaceAll("\u2029", "\\u2029");
}
