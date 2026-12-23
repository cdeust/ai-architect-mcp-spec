import type {
  HardOutputRuleViolation,
  SectionType,
} from "@prd-gen/core";
import { makeViolation } from "./helpers.js";
import { linesOutsideFences } from "./fenced-blocks.js";

/** A line is a table row when its first non-indent character is `|`. */
const TABLE_ROW_START = /^[ \t]*\|/;
/** A cell names the SP column. Horizontal space only — a cell cannot wrap. */
const SP_CELL = /Story[ \t]*Points?/i;

/** A cell of a table as it reads, without its emphasis and its outer space. */
const plainCell = (cell = "") => cell.replace(/[*_]/g, "").trim();
/** A cell that holds an amount of story points: `5`, `5 SP`, `3-5`, `~8 points`. */
const POINTS = /^~?\d+(?:\.\d+)?(?:[ \t]*[-–][ \t]*\d+(?:\.\d+)?)?[ \t]*(?:SPs?|pts?|points?)?$/i;

/**
 * Whether the row at `index` heads a column of story points by the unit alone.
 * `SP` also abbreviates other words (the service provider of SAML), and no
 * neighbour of the cell tells them apart: a requirements table may call its
 * first column `FR ID`, and a SAML table may have an `ID`. The values do: a
 * column of points holds amounts, a column of service providers holds names.
 * The rows are read up to the next separator, so a document is read once.
 */
function headsPoints(lines: readonly string[], index: number, cells: readonly string[]): boolean {
  if (!TABLE_SEPARATOR.test(lines[index + 1] ?? "")) return false;
  const columns = [...cells.keys()].filter((at) => /^SPs?$/i.test(plainCell(cells[at])));
  if (columns.length === 0) return false;
  for (let row = index + 2; TABLE_ROW_START.test(lines[row] ?? "") && !TABLE_SEPARATOR.test(lines[row]); row++) {
    const values = lines[row].split("|");
    if (columns.some((at) => POINTS.test(plainCell(values[at])))) return true;
  }
  return false;
}

// Rule 8: SP Not In FR Table
export function checkSPNotInFRTable(
  content: string,
  sectionType: SectionType,
): HardOutputRuleViolation[] {
  // Was one regex: `^\s*\|(?:[^|]*\|)*[^|]*(?:Story\s*Points?)[^|]*\|`.
  //
  // It was quadratic (js/polynomial-redos). On a single row whose cell holds
  // many near-misses of the literal, `[^|]*(?:Story\s*Points?)` offers a
  // candidate at each one and the trailing `[^|]*\|` rescans to end-of-input
  // for every candidate. Measured 3.94x, 3.99x, 4.02x per doubling
  // (41 ms at 22 KB, 2.6 s at 176 KB) — textbook O(n²).
  //
  // No line-scoped regex fixes it: the rescan is WITHIN one row, so narrowing
  // the classes to `[^|\n]` still measured 3.86x–4.07x per doubling. The
  // rescan has to go, which means the cell boundary must be found once rather
  // than re-derived per candidate — hence the split, exactly the restructure
  // `checkUnevenSPDistribution` below already carries for the same reason.
  //
  // BEHAVIOUR CHANGE, deliberate — the old pattern was never row-scoped:
  // `\s` and `[^|]` both match `\n`, so the greedy cell loop ran to the LAST
  // SP cell in the whole section and reported ONE violation spanning every
  // row in between (an offendingContent of "| ID | Story Points |\n|---|---|\n
  // | FR-001 | Login | 5 |\n\n## Roadmap\n\n| Sprint | Story Points |" for a
  // two-table document). Two offending rows now yield two violations, each
  // carrying its own row as evidence. Pinned by the tests in
  // __tests__/regex-hardening.test.ts, which fail on the pre-fix code.
  const violations: HardOutputRuleViolation[] = [];
  const lines = content.split(/\r?\n/);
  for (const [index, line] of lines.entries()) {
    if (!TABLE_ROW_START.test(line)) continue;
    const cells = line.split("|");
    if (!cells.some((cell) => SP_CELL.test(cell)) && !headsPoints(lines, index, cells)) continue;
    violations.push(
      makeViolation(
        "sp_not_in_fr_table",
        sectionType,
        "FR table contains Story Points column — SP belongs only in Implementation Roadmap",
        line,
      ),
    );
  }
  return violations;
}

