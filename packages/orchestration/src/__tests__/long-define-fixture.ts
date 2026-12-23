/**
 * A hosted Define as long as a test asks: many short claims in its
 * requirements and its criteria, a repository policy, and the observations of
 * the code.
 */
import type { NextAction, PipelineState } from "../index.js";
import type { Batch } from "./hosted-define-fixture.js";

export const id = (kind: string, n: number) => `${kind}-${String(n).padStart(3, "0")}`;
export const policySkills = (skills: ReadonlyArray<{ name: string; text: string }>) => ({
  target_sha256: "0123456789abcdef".repeat(4), commit: "0123456789".repeat(4), skills: [...skills],
});
export const grounding = (symbols: number) => ({
  commit: "a".repeat(40), tree: "b".repeat(40), producer: { version: "0.15.0", binary_sha256: "c".repeat(64) },
  graph_stats: { nodes: 40, edges: 1, communities: 1, processes: 0 },
  matched_symbols: Array.from({ length: symbols }, (_, i) => ({ qualified_name: `src/reader.ts::read<${i}>`, file_path: "src/reader.ts", match_mode: "exact_name" as const })),
});

/**
 * A repository policy as long as the one of architect-os: 3,958 characters in 153 lines.
 * source: architect-os, .claude/skills/ub-mode/SKILL.md, 2026-12-22.
 */
export const POLICY_TEXT = Array.from({ length: 153 }, (_, n) => `- Rule ${id("R", n)}: keep it`).join("\n").padEnd(3_958, ".");
/** The data of the revision a drafter reads in its prompt, its accepted and refused texts in the order of their numbers. */
export function revisionOf(prompt: string): { previous: string; frozen: string[]; refused: string[]; findings: Array<{ subject: string; verdicts: Array<{ reason: string }> }> } {
  const block = prompt.slice(prompt.indexOf("<revision>\n"), prompt.indexOf("\n</revision>"));
  const { frozen, refused, ...revision } = JSON.parse(block.split("\n").at(-1)!);
  return { ...revision, frozen: Object.values(frozen), refused: Object.values(refused) };
}
/** The characters of `action` as a host sends it: with its largest invocation alone. */
export const largest = (action: Batch) => Math.max(...action.invocations.map((invocation) => JSON.stringify({ ...action, invocations: [invocation] }).length));
export const sent = (actions: readonly NextAction[]) => actions.filter((each): each is Batch => each.kind === "spawn_subagents");

/** The start of a section, its criteria one for each of `policies`. */
export function head(section: string, policies: readonly string[]): string {
  if (section === "requirements") return "- FR-001: Map entries add their keys.";
  if (section === "technical_specification") return "A hexagonal core.";
  if (section !== "acceptance_criteria") return "Plain text of the section.";
  return policies.map((name, n) => `- ${id("AC", n + 1)}: [policy:${name}] a truthy entry adds its key (FR-001).`).join("\n");
}

/** A section with `count` more short claims after its head, one a line: requirements, or criteria that each cover one; any other holds a sentence. */
export function manyClaims(section: string, count: number, state: PipelineState, policies: readonly string[]): string {
  const criteria = state.sections.find(({ section_type }) => section_type === "acceptance_criteria")?.content?.split("\n") ?? [];
  // Every criterion has its test: a Define whose tests leave one out is refused for that, not by its judges.
  if (section === "testing") return `Replay ${criteria.map((_, n) => id("AC", n + 1)).join(", ")}.`;
  const line = section === "requirements" ? (n: number) => `- ${id("FR", n + 1)}: Map entries add keys number ${n + 1} to the list of classes the call returns.`
    : section === "acceptance_criteria" ? (n: number) => `- ${id("AC", policies.length + n)}: it adds the key (${id("FR", n + 1)}).` : undefined;
  return [head(section, policies), ...(line ? Array.from({ length: count }, (_, n) => line(n + 1)) : [])].join("\n");
}
