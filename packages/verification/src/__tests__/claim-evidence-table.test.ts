/** The table of `rattle/claim_evidence`, and what reads it (docs/design/proved-limits.md). */
import { expect, vi } from "vitest";
import { describeReaders, describeTable } from "../../../validation/src/__tests__/decision-tables.js";
import { CLAIM_EVIDENCE_TABLE } from "../claim-evidence.table.js";

const belongs = (blank: boolean, heading: boolean, deeper: boolean, beginsClaim: boolean) => deeper && !(blank || heading || beginsClaim);
const isWhole = (isRow: boolean, longer: boolean) => longer && !isRow;

describeTable("the evidence of a claim", {
  file: new URL("../claim-evidence.table.ts", import.meta.url), text: CLAIM_EVIDENCE_TABLE,
  decisions: {
    line: { columns: "blank heading deeper begins_claim", rule: (...facts) => (belongs(...facts as [boolean, boolean, boolean, boolean]) ? "belongs" : "ends") },
    context: { columns: "is_row longer", rule: (isRow, longer) => (isWhole(isRow!, longer!) ? "item" : "two") },
  },
});

describeReaders("the evidence of a claim", CLAIM_EVIDENCE_TABLE, async (text) => {
  vi.resetModules();
  vi.doMock("../claim-evidence.table.js", () => ({ CLAIM_EVIDENCE_TABLE: text }));
  const { belongsToItem, linesGiven } = await import("../claim-evidence.js");
  vi.doUnmock("../claim-evidence.table.js");
  return {
    line: { facts: 4, expected: belongs, read: ([blank, heading, deeper, beginsClaim]) =>
      belongsToItem({ blank: blank!, heading: heading!, deeper: deeper!, beginsClaim: beginsClaim! }) },
    // Three lines are the fewest that two do not hold.
    context: { facts: 2, expected: (isRow, longer) => isWhole(isRow!, longer!), read: ([isRow, longer]) => {
      const itemLines = longer ? 3 : 1;
      const given = linesGiven({ isRow: isRow!, itemLines });
      expect([2, itemLines]).toContain(given);
      return given === itemLines;
    } },
  };
});
