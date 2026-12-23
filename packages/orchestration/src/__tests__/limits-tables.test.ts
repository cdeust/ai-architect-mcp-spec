/** The tables of `rattle/asked_again` and `rattle/work_size`, and what reads them (docs/design/proved-limits.md). */
import { expect, it, vi } from "vitest";
import { describeReaders, describeTable } from "../../../validation/src/__tests__/decision-tables.js";
import { ASKED_AGAIN_TABLE } from "../decisions/asked-again.table.js";
import { WORK_SIZE_TABLE } from "../decisions/work-size.table.js";

const first = (...answers: Array<string | false>): string => answers.find((it) => it !== false) as string;

const round = (nothingOpen: boolean, fewer: boolean, left: boolean, isNew: boolean) =>
  first(nothingOpen && "settled", fewer && "fewer", left && isNew && "charged", "ended");
const reply = (usable: boolean, heard: boolean) => first(usable && "taken", heard && "refused", "again");
const planDraft = (covered: boolean, sentBack: boolean, names: boolean, heard: boolean) => {
  if (covered) return sentBack ? "repeated" : "reviewed";
  return names && !heard ? "again" : "unusable";
};
const sectionDraft = (passes: boolean, calibrated: boolean, left: boolean, progress: boolean) =>
  first(passes && "passed", (calibrated ? left : progress) && "again", "failed");
const finding = (subject: boolean, earlier: boolean, later: boolean, source: boolean, quote: boolean) => {
  if (!subject || earlier !== later) return "different";
  return !earlier || (source && quote) ? "came_back" : "different";
};

describeTable("what is asked again", {
  file: new URL("../decisions/asked-again.table.ts", import.meta.url), text: ASKED_AGAIN_TABLE, held: true,
  decisions: {
    round: { columns: "nothing_open fewer allowance_left brings_new", rule: round },
    reply: { columns: "usable heard_before", rule: reply },
    plan_draft: { columns: "covered sent_back names_refusal heard_before", rule: planDraft },
    section_draft: { columns: "passes calibrated attempt_left progress", rule: sectionDraft },
    finding: { columns: "same_subject earlier_cites later_cites same_source one_in_other", rule: finding },
  },
});

describeReaders("what is asked again", ASKED_AGAIN_TABLE, async (text) => {
  vi.resetModules();
  vi.doMock("../decisions/asked-again.table.js", () => ({ ASKED_AGAIN_TABLE: text }));
  const module = await import("../decisions/asked-again.js");
  vi.doUnmock("../decisions/asked-again.table.js");
  return {
    round: { facts: 4, expected: round, read: ([nothingOpen, fewer, allowanceLeft, bringsNew]) =>
      module.afterRound({ nothingOpen: nothingOpen!, fewer: fewer!, allowanceLeft: allowanceLeft!, bringsNew: bringsNew! }) },
    reply: { facts: 2, expected: reply, read: ([usable, heardBefore]) => module.afterReply({ usable: usable!, heardBefore: heardBefore! }) },
    plan_draft: { facts: 4, expected: planDraft, read: ([covered, sentBack, namesRefusal, heardBefore]) =>
      module.afterPlanDraft({ covered: covered!, sentBack: sentBack!, namesRefusal: namesRefusal!, heardBefore: heardBefore! }) },
    section_draft: { facts: 4, expected: sectionDraft, read: ([passes, calibrated, attemptLeft, progress]) =>
      module.afterSectionDraft({ passes: passes!, calibrated: calibrated!, attemptLeft: attemptLeft!, progress: progress! }) },
    finding: { facts: 5, expected: (...facts) => finding(...facts as [boolean, boolean, boolean, boolean, boolean]) === "came_back",
      read: ([sameSubject, earlierCites, laterCites, sameSource, oneInOther]) => module.cameBack({
        sameSubject: sameSubject!, earlierCites: earlierCites!, laterCites: laterCites!, sameSource: sameSource!, oneInOther: oneInOther!,
      }) },
  };
});

it("some row counts when one does, wherever it stands", async () => {
  vi.resetModules();
  const { some } = await import("../decisions/asked-again.js");
  const odd = (row: number) => row % 2 === 1;
  for (const [rows, found] of [[[], false], [[2], false], [[1], true], [[1, 2], true], [[2, 1], true], [[2, 4], false]] as const) {
    expect(some(rows, odd), String(rows)).toBe(found);
  }
});

const verdicts = (capped: boolean, exceeds: boolean, automatic: boolean) => first(!(capped && exceeds) && "all", automatic && "refused", "asked");
const joins = (opened: boolean, holds: boolean, withinAction: boolean, withinTwice: boolean) => opened && !holds && (withinAction || withinTwice);
const clarification = (asked: boolean, proceeds: boolean, below: boolean) => {
  if (asked) return proceeds ? "proceed" : "question";
  return below ? "question" : "ask";
};
const drive = (movesNothing: boolean, terminal: boolean, atCap: boolean) =>
  first(movesNothing && "stopped", terminal && "ended", atCap && "stopped", "goes_on");

describeTable("how much a run asks", {
  file: new URL("../decisions/work-size.table.ts", import.meta.url), text: WORK_SIZE_TABLE, held: true,
  decisions: {
    verdicts: { columns: "capped exceeds automatic", rule: verdicts },
    group: { columns: "opened holds_claim within_action within_twice", rule: (...facts) => (joins(...facts as [boolean, boolean, boolean, boolean]) ? "joins" : "begins") },
    clarification: { columns: "asked proceeds below_minimum", rule: clarification },
    drive: { columns: "moves_nothing terminal at_cap", rule: drive },
  },
});

describeReaders("how much a run asks", WORK_SIZE_TABLE, async (text) => {
  vi.resetModules();
  vi.doMock("../decisions/work-size.table.js", () => ({ WORK_SIZE_TABLE: text }));
  const module = await import("../decisions/work-size.js");
  vi.doUnmock("../decisions/work-size.table.js");
  return {
    verdicts: { facts: 3, expected: verdicts, read: ([capped, exceeds, automatic]) =>
      module.judging({ capped: capped!, exceeds: exceeds!, automatic: automatic! }) },
    group: { facts: 4, expected: joins, read: ([opened, holdsClaim, withinAction, withinTwice]) =>
      module.joinsInvocation({ opened: opened!, holdsClaim: holdsClaim!, withinAction: withinAction!, withinTwice: withinTwice! }) },
    clarification: { facts: 3, expected: clarification, read: ([asked, proceeds, belowMinimum]) =>
      module.afterClarification({ asked: asked!, proceeds: proceeds!, belowMinimum: belowMinimum! }) },
    drive: { facts: 3, expected: drive, read: ([movesNothing, terminal, atCap]) =>
      module.afterStep({ movesNothing: movesNothing!, terminal: terminal!, atCap: atCap! }) },
  };
});
