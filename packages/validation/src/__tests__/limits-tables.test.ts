/** The tables of `rattle/{stated_dependencies,table_findings,text_blocks}`, and what reads them (docs/design/proved-limits.md). */
import { describe, expect, it, vi } from "vitest";
import { describeReaders, describeTable } from "./decision-tables.js";
import { TABLE_FINDINGS_TABLE } from "../hard-output-rules/rules/table-findings.table.js";
import { TEXT_BLOCKS_TABLE } from "../hard-output-rules/rules/text-blocks.table.js";
import { STATED_DEPENDENCIES_TABLE } from "../stated-dependencies.table.js";

type Rule = (...facts: boolean[]) => string;

const under: Rule = (heading, opensItem) => {
  if (opensItem) return "this";
  return heading ? "none" : "same";
};
const owner: Rule = (onLine, opened, named) => {
  if (onLine) return "on_line";
  if (opened) return "opened";
  return named ? "named" : "nobody";
};
const word: Rule = (shares, relative, nearest, before) => {
  if (before && (shares || relative)) return "of_it";
  return nearest && !shares ? "of_it" : "of_another";
};
const mention: Rule = (needs, first, opens) => (needs && (first || !opens) ? "on_itself" : "names");

describeTable("the dependencies of a text", {
  file: new URL("../stated-dependencies.table.ts", import.meta.url), text: STATED_DEPENDENCIES_TABLE,
  decisions: {
    line: { columns: "heading opens_item", rule: under },
    owner: { columns: "on_line opened named", rule: owner },
    word: { columns: "shares relative nearest before", rule: word },
    mention: { columns: "needs first opens", rule: mention },
  },
});

describeReaders("the dependencies of a text", STATED_DEPENDENCIES_TABLE, async (text) => {
  vi.resetModules();
  vi.doMock("../stated-dependencies.table.js", () => ({ STATED_DEPENDENCIES_TABLE: text }));
  const module = await import("../stated-dependencies.js");
  vi.doUnmock("../stated-dependencies.table.js");
  return {
    line: { facts: 2, expected: under, read: ([heading, opensItem]) => module.standsUnder({ heading: heading!, opensItem: opensItem! }) },
    owner: { facts: 3, expected: owner, read: ([onLine, opened, named]) =>
      module.ownerOf({ onLine: onLine!, opened: opened!, named: named! }) },
    word: { facts: 4, expected: (...facts) => word(...facts) === "of_it", read: ([shares, relative, nearest, before]) =>
      module.isSaidOf({ shares: shares!, relative: relative!, nearest: nearest!, before: before! }) },
    mention: { facts: 3, expected: (...facts) => mention(...facts) === "on_itself", read: ([needs, isFirst, opens]) =>
      module.isOnItself({ needs: needs!, first: isFirst!, opens: opens! }) },
  };
});

const run: Rule = (any, alone, adjacent) => {
  if (!any) return "nothing";
  if (alone) return "one";
  return adjacent ? "both" : "ends";
};
const mitigation: Rule = (hasColumn, answered) => (hasColumn && !answered ? "missing" : "complete");
const traceability: Rule = (hasRequirements, hasSource) => (hasRequirements && !hasSource ? "untraced" : "traced");

const present: Rule = (opened, follows) => (opened && follows ? "joins" : "begins");

describeTable("the findings on tables", {
  file: new URL("../hard-output-rules/rules/table-findings.table.ts", import.meta.url), text: TABLE_FINDINGS_TABLE, held: true,
  decisions: {
    run: { columns: "any alone adjacent", rule: run },
    mitigation: { columns: "has_column answered", rule: mitigation },
    traceability: { columns: "has_requirements has_source", rule: traceability },
    present: { columns: "opened follows", rule: present },
  },
});

const findingsWith = async (text: string) => {
  vi.resetModules();
  vi.doMock("../hard-output-rules/rules/table-findings.table.js", () => ({ TABLE_FINDINGS_TABLE: text }));
  const module = await import("../hard-output-rules/rules/table-findings.js");
  vi.doUnmock("../hard-output-rules/rules/table-findings.table.js");
  return module;
};

describeReaders("the findings on tables", TABLE_FINDINGS_TABLE, async (text) => {
  const { isUntraced } = await findingsWith(text);
  return {
    traceability: { facts: 2, expected: (...facts) => traceability(...facts) === "untraced", read: ([hasRequirements, hasSource]) =>
      isUntraced({ hasRequirements: hasRequirements!, hasSource: hasSource! }) },
  };
});

