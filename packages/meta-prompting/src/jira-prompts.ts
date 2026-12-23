/**
 * JIRA ticket generation prompt.
 *
 * Takes the requirements + user_stories + acceptance_criteria sections and
 * produces a self-contained prompt for the engineer subagent to emit the
 * tickets as one JSON object; the pipeline validates them and renders
 * 07-jira-tickets.md.
 */
import { dataBlock, PROMPT_DATA_NOTICE } from "@prd-gen/core";
import { scopeDecisionBlock } from "./scope-decision-block.js";

export interface JiraPromptInput {
  readonly feature_description: string;
  /** The operator's scope decision (state.scope_decision). Absent: the prompt is byte-identical to before. */
  readonly scope_decision?: string;
  readonly source_sections: ReadonlyArray<{
    section_type: string;
    content: string;
  }>;
}

const RULES = [
  '1. Output ONLY JSON in this form, with no other keys, preamble or fences: {"tickets":[{"id":"TICKET-001","title":"Task title","description":"Work to do","acceptance_ids":["AC-001"],"story_points":3,"depends_on":[],"source":"FR-001","phase":1,"epic":"Delivery"}]}',
  "2. AC IDs MUST match the AC-XXX IDs in the source. NEVER create new AC numbering.",
  "3. Use distinct IDs from TICKET-001 on (TICKET-999 is followed by TICKET-1000), at least one distinct acceptance ID per ticket, and positive Fibonacci story points (1, 2, 3, 5, 8, ...). Cite the source in each ticket.",
  "4. SP totals and the summary are computed from tickets. Omit them from the JSON.",
  "5. List only existing prerequisites, once each. No self-dependency or other cycle.",
  "6. Distribute SP unevenly — real complexity is uneven.",
  "7. Use positive integer phase numbers and name each epic. Phases reflect delivery order.",
  "8. Keep each title, epic and source on one line. A description may use line breaks; no field may hold tabs, carriage returns or other control characters.",
];

export function buildJiraPrompt(input: JiraPromptInput): string {
  // The PRD's sections are a model's drafts: data, each with its type.
  const sources = input.source_sections
    .filter((s) => s.content)
    .map(({ section_type, content }) => ({ section_type, content }));

  return [
    `<role>You generate JIRA tickets from a PRD.</role>`,
    PROMPT_DATA_NOTICE,
    "",
    dataBlock("feature", input.feature_description),
    ...scopeDecisionBlock(input.scope_decision, "plan tickets only within it."),
    "",
    dataBlock("source_prd", sources),
    "",
    `<rules>`,
    RULES.join("\n"),
    `</rules>`,
    "",
    `Produce the structured JIRA tickets now.`,
  ].join("\n");
}
