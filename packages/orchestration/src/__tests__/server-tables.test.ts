/** The tables of `rattle/server_runs` and `rattle/reply_pages`, and what reads them (docs/design/proved-limits.md). */
import { describe, expect, it, vi } from "vitest";
import { describeReaders, describeTable } from "../../../validation/src/__tests__/decision-tables.js";
import { REPLY_PAGES_TABLE } from "../decisions/reply-pages.table.js";
import { SERVER_RUNS_TABLE } from "../decisions/server-runs.table.js";

type Rule = (...facts: boolean[]) => string;

const start: Rule = (limited, isNumber, hasRoom) => {
  if (limited && !isNumber) return "run_limit_invalid";
  return limited && !hasRoom ? "run_capacity_exceeded" : "starts";
};
const grounding: Rule = (given, planning, reviewed) => {
  if (!given) return "absent";
  if (!planning) return "plan_grounding_requires_step";
  return reviewed ? "plan_define_mismatch" : "read";
};
const memory: Rule = (idle, finished, written) => {
  if (idle && finished) return "dropped";
  return idle && written ? "leaves" : "stays";
};
const file: Rule = (partial, inUse, ended, abandoned) =>
  ((partial ? abandoned : !inUse && (ended || abandoned)) ? "removed" : "kept");

describeTable("the runs of the server", {
  file: new URL("../decisions/server-runs.table.ts", import.meta.url), text: SERVER_RUNS_TABLE,
  decisions: {
    start: { columns: "limited is_number has_room", rule: start },
    grounding: { columns: "given planning reviewed", rule: grounding },
    memory: { columns: "idle finished written", rule: memory },
    file: { columns: "partial in_use ended abandoned", rule: file },
  },
});

describeReaders("the runs of the server", SERVER_RUNS_TABLE, async (text) => {
  vi.resetModules();
  vi.doMock("../decisions/server-runs.table.js", () => ({ SERVER_RUNS_TABLE: text }));
  const module = await import("../decisions/server-runs.js");
  vi.doUnmock("../decisions/server-runs.table.js");
  return {
    start: { facts: 3, expected: start, read: ([limited, isNumber, hasRoom]) =>
      module.admission({ limited: limited!, isNumber: isNumber!, hasRoom: hasRoom! }) },
    grounding: { facts: 3, expected: grounding, read: ([given, planning, reviewed]) =>
      module.observations({ given: given!, planning: planning!, reviewed: reviewed! }) },
    memory: { facts: 3, expected: memory, read: ([idle, finished, written]) =>
      module.holding({ idle: idle!, finished: finished!, written: written! }) },
    file: { facts: 4, expected: (...facts) => file(...facts) === "removed", read: ([partial, inUse, ended, abandoned]) =>
      module.isRemoved({ partial: partial!, inUse: inUse!, ended: ended!, abandoned: abandoned! }) },
  };
});

const reply: Rule = (refusal, pageAsked, servedWhole, fits) =>
  (refusal || (!pageAsked && (servedWhole || fits)) ? "one" : "page");
const page: Rule = (wholeNumber, inside, atStart, nothing) => {
  if (!wholeNumber) return "no_number";
  if (inside) return "page";
  return atStart && nothing ? "empty" : "past_the_end";
};
const next: Rule = (holdsItems, moreLeft) => (holdsItems && moreLeft ? "another" : "last");
const envelope: Rule = (fits, isFile, isBatch, fitsBare, fitsWithOne) => {
  if (fits) return "nothing";
  if (isFile) return "content";
  if (!isBatch || !fitsBare) return "action";
  return fitsWithOne ? "later_prompts" : "prompts";
};
const count: Rule = (between, fits) => {
  if (!between) return "found";
  return fits ? "longer" : "shorter";
};
const stub: Rule = (stays, longer) => (longer && !stays ? "stub" : "itself");

