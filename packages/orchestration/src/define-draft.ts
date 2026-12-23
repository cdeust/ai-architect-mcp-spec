/**
 * The Define a drafted section projects, checked when the section is drafted.
 *
 * A planning run delivers its Define (define-handoff.ts): the requirements
 * and acceptance criteria its sections project. The gate parses that
 * projection with DefineHandoffV1Schema only after every section, the
 * self-check and the scope review were paid for; a section whose projection
 * breaks the contract then ends the run (architect-os rehearsal of
 * 2026-12-18, run run_mxsas2x9_3116kp, #485). The same contract is read here
 * on the draft of the section that writes it, so a violation is fed back to
 * the drafter by the section's own retry (validate-and-advance.ts).
 */
import {
  codePointName, DefineHandoffV1Schema, DefineRequirementsSchema, isUnseenCharacterIssue, UNSEEN_CHARACTER_REFUSAL, type SectionType,
} from "@prd-gen/core";
import { projectDefineDocument } from "@prd-gen/validation";
import type { z } from "zod";
import { documentSections } from "./section-plan.js";
import type { PipelineState } from "./types/state.js";

type Projection = ReturnType<typeof projectDefineDocument>;

/** An issue as the drafter reads it: the list and the rule it breaks (the field, then the message), and the identifier of the item it is about, if any. */
function readIssue(issue: z.core.$ZodIssue, projection: Projection, list?: keyof Projection): { head: string; id?: string; rule: string } {
  const [head, index, field] = list === undefined ? issue.path : [list, ...issue.path];
  if (head !== "requirements" && head !== "acceptance") return { head: "", rule: issue.message };
  const items: readonly { id: string }[] = projection[head];
  // An issue on the whole list (a repeated identifier, too few items) has no index, so no item.
  const id = items.find((_, position) => position === index)?.id;
  return { head, ...(id !== undefined && { id }), rule: `${typeof field === "string" ? ` ${field}` : ""}: ${issue.message}` };
}

/**
 * One message per broken rule, in the order of their first issue: the items
 * that break it are named together. An identifier defined more than once is
 * named for that alone: what its other definition lacks (a coverage table
 * states nothing and names no requirement) goes with it.
 */
function issueMessages(issues: readonly z.core.$ZodIssue[], projection: Projection, list?: keyof Projection): string[] {
  const ids = [...projection.requirements, ...projection.acceptance].map(({ id }) => id);
  const repeated = new Set<string | undefined>(ids.filter((id, at) => ids.indexOf(id) !== at));
  const broken = new Map<string, { head: string; ids: string[]; rule: string }>();
  for (const { head, id, rule } of issues.map((issue) => readIssue(issue, projection, list))) {
    if (repeated.has(id)) continue;
    broken.set(head + rule, { head, ids: [...broken.get(head + rule)?.ids ?? [], ...(id === undefined ? [] : [id])], rule });
  }
  return [...broken.values()].map(({ head, ids: named, rule }) => `${head}${named.length > 0 ? ` ${named.join(", ")}` : ""}${rule}`);
}

/** The issues of the Define that `draft` of `section` projects, with the projection and the list they are read in. */
function draftIssues(state: PipelineState, section: SectionType, draft: string):
  { issues: z.core.$ZodIssue[]; projection: Projection; list?: keyof Projection } | undefined {
  if (!state.planning_request || (section !== "requirements" && section !== "acceptance_criteria")) return undefined;
  // Criteria cannot be checked against requirements that failed: every reference would be unknown, at a paid retry each.
  if (section === "acceptance_criteria" &&
    !state.sections.some(({ section_type, status }) => section_type === "requirements" && status === "passed")) return undefined;
  const projection = projectDefineDocument(documentSections(state.sections.map((each) =>
    each.section_type === section ? { ...each, status: "passed" as const, content: draft } : each)));
  if (section === "requirements") {
    const parsed = DefineRequirementsSchema.safeParse(projection.requirements);
    return { issues: parsed.success ? [] : parsed.error.issues, projection, list: "requirements" };
  }
  const parsed = DefineHandoffV1Schema.safeParse({ version: 1, run_id: state.run_id, ...projection });
  return { issues: parsed.success ? [] : parsed.error.issues, projection };
}

/**
 * postcondition: the contract violations of the Define that `draft` of
 *                `section` projects, beside the other sections as the run
 *                holds them, one message per broken rule; none for a section
 *                that writes no part of the Define, or outside a planning
 *                run. A requirements draft is held to the requirements part
 *                alone, since the criteria are drafted after it; a criteria
 *                draft to the whole contract, once the requirements passed.
 *                A character of the unseen class is not one of them
 *                (defineUnseenCharacters names it).
 */
