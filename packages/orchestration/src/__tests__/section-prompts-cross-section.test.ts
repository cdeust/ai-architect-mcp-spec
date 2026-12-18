/**
 * What a section draft must be consistent with, it must be shown.
 *
 * The Acceptance Criteria section must trace each criterion to the FR/NFR IDs the
 * Requirements section defined, and the Define handoff reads those references only
 * in one form (`ACCEPTANCE_REFERENCES`: a parenthesised list at the end of the
 * criterion). A real model drafting each section in its own session, without the
 * requirements and without that form, wrote its own FR numbering, a second set of
 * acceptance criteria inside Requirements, and references the extractor reads as
 * none: the Define was refused (architect-os end-to-end run of 2026-12-01). The
 * canned drafts are written in the extractor's form, so the pipeline tests never
 * saw it. These tests drive the real handler and the real extractor.
 */
import { describe, expect, it } from "vitest";
import { buildSectionPrompt } from "@prd-gen/meta-prompting";
import { projectDefineDocument } from "@prd-gen/validation";
import {
  makeCannedDispatcher,
  newPipelineState,
  step,
  type ActionResult,
  type PipelineState,
} from "../index.js";
import { SECTION_GENERATE_INV_PREFIX } from "../handlers/protocol-ids.js";

/** Every draft prompt of a canned run, by section type, with the state when it was emitted. */
function draftPrompts(): Map<string, { prompt: string; state: PipelineState }> {
  const dispatch = makeCannedDispatcher({ freeform_answer: "ok", graph_path: "/tmp/prior-sections/graph" });
  let state = newPipelineState({
    run_id: "run_prior_sections",
    feature_description: "OAuth login for the admin console",
    skip_preflight: true,
  });
  const prompts = new Map<string, { prompt: string; state: PipelineState }>();
  let result: ActionResult | undefined;
  // source: provisional heuristic — a canned run drafts every section well within 400 steps.
  for (let i = 0; i < 400; i++) {
    const out = step({ state, result });
    state = out.state;
    if (out.action.kind === "spawn_subagents") {
      for (const invocation of out.action.invocations) {
        if (invocation.invocation_id.startsWith(SECTION_GENERATE_INV_PREFIX)) {
          const type = invocation.invocation_id.slice(SECTION_GENERATE_INV_PREFIX.length);
          if (!prompts.has(type)) prompts.set(type, { prompt: invocation.prompt, state });
        }
      }
    }
    if (out.action.kind === "done" || out.action.kind === "failed") return prompts;
    result = dispatch(out.action);
  }
  throw new Error("the canned run did not end within 400 steps");
}

function guidanceOf(prompt: string): string {
  const match = /<guidance>\n([\s\S]*?)\n<\/guidance>/.exec(prompt);
  if (!match) throw new Error("no guidance block");
  return match[1]!;
}

/** The sections a draft prompt gives as passed: the data line of its <prior_sections> block; none without the block. */
function priorSections(prompt: string): Array<{ section_type: string; content: string }> {
  const block = /^<prior_sections>\n.*\n(.*)\n<\/prior_sections>$/m.exec(prompt);
  return block === null ? [] : JSON.parse(block[1]!);
}

describe("section drafts see the sections already passed", () => {
  const prompts = draftPrompts();

  it("gives the Acceptance Criteria draft the passed Requirements section, as data", () => {
    const drafted = prompts.get("acceptance_criteria");
    expect(drafted).toBeDefined();
    const requirements = drafted!.state.sections.find(
      (section) => section.section_type === "requirements" && section.status === "passed",
    );
    expect(requirements?.content).toBeTruthy();
    expect(priorSections(drafted!.prompt)).toContainEqual({ section_type: "requirements", content: requirements!.content! });
  });

  it("gives a section no prior block when no section has passed before it", () => {
    const [first] = [...prompts.values()];
    expect(first!.state.sections.some((section) => section.status === "passed")).toBe(false);
    expect(first!.prompt).not.toMatch(/^<prior_sections>$/m);
  });

  it("never shows a section to itself or a section not yet passed", () => {
    const drafted = prompts.get("requirements")!;
    const shown = priorSections(drafted.prompt).map(({ section_type }) => section_type);
    expect(shown.length).toBeGreaterThan(0);
    expect(shown).not.toContain("requirements");
    expect(shown).not.toContain("acceptance_criteria");
  });
});

describe("the form the Acceptance Criteria guidance asks for is the form the Define reads", () => {
  const prompt = buildSectionPrompt({
    section_type: "acceptance_criteria",
    feature_description: "Map entries in clsx",
    prd_context: "feature",
    recall_summary: "",
    prior_violations: [],
    attempt: 1,
  });
  const guidance = guidanceOf(prompt);
  const examples = guidance.split("\n").filter((line) => /^- AC-\d{3}: /.test(line));

  it("states at least one criterion line", () => {
    expect(examples.length).toBeGreaterThan(0);
  });

  it("each stated line is read with its text and its requirement references", () => {
    for (const line of examples) {
      const { acceptance } = projectDefineDocument([
        { type: "acceptance_criteria", content: `## Acceptance Criteria\n\n${line}` },
      ]);
      expect(acceptance).toHaveLength(1);
      expect(acceptance[0]!.text).not.toBe("");
      expect(acceptance[0]!.requirement_ids.length).toBeGreaterThan(0);
    }
  });

  it("the form a model wrote on 2026-12-01 is not what the guidance asks for", () => {
    // Read as no reference by the extractor: the guidance must not invite it.
    const { acceptance } = projectDefineDocument([
      { type: "acceptance_criteria", content: "## Acceptance Criteria\n\n**AC-001 (FR-001, FR-002): Basic Map**\n" },
    ]);
    expect(acceptance.every((criterion) => criterion.requirement_ids.length === 0)).toBe(true);
    expect(examples.some((line) => line.startsWith("**AC-"))).toBe(false);
  });
});

describe("the Requirements draft defines requirements only", () => {
  it("its guidance forbids acceptance criteria, which have their own section", () => {
    const guidance = guidanceOf(
      buildSectionPrompt({
        section_type: "requirements",
        feature_description: "Map entries in clsx",
        prd_context: "feature",
        recall_summary: "",
        prior_violations: [],
        attempt: 1,
      }),
    );
    expect(guidance).toMatch(/No acceptance criteria here/);
  });
});
