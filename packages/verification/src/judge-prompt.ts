/**
 * Judge prompt construction.
 *
 * Builds a structured, deterministic prompt for a verification judge (genius
 * agent or team agent). The judge MUST return a single JSON object matching
 * `JudgeVerdict` — we parse it; we don't free-form synthesize.
 *
 * Lives in `@prd-gen/verification` because it is a use-case-layer concern:
 * the verification module owns the judge orchestration domain, including
 * how a judge is briefed. The infrastructure layer (ecosystem-adapters)
 * needs only to dispatch the resulting `subagent_type + prompt` to the
 * host's Agent tool.
 *
 * Origin: previously lived in `@prd-gen/ecosystem-adapters/clients/judge-prompt.ts`.
 * Moved here to fix the §2.2 layer violation surfaced by the Phase 3+4
 * cross-audit (code-reviewer H1).
 *
 * Source for verdict taxonomy: SKILL.md Rule 15 → core/domain/verdict.ts.
 *
 * source: cross-audit code-reviewer H1 (Phase 3+4, 2026-04).
 */

import { type JudgeRequest, agentSubagentType, dataBlock, PROMPT_DATA_NOTICE, promptData } from "@prd-gen/core";

export interface BuiltJudgePrompt {
  readonly description: string;
  readonly subagent_type: string;
  readonly prompt: string;
}

const VERDICT_TAXONOMY = `
| Verdict | Meaning | When to use |
|---------|---------|-------------|
| PASS | Claim is structurally complete AND verifiable from the document | FR traceability, AC completeness, SP arithmetic, structural checks |
| SPEC-COMPLETE | A test or measurement method is specified, but runtime data is needed to confirm | NFR performance targets (latency, fps, throughput), scalability limits |
| NEEDS-RUNTIME | Claim cannot be verified at design time at all | Load test results, p95 latency under prod traffic, real-world storage usage |
| INCONCLUSIVE | Claim depends on an unresolved open question or external factor | Claims referencing OQ-XXX, vendor SLA, regulatory interpretation |
| FAIL | Claim is structurally invalid or contradicts other claims | Arithmetic errors, orphan references, circular dependencies |

NFR claims about latency, fps, throughput, or storage MUST NOT receive PASS.
They receive SPEC-COMPLETE (if a test method is specified) or NEEDS-RUNTIME.
`.trim();

const RESPONSE_SCHEMA = `
{
  "verdict": "PASS" | "SPEC-COMPLETE" | "NEEDS-RUNTIME" | "INCONCLUSIVE" | "FAIL",
  "rationale": "<one paragraph: why you reached this verdict>",
  "caveats": ["<short caveat>", "..."],
  "confidence": <number in [0, 1]>
}
`.trim();

export function buildJudgePrompt(req: JudgeRequest): BuiltJudgePrompt {
  const { judge, claim, context } = req;
  const judgeDescription =
    judge.kind === "genius"
      ? `Apply the ${judge.name} reasoning pattern to evaluate the claim.`
      : `Apply your ${judge.name} role expertise to evaluate the claim.`;

  const prompt = [
    `You are acting as a verification judge for a PRD.`,
    judgeDescription,
    PROMPT_DATA_NOTICE,
    "",
    ...claimBlock(claim),
    "",
    `<evidence>`,
    promptData(claim.evidence),
    `</evidence>`,
    "",
    contextSections(context),
    `<verdict_taxonomy>`,
    VERDICT_TAXONOMY,
    `</verdict_taxonomy>`,
    "",
    `Return EXACTLY ONE JSON object matching this schema and nothing else (no prose before or after, no markdown fences):`,
    "",
    RESPONSE_SCHEMA,
    "",
    `Constraints:`,
    `- Do NOT default to PASS. If you would assign PASS to every claim of this type, you are not doing your job.`,
    `- NFR claims (latency, throughput, fps, storage) MUST NOT receive PASS. Use SPEC-COMPLETE or NEEDS-RUNTIME.`,
    ...codebaseRules(context),
    `- "rationale" must be specific to THIS claim, not a generic rubric.`,
    `- "confidence" reflects how sure you are about the verdict, not how confident you are about the claim.`,
  ].join("\n");

  return {
    description: `Judge ${claim.claim_id} (${judge.kind}:${judge.name})`,
    subagent_type: agentSubagentType(judge),
    prompt,
  };
}