describe("what reads the findings on tables from numbers and cells", () => {
  const isAnswer = (cell: string) => cell === "yes";

  it("names every run by its two ends", async () => {
    const { naming } = await findingsWith(TABLE_FINDINGS_TABLE);
    const numbers = Array.from({ length: 5 }, (_, at) => at + 1);
    const named = numbers.map((last) => naming(3, last));
    expect(named).toEqual(["nothing", "nothing", "one", "both", "ends"]);
  });

  it("names a number with those before it when it is the next one, and only when there are some", async () => {
    const { joinsRun } = await findingsWith(TABLE_FINDINGS_TABLE);
    expect([3, 4, 5, 6].map((one) => joinsRun(4, one))).toEqual([false, false, true, false]);
    expect([0, 1].map((one) => joinsRun(undefined, one))).toEqual([false, false]);
  });

  it("refuses the row that has a column of actions and no answer in it", async () => {
    const { isUnanswered } = await findingsWith(TABLE_FINDINGS_TABLE);
    const rows = [[], ["yes"], ["no"], ["no", "yes"], ["yes", "no"], ["no", "no"]];
    expect(rows.filter((row) => isUnanswered(row, isAnswer))).toEqual([["no"], ["no", "no"]]);
  });

  it("holds no rule of its own", async () => {
    const changed = TABLE_FINDINGS_TABLE.replace("run\t1\t0\t0\tends", "run\t1\t0\t0\tone").replace("mitigation\t1\t0\tmissing", "mitigation\t1\t0\tcomplete")
      .replace("present\t1\t0\tbegins", "present\t1\t0\tjoins");
    const other = await findingsWith(changed);
    expect(other.naming(1, 9)).toBe("one");
    expect(other.isUnanswered(["no"], isAnswer)).toBe(false);
    expect(other.joinsRun(4, 9)).toBe(true);
    expect(other.joinsRun(undefined, 9)).toBe(false);
    const none = await findingsWith(TABLE_FINDINGS_TABLE.replace("run\t1\t0\t0\tends\n", "").replace("mitigation\t1\t0\tmissing\n", "")
      .replace("present\t1\t0\tbegins\n", ""));
    expect(() => none.naming(1, 9)).toThrow('has no line that begins with "run\t1\t0\t0\t"');
    expect(() => none.isUnanswered(["no"], isAnswer)).toThrow('has no line that begins with "mitigation\t1\t0\t"');
    expect(() => none.joinsRun(4, 9)).toThrow('has no line that begins with "present\t1\t0\t"');
  });
});

const joining: Rule = (blank, follows, beginsOne) => {
  if (blank) return "gap";
  return follows && !beginsOne ? "joins" : "begins";
};
const introduces: Rule = (heading, lead, beforeHeading, beforeEntry) => {
  if (heading) return "part";
  if (!lead || beforeHeading) return "itself";
  return beforeEntry ? "list" : "next";
};
const optOut: Rule = (namesTopic, saysNo) => (namesTopic && saysNo ? "opts_out" : "nothing");

describeTable("the blocks of a text", {
  file: new URL("../hard-output-rules/rules/text-blocks.table.ts", import.meta.url), text: TEXT_BLOCKS_TABLE, held: true,
  decisions: {
    line: { columns: "blank follows begins_one", rule: joining },
    introduces: { columns: "heading lead before_heading before_entry", rule: introduces },
    opt_out: { columns: "names_topic says_no", rule: optOut },
  },
});

const blocksWith = async (text: string) => {
  vi.resetModules();
  vi.doMock("../hard-output-rules/rules/text-blocks.table.js", () => ({ TEXT_BLOCKS_TABLE: text }));
  const module = await import("../hard-output-rules/rules/text-blocks.js");
  vi.doUnmock("../hard-output-rules/rules/text-blocks.table.js");
  return module;
};

describeReaders("the blocks of a text", TEXT_BLOCKS_TABLE, async (text) => {
  const { isOptOut } = await blocksWith(text);
  return {
    opt_out: { facts: 2, expected: (...facts) => optOut(...facts) === "opts_out", read: ([namesTopic, saysNo]) =>
      isOptOut({ namesTopic: namesTopic!, saysNo: saysNo! }) },
  };
});

describe("what reads the blocks of a text from its lines", () => {
  it("puts each line in its block", async () => {
    const { textBlocks } = await blocksWith(TEXT_BLOCKS_TABLE);
    const befores = { "": false, one: true, "- one": true, "# one": false };
    const lines = { "": false, "  ": false, two: false, "- two": true, "2. two": true, "| two |": true, "# two": true };
    for (const [before, follows] of Object.entries(befores)) {
      for (const [line, beginsOne] of Object.entries(lines)) {
        const first = before === "" ? [] : [before];
        const expected = { gap: first, joins: [`${before}\n${line}`], begins: [...first, line] }[joining(line.trim() === "", follows, beginsOne)];
        expect([before, line, textBlocks(`${before}\n${line}`).map((block) => block.text)]).toEqual([before, line, expected]);
      }
    }
  });

  it("makes each block speak of what it introduces", async () => {
    const { textBlocks } = await blocksWith(TEXT_BLOCKS_TABLE);
    const introductions = { "# One": [true, false], "# One:": [true, true], One: [false, false], "One:": [false, true], "**One**": [false, true] } as const;
    const followings = { "# Two\n\nthree": [true, false], "- two\n- three\n\nfour": [false, true], "two\n\nthree": [false, false], "": [true, false] } as const;
    for (const [block, [heading, lead]] of Object.entries(introductions)) {
      for (const [after, [beforeHeading, beforeEntry]] of Object.entries(followings)) {
        const rest = after.split(/\n+/).filter((line) => line !== "");
        const spoken = { part: beforeHeading ? [] : rest, list: rest.slice(0, 2), next: rest.slice(0, 1), itself: [] };
        const expected = [block, ...spoken[introduces(heading, lead, beforeHeading, beforeEntry) as keyof typeof spoken]].join("\n");
        expect([block, after, textBlocks(`${block}\n\n${after}`)[0]!.scope]).toEqual([block, after, expected]);
      }
    }
  });

  it("holds no rule of its own", async () => {
    const joins = "line\t0\t1\t0\tjoins\n";
    const itself = "introduces\t0\t0\t0\t0\titself\n";
    const changed = await blocksWith(TEXT_BLOCKS_TABLE.replace(joins, "line\t0\t1\t0\tbegins\n").replace(itself, "introduces\t0\t0\t0\t0\tnext\n"));
    expect(changed.textBlocks("one\ntwo\nthree")[0]).toEqual({ text: "one", scope: "one\ntwo" });
    for (const line of [joins, itself]) {
      const { textBlocks } = await blocksWith(TEXT_BLOCKS_TABLE.replace(line, ""));
      expect(() => textBlocks("one\ntwo\n\nthree")).toThrow("has no line that begins with");
    }
  });
});