export function defineDraftViolations(state: PipelineState, section: SectionType, draft: string): string[] {
  const drafted = draftIssues(state, section, draft);
  return drafted ? issueMessages(drafted.issues.filter((issue) => !isUnseenCharacterIssue(issue)), drafted.projection, drafted.list) : [];
}

/** defineDraftViolations as the one violation a retry reads; none when the draft breaks no rule. */
export function projectionViolation(state: PipelineState, section: SectionType, draft: string): string[] {
  const broken = defineDraftViolations(state, section, draft);
  return broken.length === 0 ? [] : [`[define_projection] ${broken.join(" ")} ` +
    "Each identifier opens one definition: a line or a table row that starts with an identifier defines it again."];
}

/**
 * postcondition: each text of the Define that `draft` of `section` projects
 *                and that holds a character of the unseen class
 *                (@prd-gen/core readable-text.ts), by its identifier and the
 *                code point: `FR-1 U+FE0F`; and the section when its draft
 *                holds a carriage return, which the projection would read as
 *                a line end (CommonMark 0.31.2, §2.1: a line ending is LF, CR
 *                or CRLF): `requirements U+000D`. The reply was read with LF
 *                for CRLF before (section-generation.ts).
 *                None where defineDraftViolations reads no Define. The run's
 *                name holds none when Spec names the run (generateRunId:
 *                `run_` and base-36 digits); a state naming it otherwise
 *                is refused here, by `run_id` without an identifier, as the
 *                contract refuses it wherever it is read.
 */
export function defineUnseenCharacters(state: PipelineState, section: SectionType, draft: string): string[] {
  const drafted = draftIssues(state, section, draft);
  if (!drafted) return [];
  const carriageReturn = draft.includes("\r") ? [`${section} ${codePointName("\r")}`] : [];
  return [...carriageReturn, ...drafted.issues.filter(isUnseenCharacterIssue).map((issue) => {
    const [head, index] = drafted.list === undefined ? issue.path : [drafted.list, ...issue.path];
    const item = head === "requirements" || head === "acceptance" ? drafted.projection[head][index as number] : undefined;
    return `${item?.id ?? String(head)} ${issue.message.slice(`${UNSEEN_CHARACTER_REFUSAL}: `.length)}`;
  })];
}

/** How many texts a refusal for unseen characters names: its rule is about the whole section, so the others are counted. */
const NAMED_UNSEEN = 3;

/**
 * defineUnseenCharacters as the one violation a retry reads; none when the
 * draft holds no such character. Its length does not grow with the section:
 * the retry of a dense one keeps its room (section-share.ts worstRetry).
 */
export function unseenViolation(state: PipelineState, section: SectionType, draft: string): string[] {
  const found = defineUnseenCharacters(state, section, draft);
  const others = found.length - NAMED_UNSEEN;
  const named = found.slice(0, NAMED_UNSEEN).join(", ") + (others > 0 ? ` and ${others} more` : "");
  return found.length === 0 ? [] : [`[unseen_character] ${UNSEEN_CHARACTER_REFUSAL}: ${named}. ` +
    "Write plain text: no invisible character, no tab, no carriage return alone, and no emoji presentation selector U+FE0F after an emoji."];
}

/** The identifiers `text` defines, as the draft of `section`. */
export function definedIds(section: SectionType, text: string): string[] {
  const { requirements, acceptance } = projectDefineDocument([{ type: section, content: text }]);
  return [...requirements, ...acceptance].map(({ id }) => id);
}

/** The draft of `section` that names each item `text` defines in the most rules: every identifier kept, with no statement and no reference. */
export function emptiedDefinitions(section: SectionType, text: string): string {
  return definedIds(section, text).map((id) => `- ${id}:`).join("\n");
}

/**
 * The draft of `section` whose every item `text` defines is refused for a
 * character of the unseen class, beside a carriage return: U+10FFFF, which no
 * version of Unicode assigns, has the longest name of the class.
 */
export function unseenDefinitions(section: SectionType, text: string): string {
  const { requirements, acceptance } = projectDefineDocument([{ type: section, content: text }]);
  return [...requirements, ...acceptance].map(({ id }) => `- ${id}: x\u{10FFFF}`).join("\n") + "\r";
}