const BATCH_RESPONSE_SCHEMA = `
[
  {
    "claim_id": "<the id of one claim above>",
    "verdict": "PASS" | "SPEC-COMPLETE" | "NEEDS-RUNTIME" | "INCONCLUSIVE" | "FAIL",
    "rationale": "<one paragraph: why you reached this verdict for THIS claim>",
    "caveats": ["<short caveat>", "..."],
    "confidence": <number in [0, 1]>
  }
]
`.trim();

/** Line that opens each claim's id inside a `<claim>` block of a judge prompt. */
const CLAIM_ID_LINE = /^<claim>\nid: (.+)$/gm;

/**
 * One prompt for one judge over several claims: the PRD and the other
 * context are embedded ONCE, followed by one `<claim>`/`<evidence>` pair per
 * claim, and the judge returns one JSON array with one verdict per claim_id.
 *
 * Issue #119: the per-(judge × claim) prompt re-embedded the whole PRD in
 * every judge invocation (twelve copies of a 27k-token PRD in the audited
 * run). The claims a judge sees here are the ones it would have seen one by
 * one; only the transport changes.
 *
 * precondition:  `requests` is non-empty; every request names the same judge
 *                and carries the same `context` (they come from one
 *                planDocumentVerification call, which gives every request
 *                the same document excerpt and the same options); claim_ids
 *                are distinct.
 * postcondition: the prompt carries the context of `requests[0]` once and
 *                every claim in order; `claimIdsInJudgePrompt(prompt)` returns
 *                the claim_ids of `requests`, in the same order.
 */
export function buildBatchedJudgePrompt(
  requests: readonly JudgeRequest[],
): BuiltJudgePrompt {
  if (requests.length === 0) {
    throw new Error("buildBatchedJudgePrompt: no request to batch");
  }
  const { judge, context } = requests[0];
  for (const req of requests) {
    if (req.judge.kind !== judge.kind || req.judge.name !== judge.name) {
      throw new Error(
        `buildBatchedJudgePrompt: mixed judges (${judge.kind}:${judge.name} and ${req.judge.kind}:${req.judge.name})`,
      );
    }
    if (req.context.prd_excerpt !== context.prd_excerpt) {
      throw new Error("buildBatchedJudgePrompt: requests carry different PRD excerpts");
    }
  }
  const judgeDescription =
    judge.kind === "genius"
      ? `Apply the ${judge.name} reasoning pattern to evaluate each claim.`
      : `Apply your ${judge.name} role expertise to evaluate each claim.`;

  const claimBlocks = requests.flatMap(({ claim }) => [
    ...claimBlock(claim),
    `<evidence claim_id="${claim.claim_id}">`,
    promptData(claim.evidence),
    `</evidence>`,
    "",
  ]);

  const prompt = [
    `You are acting as a verification judge for a PRD.`,
    judgeDescription,
    `There are ${requests.length} claim(s). Judge each one on its own: a verdict on one claim must not depend on the verdict you give another.`,
    PROMPT_DATA_NOTICE,
    "",
    contextSections(context),
    ...claimBlocks,
    `<verdict_taxonomy>`,
    VERDICT_TAXONOMY,
    `</verdict_taxonomy>`,
    "",
    `Return EXACTLY ONE JSON array with one object per claim above, each carrying that claim's "claim_id", matching this schema and nothing else (no prose before or after, no markdown fences):`,
    "",
    BATCH_RESPONSE_SCHEMA,
    "",
    `Constraints:`,
    `- One object per claim_id listed above, no more, no less.`,
    `- Do NOT default to PASS. If you would assign PASS to every claim of a type, you are not doing your job.`,
    `- NFR claims (latency, throughput, fps, storage) MUST NOT receive PASS. Use SPEC-COMPLETE or NEEDS-RUNTIME.`,
    ...codebaseRules(context),
    `- Each "rationale" must be specific to its claim, not a generic rubric.`,
    `- "confidence" reflects how sure you are about the verdict, not how confident you are about the claim.`,
  ].join("\n");

  const ids = requests.map((r) => r.claim.claim_id);
  return {
    description: `Judge ${ids.length === 1 ? ids[0] : `${ids.length} claims`} (${judge.kind}:${judge.name})`,
    subagent_type: agentSubagentType(judge),
    prompt,
  };
}

