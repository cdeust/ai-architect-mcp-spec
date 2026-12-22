/**
 * What a hosted Define holds when its drafter fills every share it is told:
 * the host reads the share from the prompt, as a model does. The request
 * carries what a real one does: a repository policy and observations of the
 * code, at most the 32 symbols of DefineGroundingSchema.
 */
import type { NextAction, PipelineState } from "../index.js";
import type { Batch } from "./hosted-define-fixture.js";

export const policySkills = (skills: ReadonlyArray<{ name: string; text: string }>) => ({
  target_sha256: "0123456789abcdef".repeat(4), commit: "0123456789".repeat(4), skills: [...skills],
});
export const grounding = (symbols: number) => ({
  commit: "a".repeat(40), tree: "b".repeat(40), producer: { version: "0.15.0", binary_sha256: "c".repeat(64) },
  graph_stats: { nodes: 40, edges: 1, communities: 1, processes: 0 },
  matched_symbols: Array.from({ length: symbols }, (_, i) => ({ qualified_name: `src/reader.ts::read<${i}>`, file_path: "src/reader.ts", match_mode: "exact_name" as const })),
});

/** A text's characters inside a JSON string of a prompt, itself inside the JSON of an action. */
export const chars = (text: string) => JSON.stringify(JSON.stringify(text).replaceAll("<", "\\u003c")).length - JSON.stringify('""').length;
export const toldShare = (prompt: string) => Number(/This section may take at most (-?\d+) characters/.exec(prompt)![1]);
/** The characters of `action` as a host sends it: with its largest invocation alone. */
export const largest = (action: Batch) => Math.max(...action.invocations.map((invocation) => JSON.stringify({ ...action, invocations: [invocation] }).length));
export const sent = (actions: readonly NextAction[]) => actions.filter((each): each is Batch => each.kind === "spawn_subagents");

export const id = (kind: string, n: number) => `${kind}-${String(n).padStart(3, "0")}`;
const linesOf = (state: PipelineState, section: string) =>
  state.sections.find(({ section_type }) => section_type === section)?.content?.split("\n") ?? [];

/** The start of a section, its criteria one for each of `policies`. */
export function head(section: string, policies: readonly string[]): string {
  if (section === "requirements") return "- FR-001: Map entries add their keys.";
  if (section === "technical_specification") return "A hexagonal core.";
  if (section !== "acceptance_criteria") return "Plain text of the section.";
  return policies.map((name, n) => `- ${id("AC", n + 1)}: [policy:${name}] a truthy entry adds its key (FR-001).`).join("\n");
}

/** The head of a section, then as many short lines as `share` holds: many short claims in the requirements and the criteria. */
export function manyLines(section: string, share: number, state: PipelineState, policies: readonly string[]): string {
  const requirements = linesOf(state, "requirements").length;
  // Every criterion has its test: a Define whose tests leave one out is refused for that, not by its judges.
  let text = section === "testing" ? `Replay ${linesOf(state, "acceptance_criteria").map((_, n) => id("AC", n + 1)).join(", ")}.` : head(section, policies);
  for (let n = 2; ; n += 1) {
    const line = section === "requirements" ? `\n- ${id("FR", n)}: Map entries add keys number ${n} to the list of classes the call returns.`
      : section === "acceptance_criteria" ? `\n- ${id("AC", policies.length + n - 1)}: it adds the key (${id("FR", n <= requirements ? n : 1)}).`
        : "\nPlain sentence that says one more thing about the change.";
    if (chars(text + line) > share) return text;
    text += line;
  }
}