// Rule 9: Uneven SP Distribution
export function checkUnevenSPDistribution(
  content: string,
  sectionType: SectionType,
): HardOutputRuleViolation[] {
  // Matched per LINE rather than across the whole document. The previous
  // single regex used `\d+[^|]*?\|`, where the digit run and the lazy any-run
  // compete for the same characters — polynomial backtracking on a row of many
  // digits (js/polynomial-redos). Since a sprint and its SP always live in one
  // table row, scanning line by line is both linear and closer to the rule's
  // actual meaning.
  //
  // Semantics preserved exactly: a line still has to name sprint/iteration
  // FOLLOWED BY A NUMBER (so "Sprint planning | 5 SP" is not a sprint row),
  // and the SP cell is still `| <digits> SP|story points`.
  const sprintLabel = /(?:sprint|iteration)\s*\d+/i;
  const spCell = /\|\s*(\d+)\s*(?:SP|story\s*points?)/i;

  const spValues: number[] = [];
  for (const line of content.split("\n")) {
    if (!sprintLabel.test(line)) continue;
    const match = spCell.exec(line);
    if (!match) continue;
    const val = parseInt(match[1], 10);
    if (!isNaN(val)) spValues.push(val);
  }

  if (spValues.length < 3) return [];

  const allSame = new Set(spValues).size === 1;
  if (allSame) {
    return [
      makeViolation(
        "uneven_sp_distribution",
        sectionType,
        `All ${spValues.length} sprints have identical SP (${spValues[0]}) — real projects have uneven complexity`,
        `Sprint SP values: ${spValues.map(String).join(", ")}`,
      ),
    ];
  }

  return [];
}

/**
 * Every run of digits in a table cell.
 *
 * Module scope is safe ONLY because the sole consumer is `matchAll`, which
 * per spec clones the regex before iterating and so never advances this
 * object's `lastIndex`. The row-matching patterns below are deliberately NOT
 * hoisted: they are driven by `.exec` in a loop, which does mutate
 * `lastIndex`, so each call must get a fresh object.
 */
const NUMBER_PATTERN = /(\d+)/g;

/**
 * The SP value a table row contributes = the LAST number in its cell text
 * (earlier numbers are sprint indices, dates, or ID fragments; the estimate
 * is conventionally the rightmost numeric column).
 *
 * Precondition: `cellsText` is the captured cell run of one table row.
 * Postcondition: returns that trailing number, or null when the row carries
 *   no digits at all (caller skips such rows).
 */
function trailingNumberIn(cellsText: string): number | null {
  const numbers = [...cellsText.matchAll(NUMBER_PATTERN)].map((m) =>
    parseInt(m[1], 10),
  );
  return numbers.length > 0 ? numbers[numbers.length - 1] : null;
}

/**
 * One character of `\s` that does not end a line: `\s` minus `\n`, `\r`,
 * U+2028 and U+2029, the line terminators of the `m` flag. A loop over it
 * cannot cross a line, so a row pattern anchored with `^` stays linear on a
 * run of blank lines.
 */
const INLINE_SPACE = "[^\\S\\n\\r\\u2028\\u2029]";

/**
 * The end of a total label: no letter, mark, digit or underscore after it, in
 * any script, and no hyphen or apostrophe that joins it to a letter. `\b` is
 * ASCII only and stops at any non-word character: it ended `Sum` inside
 * `Sum-up` and `Total` before an accented letter (`Totalé`), but not inside
 * `Totalité`, since it does not cut between `l` and `i` (review of #250).
 */
const LABEL_END = "(?![\\p{L}\\p{M}\\p{N}_]|['\u2019-]\\p{L})";

/**
 * A story-point unit after a total label (`Total SP`, `Total SPs`,
 * `Total story points`, `Total story-points`, `Total storypoints`).
 * Issue #118: the unit took a space between `story` and `points` only, so
 * `| Total story-points | 5 |` was summed as a story; then it took neither a
 * plural `SPs` nor `storypoints` written as one word (review of #270).
 * The separator loop is followed by the literal `points`, so a run of spaces
 * is split one way only.
 */
const SP_UNIT = `(?:SPs?|pts|story(?:${INLINE_SPACE}+|-)?points?|points?)${LABEL_END}`;

