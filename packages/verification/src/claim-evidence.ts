/**
 * What a judge is shown of a claim: the section or the item that states it, whole.
 *
 * A claim made by a word (a security term, a pattern, a target, a total) is
 * judged on the section that holds the word. A claim that is an item (a
 * requirement, a criterion, a risk, a test) is judged on that item, and never
 * on its neighbour's. No figure cuts either: an action too large stops by name
 * (section-share.ts, orchestration).
 */
import { fenceReader } from "@prd-gen/core";

const HEADING_LEVEL_RE = /^ {0,3}(#{1,6})\s/;

/** The level of the heading each line is, 0 for a line that is none; a `#` of a fenced block is code. */
function headingLevels(lines: readonly string[]): number[] {
  const place = fenceReader();
  return lines.map((line) => (place(line) === "outside" ? HEADING_LEVEL_RE.exec(line)?.[1]!.length ?? 0 : 0));
}

/**
 * The section that holds each line: the last heading before it, or the line
 * itself, through the line before the next heading of its level or above. The
 * whole text for a line no heading precedes. One text per section, however
 * many claims it carries.
 * precondition: the index is that of a line of `lines`.
 */
export function sectionEvidence(lines: readonly string[]): (index: number) => string {
  const levels = headingLevels(lines);
  let heading = 0;
  const headings = levels.map((level, index) => (level === 0 ? heading : (heading = index)));
  const texts = new Map<number, string>();
  return (index) => {
    const start = headings[index]!;
    const known = texts.get(start);
    if (known !== undefined) return known;
    const level = levels[start]!;
    let end = index + 1;
    while (end < lines.length && (levels[end] === 0 || levels[end]! > level)) end += 1;
    const text = lines.slice(start, end).join("\n");
    texts.set(start, text);
    return text;
  };
}

/**
 * The item that starts at each of the lines `starts`: its lines, through the
 * line before the next item or heading. The first item after a heading also
 * has what stands between the two, as the header of its table.
 */
export function itemEvidence(lines: readonly string[], starts: readonly number[]): (start: number) => string {
  const items = new Set(starts);
  const levels = headingLevels(lines);
  const stops = (index: number): boolean => items.has(index) || levels[index] !== 0;
  return (start) => {
    let before = start - 1;
    while (before >= 0 && !stops(before)) before -= 1;
    let end = start + 1;
    while (end < lines.length && !stops(end)) end += 1;
    return lines.slice(items.has(before) ? start : before + 1, end).join("\n");
  };
}

/** The line of `content` that holds each offset, as content.split(/\r?\n/) numbers them. */
export function lineLocator(content: string): (offset: number) => number {
  const breaks = Array.from(content.matchAll(/\n/g), ({ index }) => index);
  return (offset) => {
    let low = 0;
    let high = breaks.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (breaks[middle]! < offset) low = middle + 1;
      else high = middle;
    }
    return low;
  };
}
