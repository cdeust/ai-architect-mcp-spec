/** Where a Markdown text holds code. */
import { expect, it } from "vitest";
import { codeRanges } from "../utils/code-ranges.js";

const code = (content: string) => codeRanges(content).map(({ start, end }) => content.slice(start, end));

it.each([
  ["no code at all", []], ["", []], ["a `b` c `d`", ["`b`", "`d`"]], ["a `` b ` c `` d", ["`` b ` c ``"]], ["a `` b ` c ` d", ["` c `"]],
  ["one ` stray", []], ["one ` stray\n\nand `b`", ["`b`"]], ["one ` stray\n \t\nand ` another", []], ["wrapped `b\nc` d", ["`b\nc`"]], ["` a `` b ` c", ["` a `` b `"]],
  ["a\n```sql\nb\n\nc `d\n```\ne `f`", ["```sql", "b", "", "c `d", "```", "`f`"]], ["one ` stray\n~~~\nb ` c\n~~~\nand ` another", ["~~~", "b ` c", "~~~"]],
  ["never closed\r\n```\r\nb\r\n", ["```\r", "b\r", ""]], ["`a`\n`b`", ["`a`", "`b`"]],
])("finds the code of %j", (content, found) => expect(code(content)).toEqual(found));