/**
 * The first cell of a total row, up to its closing pipe: Total, Totals, Sum,
 * Grand Total or Grand Totals, in optional bold, at the end of a word, then
 * optionally a story-point unit, then either the closing pipe or text that
 * starts with a character that is neither a letter, a space, `*` nor `_`
 * (`Total:`, `**Total SP**`, `Total (committed)`), or, after a space, with
 * one to three emphasis markers (`*` or `_`) then such a character
 * (`Total *(committed)*`, `**Total** *(all)*`, `Total ***(all)***`,
 * `Total _(all)_`). After a unit, the text may also start with a letter
 * (`Total SP delivered`). A first cell where a word follows the label with
 * no unit between (`| Totals carried |`, review of #242) or where the label
 * is part of a longer word (`| Summary task |`, `| Sum-up task |`,
 * `| Totalité |`) is a data row.
 *
 * The total row and the lookahead of the data row share this one definition.
 * In #250 the cell was the label alone, so a cell that starts with a label
 * then goes on (`**Total SP**`, `Total:`, `Total (committed)`) was summed as
 * a story: beside `| **Grand Total** | 22 |` a right total was reported as
 * `sum to 44` (review of #250). Before #250 the lookahead skipped such a row
 * and the total row did not read it.
 *
 * The bold that closes the label (`**Totals**`) or the unit (`Total **SP**`)
 * is read on its own, then the label end applies again, and the rest of the
 * cell cannot start with `*` right after it. In #254 the closing `**` was the punctuation
 * that starts the rest, so `| **Totals** carried | 7 |` and
 * `| **Sum**-up task | 2 |` were read as totals while `Totals carried` and
 * `Sum-up task` are data (Codex review of #254). Each bold loop takes at
 * most two stars, so backtracking over them is bounded by a constant.
 *
 * An italic rest (`*(committed)*`) starts the rest only after a space, and
 * only when its stars are followed by neither a letter, a space, `*`, `_`
 * nor a pipe.
 * In #255 the rest refused `*` everywhere, so `| Total *(committed)* | 22 |`
 * and `| **Total** *(all)* | 22 |` were summed as stories and a right total
 * of 22 was reported as `sum to 44` again (review of #255). The space before
 * the stars keeps `| **Sum**-up task |` a data row: with no space there, the
 * stars are the closing bold, and `-up` then joins the label to a word. An
 * italic word (`| Total *carried* |`) is a data row, as `Totals carried` is.
 *
 * The emphasis run takes up to three markers, `*` or `_`. In #256 it took one
 * or two `*`, so the bold-italic `| Total ***(all)*** | 22 |` was summed as a
 * story and a right total of 22 was reported as `sum to 44` again; and `_`
 * could start the rest, so `| Total _carried_ | 4 |` was read as a total and
 * left out of the sum, while `Total *carried*` is data (review of #256).
 * So a marker followed by a space or a pipe (`Total _`, `Total ____`), a run
 * of four (`Total ____(all)____`) and markers right after the closing bold
 * (`**Total**_(all)_`) start no rest: those cells are data rows, `_` as `*`
 * (reviews of #257 and #258).
 * Either of two guards keeps the scan linear: the rest cannot start with `*`
 * or `_` (`CELL_REST_START`), so the marker loop and the rest of the cell do
 * not overlap; and the loop takes at most three markers, so a run is split in
 * a bounded number of ways. The start guard has one part per marker, and each
 * part guards the run of its own marker. Measured on the emphasis case of
 * `regex-hardening.perf.ts`, every input (the #118 follow-up entries of
 * CHANGELOG.md say which trials measured which mutation): with the loop
 * bounded, every input stays under the ceiling of 3 whatever may start the
 * rest (2.47 at most); with the loop unbounded (`[*_]+`), every input stays
 * under it while neither marker may start the rest; the `*` run fails when
 * only `*` may (3.80 to 4.59 per doubling), the `_` run when only `_` may
 * (3.94 to 4.74), and both runs when both may (3.42 to 4.77 and 3.87 to
 * 4.58).
 *
 * The space loop after the label is the only one before the rest of the cell,
 * which starts with a character that is not a space: a run of spaces is split
 * one way only. The rest (`[^|…]*`) cannot hold a pipe or a line terminator.
 */
/*
 * Issue #118: a unit names the cell a story-point total, so after a unit the
 * rest may also start with a letter (`| Total SP delivered | 5 |`); with the
 * rest of a bare label, such a cell was summed as a story. Without a unit, a
 * word after the label is still data (`Totals carried`). The two rests after
 * a unit start with a letter and with a character that is not one, so one of
 * them at most is tried at a position, and the rest without a unit is the
 * other branch of the same group: the scan stays linear.
 *
 * A subtotal row (`| Subtotal | 3 |`, `| **Sub-total SP** | 3 |`,
 * `| Sub total | 3 |`) has the same cell with `Subtotal`, `Sub-total` or
 * `Sub total` as its label (the spaced form was summed as a story before the
 * review of #270). It is neither a
 * story nor a total: summed as a story, it doubled its stories; compared
 * with the whole table, a right subtotal of one epic would read as wrong.
 */
