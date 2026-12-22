/** The grounding block, line by line: what each field of a graph's answer adds to it, and nothing for a field it lacks. */
import { dataBlock } from "@prd-gen/core";
import { describe, expect, it } from "vitest";
import { renderGroundingBlock, type CodebaseGrounding } from "../codebase-grounding-block.js";

const names = (kind: string, count: number) => Array.from({ length: count }, (_, n) => `${kind}${n}`);

describe("renderGroundingBlock", () => {
  it.each<[string, CodebaseGrounding | undefined]>([
    ["no grounding", undefined],
    ["an empty one", {}],
    ["one whose every field is empty", { finding_summary: " ", matched_symbols: [], impacted_communities: [], impacted_processes: [], graph_stats: {} }],
  ])("writes nothing for %s", (_name, grounding) => {
    expect(renderGroundingBlock(grounding)).toBe("");
  });

  it.each<[string, CodebaseGrounding, string[]]>([
    ["a summary, without the blanks around it", { finding_summary: "  Two symbols.\n" }, ["Two symbols."]],
    ["a count alone, zero included", { graph_stats: { processes: 0 } }, ["Graph: ? nodes, ? edges, ? communities, 0 processes."]],
    ["every count", { graph_stats: { nodes: 4, edges: 3, communities: 2, processes: 1 } }, ["Graph: 4 nodes, 3 edges, 2 communities, 1 processes."]],
    ["the other three counts", { graph_stats: { nodes: 4, edges: 3, communities: 2 } }, ["Graph: 4 nodes, 3 edges, 2 communities, ? processes."]],
    ["a symbol by its name, its file and its community", {
      matched_symbols: [
        { name: "login", qualified_name: "auth.ts::login", file_path: "auth.ts", community_id: 0 }, { qualified_name: "auth.ts::Session", file_path: "" }, { file_path: "x.ts" },
      ],
    }, ["Matched symbols (showing 3 of 3):", "  - login — auth.ts (community 0)", "  - auth.ts::Session", "  - (unnamed) — x.ts"]],
    ["fifteen symbols at most", { matched_symbols: names("s", 16).map((name) => ({ name })) },
      ["Matched symbols (showing 15 of 16):", ...names("s", 15).map((name) => `  - ${name}`)]],
    ["ten communities at most", { impacted_communities: names("c", 11) }, [`Impacted communities (11): ${names("c", 10).join(", ")}`]],
    ["ten processes at most", { impacted_processes: names("p", 11) }, [`Impacted processes (11): ${names("p", 10).join(", ")}`]],
    ["each in its order", { impacted_processes: ["p"], impacted_communities: ["c"], matched_symbols: [{ name: "s" }], graph_stats: { nodes: 1 }, finding_summary: "f" },
      ["f", "Graph: 1 nodes, ? edges, ? communities, ? processes.", "Matched symbols (showing 1 of 1):", "  - s", "Impacted communities (1): c", "Impacted processes (1): p"]],
  ])("writes %s", (_name, grounding, lines) => {
    expect(renderGroundingBlock(grounding)).toBe(dataBlock("codebase_grounding", lines.join("\n")));
  });
});
