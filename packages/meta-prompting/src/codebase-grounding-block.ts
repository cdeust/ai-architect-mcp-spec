/**
 * The code-graph grounding a section prompt carries: its shape, and the block that renders it.
 */
import { dataBlock } from "@prd-gen/core";

/**
 * One symbol matched against the codebase graph by ai-architect-mcp-codebase's
 * feature-mode `prepare_prd_input`. Only the fields the rendered grounding
 * block consumes are typed; the AP payload may carry more (relationships),
 * which a section draft does not read.
 *
 * source: AP feature-mode prepare_prd_input contract (prd_context shape),
 * shipped 2026-06.
 */
export interface GroundedSymbol {
  readonly qualified_name?: string;
  readonly name?: string;
  readonly label?: string;
  readonly file_path?: string;
  readonly community_id?: string | number;
}

/**
 * Code-graph grounding for the feature (AP `prepare_prd_input.prd_context`).
 * Every field is optional so a partial / older payload still type-checks; the
 * renderer guards each field independently and emits NOTHING when the grounding
 * carries no usable evidence (backward-compatible with pre-grounding callers).
 *
 * source: AP feature-mode prepare_prd_input contract (prd_context shape),
 * shipped 2026-06.
 */
export interface CodebaseGrounding {
  readonly finding_summary?: string;
  readonly matched_symbols?: ReadonlyArray<GroundedSymbol>;
  readonly impacted_communities?: readonly string[];
  readonly impacted_processes?: readonly string[];
  readonly graph_stats?: {
    readonly nodes?: number;
    readonly edges?: number;
    readonly communities?: number;
    readonly processes?: number;
  };
}

/**
 * Render the `<codebase_grounding>` block. Returns "" when grounding is absent
 * or carries no usable evidence (no symbols, no communities, no processes, no
 * stats) — so a pipeline without grounding produces a byte-identical prompt to
 * before (no empty tags). Concise on purpose: a stats header, then one line per
 * symbol and the names of the communities and processes, all of them: a drafter
 * can only cite what it is shown. Until 2026-12-23 it saw the first 15 symbols
 * and 10 names, so a true reference past them read as invented.
 *
 * source: AP feature-mode prepare_prd_input contract (prd_context), 2026-06.
 */
export function renderGroundingBlock(
  grounding: CodebaseGrounding | undefined,
): string {
  if (!grounding) return "";
  const lines: string[] = [];

  const summary = grounding.finding_summary?.trim();
  if (summary) lines.push(summary);

  const { nodes, edges, communities, processes } = grounding.graph_stats ?? {};
  if ([nodes, edges, communities, processes].some((n) => typeof n === "number")) {
    lines.push(`Graph: ${nodes ?? "?"} nodes, ${edges ?? "?"} edges, ${communities ?? "?"} communities, ${processes ?? "?"} processes.`);
  }

  const symbols = grounding.matched_symbols ?? [];
  if (symbols.length > 0) {
    lines.push(`Matched symbols (${symbols.length}):`, ...symbols.map(symbolLine));
  }
  lines.push(...namesLine("communities", grounding.impacted_communities));
  lines.push(...namesLine("processes", grounding.impacted_processes));

  // Names, paths and summaries come from the repository's index: data.
  return lines.length === 0 ? "" : dataBlock("codebase_grounding", lines.join("\n"));
}

function symbolLine({ name, qualified_name, file_path, community_id }: GroundedSymbol): string {
  const file = file_path ? ` — ${file_path}` : "";
  const community = community_id !== undefined ? ` (community ${community_id})` : "";
  return `  - ${name ?? qualified_name ?? "(unnamed)"}${file}${community}`;
}

/** The impacted `kind`, counted and named; no line without one. */
function namesLine(kind: string, names: readonly string[] | undefined): string[] {
  return names?.length ? [`Impacted ${kind} (${names.length}): ${names.join(", ")}`] : [];
}