const BOLD_CLOSE = `\\*{0,2}${LABEL_END}`;
const CELL_REST_START = "[^|*_\\s\\p{L}]";
const CELL_REST = `(?:${CELL_REST_START}|(?<=${INLINE_SPACE})[*_]{1,3}${CELL_REST_START})[^|\\n\\r\\u2028\\u2029]*`;
const UNIT_REST = `\\p{L}[^|\\n\\r\\u2028\\u2029]*`;
const totalCell = (label: string): string =>
  `(?:\\*{0,2})(?:${label})${LABEL_END}${BOLD_CLOSE}${INLINE_SPACE}*` +
  `(?:\\*{0,2}${SP_UNIT}${BOLD_CLOSE}${INLINE_SPACE}*(?:${UNIT_REST}|${CELL_REST})?|${CELL_REST})?\\|`;
const TOTAL_CELL = totalCell(`Totals?|Sum|Grand${INLINE_SPACE}+Totals?`);
const SUBTOTAL_CELL = totalCell(`Sub(?:-|${INLINE_SPACE}+)?totals?`);

/**
 * A separator row (`|---|---|`, `| :--- | ---: |`): every cell holds only
 * hyphens, with an optional colon at each end; the last pipe may be left out,
 * and spaces may follow it.
 * A first cell that only starts with a hyphen (`| -STORY-3 | 4 |`) is a data
 * row (review of #250: a lookahead on `-` alone skipped it from the sum).
 *
 * Issue #118: the lookahead read the first cell alone, so a data row whose
 * first cell is a placeholder hyphen (`| - | 3 |`, a story without an id) was
 * skipped as a separator and its 3 left out of the sum. The whole row is read
 * now: a row is a separator only when no cell holds anything but hyphens and
 * colons. Each cell ends at its pipe, so the cells of a row are split one way
 * only. So a row is a total, a separator or a data row.
 */
const SEPARATOR_CELL = `${INLINE_SPACE}*:?-+:?${INLINE_SPACE}*`;
const SEPARATOR_ROW = `(?:${SEPARATOR_CELL}\\|)+(?:${SEPARATOR_CELL}|${INLINE_SPACE}*)$`;
/** The same row, read on its own. */
const TABLE_SEPARATOR = new RegExp(`^${INLINE_SPACE}*\\|${SEPARATOR_ROW}`);

/**
 * The table rows of `checkSPArithmetic`, as sources: each call builds its own
 * objects (see `NUMBER_PATTERN`).
 *
 * Inline space only around the leading pipe. With the `m` flag, `^\s*` let
 * `\s` run across newlines: each line start of a run of n blank lines rescanned
 * the rest of the run before failing, an O(n²) scan (measured 20, 88 and
 * 362 ms at 5k, 10k and 20k blank lines; review of #231). `INLINE_SPACE` is
 * `\s` without the line terminators, so a row indented with a tab, a no-break
 * space, `\f` or `\v` is read as it was with `\s*`.
 *
 * The data row has no space loop between its pipe and its first cell: the
 * cell starts at the pipe and reads the spaces itself. With a `[ \t]*` there,
 * both loops matched a run of spaces, so a `|` followed by n spaces and no
 * closing pipe split the run in O(n²) ways before failing (50, 206 and 856 ms
 * at 5k, 10k and 20k spaces; review of #232). The lookahead keeps its own
 * space loop, so a separator or a total row is still skipped whatever the
 * space after its pipe; the first cell is not read (only the cells after it
 * carry the estimate).
 *
 * The first cell holds neither a pipe nor a line terminator (`\n`, `\r`,
 * U+2028, U+2029). With `[^|]+` it crossed the line end, so a row whose first
 * cell has no closing pipe (`|` alone, or `| draft`) read the next line as the
 * rest of its row, and the lookahead, which looks only after that pipe, did
 * not skip the next line when it was a total (review of #234). The other
 * loops of both rows are `.`, `INLINE_SPACE` or the `\*{0,2}` of the bold
 * markers, none of which matches a line terminator, so neither row pattern
 * spans two lines (review of #242).
 */
