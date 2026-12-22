/**
 * The code-graph grounding a section prompt carries: its shape, and the block that renders it.
 */
import { dataBlock } from "@prd-gen/core";

/**
 * One symbol matched against the codebase graph by ai-architect-mcp-codebase's
 * feature-mode `prepare_prd_input`. Only the fields the rendered grounding
 * block consumes are typed; the AP payload may carry more (relationships,
 * processes), which this builder deliberately does not render to keep the
 * prompt token-bounded.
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
 * Size caps for the grounding block. These bound prompt tokens — a large graph
 * (hundreds of matched symbols / communities) must not blow the per-section
 * prompt budget. Caps mirror the intent of summarizeRecall's truncation in
 * orchestration: include enough real evidence to ground the draft, drop the
 * long tail.
 *
 * source: provisional heuristic, parallel to RECALL_MAX_RESULTS_INCLUDED=8 in
 * orchestration/section-generation.ts (Phase 3+4 retrieval budget). Symbols get
 * a higher cap (15) because each is one short line and they are the primary
 * grounding signal; community/process name lists get 10 each.
 */
const GROUNDING_MAX_SYMBOLS = 15;
const GROUNDING_MAX_COMMUNITY_NAMES = 10;
const GROUNDING_MAX_PROCESS_NAMES = 10;

/**
 * Render the `<codebase_grounding>` block. Returns "" when grounding is absent
 * or carries no usable evidence (no symbols, no communities, no processes, no
 * stats) — so a pipeline without grounding produces a byte-identical prompt to
 * before (no empty tags). Concise on purpose: a stats header, then capped lists
 * of real symbols/files/communities/processes.
 *
 * source: AP feature-mode prepare_prd_input contract (prd_context), 2026-06.
 */
export function renderGroundingBlock(
  grounding: CodebaseGrounding | undefined,
): string {
  if (!grounding) return "";

  const symbols = grounding.matched_symbols ?? [];
  const communities = grounding.impacted_communities ?? [];
  const processes = grounding.impacted_processes ?? [];
  const stats = grounding.graph_stats;
  const summary = grounding.finding_summary?.trim() ?? "";

  const hasStats =
    !!stats &&
    [stats.nodes, stats.edges, stats.communities, stats.processes].some(
      (n) => typeof n === "number",
    );
  const hasContent =
    symbols.length > 0 ||
    communities.length > 0 ||
    processes.length > 0 ||
    summary.length > 0 ||
    hasStats;
  if (!hasContent) return "";

  const lines: string[] = [];

  if (summary) lines.push(summary);

  if (hasStats && stats) {
    lines.push(
      `Graph: ${stats.nodes ?? "?"} nodes, ${stats.edges ?? "?"} edges, ` +
        `${stats.communities ?? "?"} communities, ${stats.processes ?? "?"} processes.`,
    );
  }

  if (symbols.length > 0) {
    lines.push(
      `Matched symbols (showing ${Math.min(symbols.length, GROUNDING_MAX_SYMBOLS)} of ${symbols.length}):`,
    );
    for (const s of symbols.slice(0, GROUNDING_MAX_SYMBOLS)) {
      const label = s.name ?? s.qualified_name ?? "(unnamed)";
      const file = s.file_path ? ` — ${s.file_path}` : "";
      const community =
        s.community_id !== undefined ? ` (community ${s.community_id})` : "";
      lines.push(`  - ${label}${file}${community}`);
    }
  }

  if (communities.length > 0) {
    const shown = communities.slice(0, GROUNDING_MAX_COMMUNITY_NAMES);
    lines.push(
      `Impacted communities (${communities.length}): ${shown.join(", ")}`,
    );
  }

  if (processes.length > 0) {
    const shown = processes.slice(0, GROUNDING_MAX_PROCESS_NAMES);
    lines.push(
      `Impacted processes (${processes.length}): ${shown.join(", ")}`,
    );
  }

  // Names, paths and summaries come from the repository's index: data.
  return dataBlock("codebase_grounding", lines.join("\n"));
}
