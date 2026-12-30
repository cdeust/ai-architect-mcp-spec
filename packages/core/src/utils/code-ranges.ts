/** Where a Markdown text holds code: its fenced blocks, and the code marks of its prose. */
import { fenceReader } from "./fences.js";

/** The offsets of a piece of code, its marks included; `end` is the first offset after it. */
export interface CodeRange {
  readonly start: number;
  readonly end: number;
}

/**
 * The code marks of a paragraph, from its runs of backticks in order: a run
 * opens a mark that the next run of its length closes, and is a character of
 * the text when none does (CommonMark 0.31.2, 6.1). Linear: the next run of
 * each length is noted once, from the last run to the first.
 */
function codeMarks(runs: readonly CodeRange[]): CodeRange[] {
  const closers = new Map<number, number>();
  const closerOf = runs.map(() => -1);
  for (let at = runs.length - 1; at >= 0; at -= 1) {
    const { start, end } = runs[at]!;
    closerOf[at] = closers.get(end - start) ?? -1;
    closers.set(end - start, at);
  }
  const marks: CodeRange[] = [];
  for (let at = 0; at < runs.length; at += 1) {
    const closer = closerOf[at]!;
    if (closer === -1) continue;
    marks.push({ start: runs[at]!.start, end: runs[closer]!.end });
    at = closer;
  }
  return marks;
}

/** The code of `content`, in order: each line of a fenced block (fenceReader), and each code mark of a paragraph outside one. */
export function codeRanges(content: string): CodeRange[] {
  const place = fenceReader();
  const ranges: CodeRange[] = [];
  let runs: CodeRange[] = [];
  let start = 0;
  const endParagraph = () => {
    ranges.push(...codeMarks(runs));
    runs = [];
  };
  for (const line of content.split("\n")) {
    const outside = place(line) === "outside";
    if (!outside || line.trim() === "") endParagraph();
    if (!outside) ranges.push({ start, end: start + line.length });
    for (const { 0: run, index } of outside ? line.matchAll(/`+/g) : []) {
      runs.push({ start: start + index, end: start + index + run.length });
    }
    start += line.length + 1;
  }
  endParagraph();
  return ranges;
}