const TOTAL_ROW_SOURCE = `^${INLINE_SPACE}*\\|${INLINE_SPACE}*${TOTAL_CELL}(.+)\\|`;
const DATA_ROW_SOURCE = `^${INLINE_SPACE}*\\|(?!${SEPARATOR_ROW}|${INLINE_SPACE}*${TOTAL_CELL}|${INLINE_SPACE}*${SUBTOTAL_CELL})([^|\\n\\r\\u2028\\u2029]+)\\|(.+)\\|`;

// Rule 1: SP Arithmetic
export function checkSPArithmetic(
  content: string,
  sectionType: SectionType,
): HardOutputRuleViolation[] {
  // Fresh objects per call: `.exec` in a loop advances `lastIndex`.
  const totalRowPattern = new RegExp(TOTAL_ROW_SOURCE, "gimu");
  const dataRowPattern = new RegExp(DATA_ROW_SOURCE, "gimu");

  // Collect individual SP values from data rows
  const individualSPs: number[] = [];
  let dataMatch: RegExpExecArray | null;
  while ((dataMatch = dataRowPattern.exec(content)) !== null) {
    const rowSP = trailingNumberIn(dataMatch[2]);
    if (rowSP !== null) {
      individualSPs.push(rowSP);
    }
  }

  // Check total rows
  const violations: HardOutputRuleViolation[] = [];
  let totalMatch: RegExpExecArray | null;
  while ((totalMatch = totalRowPattern.exec(content)) !== null) {
    const totalValue = trailingNumberIn(totalMatch[1]);
    if (totalValue === null) continue;

    const computedSum = individualSPs.reduce((sum, v) => sum + v, 0);

    if (computedSum > 0 && computedSum !== totalValue) {
      violations.push(
        makeViolation(
          "sp_arithmetic",
          sectionType,
          `SP total row shows ${totalValue} but individual rows sum to ${computedSum}`,
          `Total: ${totalValue}, Computed: ${computedSum}`,
        ),
      );
    }
  }

  return violations;
}

/** A list item: its indentation, then a bullet or an ordinal, then a space. */
const LIST_ITEM = /^([ \t]*)(?:[-*+]|\d{1,9}[.)])[ \t]+/;
/**
 * A total line: an optional bullet or ordinal, optional emphasis, then Total,
 * Sum, Subtotal or Grand Total as the first word, singular or plural
 * (`Totals`, `Sub totals`, `Subtotals`), as `TOTAL_CELL` and `SUBTOTAL_CELL`
 * read a table label (review of #273: `- Subtotals: 3 SP` was summed as a
 * story, so a right total read as wrong).
 *
 * Linear: each run of spaces can be matched by one loop only. The bullet
 * group ends with its own `[ \t]+` and the emphasis group with its own
 * `[ \t]*`, and both groups start with a non-space character, so no two
 * whitespace loops are ever adjacent; the run between `Sub` and `total`
 * (`Sub total`, as the table rule reads it since #271) lies between two
 * letters. The first version wrote
 * `[*_]{0,2}[ \t]*` after the bullet group: with both groups empty, two
 * loops split a run of n spaces in O(n²) ways when the match failed
 * (measured 13 ms, 55 ms, 269 ms at 5k, 10k, 20k spaces; review of #228).
 */
const PROSE_TOTAL_START =
  /^[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)?(?:[*_]{1,2}[ \t]*)?(?:grand[ \t]+|sub(?:-|[ \t]+)?)?(?:totals?|sum)\b/i;
/**
 * A story-point amount with its unit. The number is at most nine digits and
 * one decimal part, so `Number()` is exact; the unit is required, so a total
 * of stories or of days is not read as points. The unit is spelled as the
 * table rule spells it (`SP_UNIT`, #271): `SP`, `SPs`, `story points`,
 * `story-points` or `storypoints`, singular or plural (review of #271: a
 * `Total: 5 SPs` line had no amount the prose rule could read). A bare
 * `points` or `pts` is left out here: a table label names its column, but a
 * story line can count other points (`3 points of failure`), which would be
 * summed.
 */
const SP_AMOUNT = /(?<![\d.])(\d{1,9}(?:\.\d{1,3})?)[ \t]*(?:SPs?|story(?:[ \t]+|-)?points?)\b/gi;
/** Emphasis markers, removed before an amount is read (`**1** SP`). */
const EMPHASIS = /[*_]/g;

/**
 * The first or last story-point amount on a line, or null when it names none.
 * A story states its estimate last (`- STORY-1: … (3 SP stretch) — 2 SP`); a
 * total states its own amount first (`Total: 3 SP of 5 SP capacity`; review
 * of #228: the last amount read that total as 5).
 */