describeTable("the pages of a reply", {
  file: new URL("../decisions/reply-pages.table.ts", import.meta.url), text: REPLY_PAGES_TABLE,
  decisions: {
    reply: { columns: "refusal page_asked served_whole fits", rule: reply },
    page: { columns: "whole_number inside at_start nothing", rule: page },
    next: { columns: "holds_items more_left", rule: next },
    envelope: { columns: "fits is_file is_batch fits_bare fits_with_one", rule: envelope },
    count: { columns: "between fits", rule: count },
    stub: { columns: "stays longer", rule: stub },
  },
});

describeReaders("the pages of a reply", REPLY_PAGES_TABLE, async (text) => {
  vi.resetModules();
  vi.doMock("../decisions/reply-pages.table.js", () => ({ REPLY_PAGES_TABLE: text }));
  const module = await import("../decisions/reply-pages.js");
  vi.doUnmock("../decisions/reply-pages.table.js");
  return {
    reply: { facts: 4, expected: (...facts) => reply(...facts) === "one", read: ([refusal, pageAsked, servedWhole, fits]) =>
      module.isGivenInOne({ refusal: refusal!, pageAsked: pageAsked!, servedWhole: servedWhole!, fits: fits! }) },
    next: { facts: 2, expected: (...facts) => next(...facts) === "another", read: ([holdsItems, moreLeft]) =>
      module.isAnotherPage({ holdsItems: holdsItems!, moreLeft: moreLeft! }) },
    envelope: { facts: 5, expected: envelope, read: ([fits, isFile, isBatch, fitsBare, fitsWithOne]) =>
      module.leftOut({ fits: fits!, isFile: isFile!, isBatch: isBatch!, fitsBare: fitsBare!, fitsWithOne: fitsWithOne! }) },
    count: { facts: 2, expected: count, read: ([between, fits]) => module.searchOn({ between: between!, fits: fits! }) },
    stub: { facts: 2, expected: (...facts) => stub(...facts) === "stub", read: ([stays, longer]) =>
      module.isReplaced({ stays: stays!, longer: longer! }) },
  };
});

it("the page after a page begins where it ends, and there is none after the last nor after an empty one", async () => {
  vi.resetModules();
  const { nextOffset } = await import("../decisions/reply-pages.js");
  for (const [offset, count, total, after] of [[0, 1, 3, 1], [1, 1, 3, 2], [2, 1, 3, null], [0, 3, 3, null], [0, 0, 3, null], [0, 0, 0, null]] as const) {
    expect(nextOffset(offset, count, total), `${count} from ${offset} of ${total}`).toBe(after);
  }
});

// `page` has its facts from an offset and a total, so every kind of offset is given in place of every combination.
describe("the refusal of an offset", () => {
  const withTable = async (text: string) => {
    vi.resetModules();
    vi.doMock("../decisions/reply-pages.table.js", () => ({ REPLY_PAGES_TABLE: text }));
    const { offsetRefusal } = await import("../decisions/reply-pages.js");
    vi.doUnmock("../decisions/reply-pages.table.js");
    return (offset: number, total: number) => offsetRefusal({ name: "text_offset", offset, total, holds: "the text holds them" })?.error;
  };

  it("names the offset that is no whole number and the one past the end, and takes any other", async () => {
    const refusal = await withTable(REPLY_PAGES_TABLE);
    for (const offset of [-1, 0.5, NaN, Infinity]) expect(refusal(offset, 2)).toBe(`text_offset ${offset} is not a non-negative integer`);
    for (const [offset, total] of [[2, 2], [3, 2], [1, 0]] as const) {
      expect(refusal(offset, total)).toBe(`text_offset ${offset} out of range: the text holds them`);
    }
    for (const [offset, total] of [[0, 1], [0, 2], [1, 2], [0, 0]] as const) expect(refusal(offset, total)).toBeUndefined();
  });

  it("holds no rule of its own", async () => {
    const line = "page\t1\t0\t0\t0\tpast_the_end\n";
    const refusal = await withTable(REPLY_PAGES_TABLE.replace(line, "page\t1\t0\t0\t0\tpage\n"));
    expect(refusal(3, 2)).toBeUndefined();
    const without = await withTable(REPLY_PAGES_TABLE.replace(line, ""));
    expect(() => without(3, 2)).toThrow('has no line that begins with "page\t1\t0\t0\t0\t"');
  });
});
