/** Where a Markdown text holds code: its fenced blocks, and the code marks of its prose. */
import { fenceReader } from "./fences.js";

/** The offsets of a piece of code, its marks included; `end` is the first offset after it. */
export interface CodeRange {
  readonly start: number;
  readonly end: number;
}

/**
 * The code marks of a paragraph, by its offsets in the text: a run of
 * backticks opens a mark that the next run of its length closes, and is a
 * character of the text when none does (CommonMark 0.31.2, 6.1). Linear: the
 * next run of each length is noted once, from the last run to the first.
 */
function* codeMarks(paragraph: string, offset: number): Generator<CodeRange> {
  const runs = Array.from(paragraph.matchAll(/`+/g), ({ 0: { length }, index }) => ({ start: offset + index, length }));
  const nextOfLength = new Map<number, number>();
  const closers = new Map<number, number | undefined>();
  for (let at = runs.length - 1; at >= 0; at -= 1) {
    closers.set(at, nextOfLength.get(runs[at]!.length));
    nextOfLength.set(runs[at]!.length, at);
  }
  let at = 0;
  for (let run = runs[at]; run !== undefined; run = runs[at]) {
    const closer = closers.get(at);
    if (closer !== undefined) {
      yield { start: run.start, end: runs[closer]!.start + run.length };
      at = closer;
    }
    at += 1;
  }
}

function* codeParts(content: string): Generator<CodeRange> {
  const place = fenceReader();
  let start = 0;
  let paragraph = 0;
  for (const line of content.split("\n")) {
    const outside = place(line) === "outside";
    const end = start + line.length;
    if (!outside || line.trim() === "") {
      yield* codeMarks(content.slice(paragraph, start), paragraph);
      paragraph = end;
    }
    if (!outside) yield { start, end };
    start = end + 1;
  }
  yield* codeMarks(content.slice(paragraph), paragraph);
}

/** The code of `content`, in order: each line of a fenced block (fenceReader), and each code mark of a paragraph outside one. */
export const codeRanges = (content: string): CodeRange[] => Array.from(codeParts(content));