function spAmount(line: string, which: "first" | "last"): number | null {
  const amounts = [...line.replace(EMPHASIS, "").matchAll(SP_AMOUNT)];
  if (amounts.length === 0) return null;
  return Number(amounts[which === "first" ? 0 : amounts.length - 1]![1]);
}

/** Equal to the precision `SP_AMOUNT` reads (three decimals). */
const sameAmount = (a: number, b: number): boolean => Math.abs(a - b) < 1e-6;

/** A list item of the story list: its indentation and its amount, if any. */
type StoryItem = { readonly indent: number; readonly amount: number | null };

/** The total lines of a section, each with the list it closes. */
interface TotalLine {
  readonly amount: number;
  readonly items: readonly StoryItem[];
}

/**
 * Split a section into its total lines that carry an amount, each paired
 * with the list items between it and the previous total line that carries an
 * amount (or the start of the section). A total line without an amount
 * (`Subtotal: 1 story`) neither closes nor empties the list. Items after the
 * last such total line belong to no total: a `Deferred` list written under
 * the total is not counted in it.
 */
function totalLinesOf(content: string): TotalLine[] {
  const totals: TotalLine[] = [];
  let items: StoryItem[] = [];
  for (const line of linesOutsideFences(content)) {
    if (PROSE_TOTAL_START.test(line)) {
      // A total line without an amount (`Subtotal: 1 story`) closes nothing:
      // the stories above it still belong to the next total (review of #228;
      // emptying the list here made a right total read as wrong).
      const amount = spAmount(line, "first");
      if (amount !== null) {
        totals.push({ amount, items });
        items = [];
      }
      continue;
    }
    const item = LIST_ITEM.exec(line);
    if (item) {
      items.push({ indent: item[1]!.replace(/\t/g, "    ").length, amount: spAmount(line, "last") });
    }
  }
  return totals;
}

/**
 * The sum of the shallowest items of a list, or null when it cannot be read:
 * no item, or an item at that level whose amount is not on its first line.
 */
function topLevelSum(items: readonly StoryItem[]): number | null {
  if (items.length === 0) return null;
  const top = items.reduce((min, i) => Math.min(min, i.indent), Infinity);
  let sum = 0;
  for (const i of items) {
    if (i.indent !== top) continue;
    if (i.amount === null) return null;
    sum += i.amount;
  }
  return sum;
}

/**
 * Prose SP total (#118, seeded defect `wrong_number`): a user-story list whose
 * stated total differs from the sum of its stories.
 *
 * The one line that starts with Total, Sum, Subtotal or Grand Total and
 * carries an amount (`Total: 5 SP`) is compared with the list items above
 * it (`- STORY-1: … — 2 SP`). Only the shallowest items are summed, so a story
 * broken into indented tasks counts once. A table row starts with a pipe, so
 * no pattern here reads it: rows are left to `checkSPArithmetic`. Fenced
 * blocks are skipped.
 *
 * Nothing is reported, rather than a guess, when the text does not say what
 * the total covers: several total lines (subtotals per epic), or a story of
 * the list whose amount is not on its first line.
 */
export function checkProseSPTotal(
  content: string,
  sectionType: SectionType,
): HardOutputRuleViolation[] {
  const totals = totalLinesOf(content);
  if (totals.length !== 1) return [];
  const { amount: stated, items } = totals[0]!;
  const sum = topLevelSum(items);
  if (sum === null || sameAmount(sum, stated)) return [];
  const shown = Number(sum.toFixed(3));
  return [
    makeViolation(
      "sp_arithmetic",
      sectionType,
      `SP total line shows ${stated} but the stories sum to ${shown}`,
      `Total: ${stated}, Computed: ${shown}`,
    ),
  ];
}

/**
 * Document-Level SP Arithmetic: what no section reads for itself, the prose
 * total of a story list.
 *
 * The total row of a table is read by the pass of its own section (timeline,
 * deployment), beside the rows it closes. It was read here a second time over
 * the requirements, deployment and timeline tables joined, so the `1` of a
 * `P1` or of a `10 minutes` rollout step counted in the total of the
 * timeline: 13 over phases of 8 and 5 "summed to 14", and writing 14 broke
 * the rule of the section (review 1 of #510).
 */
export function checkDocumentSPArithmetic(
  sections: ReadonlyArray<{ type: SectionType; content: string }>,
): HardOutputRuleViolation[] {
  return sections
    .filter(({ type }) => type === "user_stories")
    .flatMap(({ type, content }) => checkProseSPTotal(content, type));
}