/**
 * The claim_ids a judge prompt asks about, in prompt order.
 *
 * precondition:  `prompt` was built by buildJudgePrompt or
 *                buildBatchedJudgePrompt.
 * postcondition: one id per `<claim>` block; a host or a canned dispatcher
 *                that answers a batched prompt reads the ids it must answer
 *                for from here instead of re-parsing the prompt itself.
 */
export function claimIdsInJudgePrompt(prompt: string): readonly string[] {
  return [...prompt.matchAll(CLAIM_ID_LINE)].map((m) => m[1]);
}

/**
 * A claim as a judge reads it. Its id, type and section are the pipeline's
 * own; its text is the PRD's, given as prompt data: a text that holds a line
 * break and "id: FR-999" cannot add a claim line (CLAIM_ID_LINE) nor close
 * the block.
 */
function claimBlock(claim: JudgeRequest["claim"]): string[] {
  return [
    `<claim>`,
    `id: ${claim.claim_id}`,
    `type: ${claim.claim_type}`,
    `source_section: ${claim.source_section ?? "(unspecified)"}`,
    `text: ${promptData(claim.text)}`,
    `</claim>`,
  ];
}

/**
 * How a judge reads the codebase excerpts, when it is given some. Without
 * these rules a claim that names existing code reads as one that "depends on
 * an external factor", and an incomplete list reads as a proof of absence.
 * Code the claim takes for granted and no excerpt shows stays unproven: the
 * drafter then removes the name or says the change creates it. One word,
 * "shown", divides the names between the first rule and the third, whichever
 * excerpt shows them: when the first said "lists or states" and the third
 * "does not show", a judge set aside a file because only the accepted request
 * stated it (architect-os run 52637433064, FR-008 and AC-015).
 */
function codebaseRules({ codebase_excerpts }: JudgeRequest["context"]): string[] {
  return codebase_excerpts.length === 0 ? [] : [
    "- A file, directory or declaration is shown when <codebase_context> lists it or states that it exists, in the observations of the code or in the accepted request: either is enough. One that the request says is absent, or is to be created, is not shown. What is shown exists: relying on it is no reason for INCONCLUSIVE.",
    "- <codebase_context> is incomplete: that a name is not shown proves nothing, and is no reason for FAIL.",
    "- A claim that takes for existing a file, directory or declaration that is not shown gets the verdict INCONCLUSIVE, unless it is FAIL for another reason: name it in the rationale. A name the change creates needs no such proof.",
  ];
}

/** The PRD excerpt, the codebase and the memory excerpts a judge reads, each a data block; none when absent. */
function contextSections(context: JudgeRequest["context"]): string {
  const prdExcerpt = context.prd_excerpt ? dataBlock("prd_excerpt", context.prd_excerpt) + "\n\n" : "";
  const codebaseSection = context.codebase_excerpts.length ? dataBlock("codebase_context", context.codebase_excerpts) + "\n\n" : "";
  const memorySection = context.memory_excerpts.length ? dataBlock("memory_context", context.memory_excerpts) + "\n\n" : "";
  return prdExcerpt + codebaseSection + memorySection;
}
