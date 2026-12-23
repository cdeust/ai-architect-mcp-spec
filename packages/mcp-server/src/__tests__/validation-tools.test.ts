/**
 * MCP contract of `validate_prd_section` and `validate_prd_document`, over a
 * real MCP Client and an in-memory transport against the production
 * registration: what each declares of itself, and that each checks what it is
 * given, with the symbols and the page the host asks for.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PRDContextSchema, SectionTypeSchema } from "@prd-gen/core";
import { MAX_RESPONSE_CHARS } from "@prd-gen/orchestration";
import { validateDocument, validateSection } from "@prd-gen/validation";
import { REPORT_PAGING_DESCRIPTION } from "../page-validation-report.js";
import { KnownSymbolsSchema } from "../symbol-check.js";
import { registerValidationTools } from "../validation-tools.js";

let client: Client;
let handles: ReturnType<typeof registerValidationTools>;

beforeAll(async () => {
  const server = new McpServer({ name: "test", version: "0" });
  handles = registerValidationTools(server);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: "c", version: "0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
});

afterAll(async () => {
  await client.close();
});

type Tool = keyof typeof handles;
type ToolResult = { content: Array<{ type: string; text: string }>; isError?: boolean };

/** The report a tool answers, and whether it is an error. */
async function call(name: Tool, args: Record<string, unknown>) {
  const { content, isError } = (await client.callTool({ name, arguments: args })) as ToolResult;
  return { isError: isError === true, text: content[0]!.text };
}
const reportOf = async (name: Tool, args: Record<string, unknown>) => JSON.parse((await call(name, args)).text);

/** Each story depends on itself: one violation each. */
const STORIES = [1, 2, 3].map((n) => `- STORY-${n}: as a user I want to sign in. Depends On: STORY-${n}\n`).join("") + "\nCall `Ghost.run()`.";
const known_symbols = ["Reader.read"];
const unchecked = <T extends object>({ checkedAt: _checkedAt, __page: _page, symbolExistence: _symbols, ...report }: T & Record<string, unknown>) => report;

describe("the validation tools, over MCP", () => {
  it("are registered under their names, read-only, with the size of their longest result", async () => {
    const { tools } = await client.listTools();
    // Each handle is the tool of its name: the prompts read its description there.
    expect(Object.entries(handles).map(([name, { description }]) => [name, description])).toEqual(tools.map(({ name, description }) => [name, description]));
    const paging = {
      known_symbols: expect.objectContaining({ type: "array", description: KnownSymbolsSchema.description }),
      item_offset: expect.objectContaining({
        type: "integer", minimum: 0, default: 0,
        description: "Index of the first report item (violations, then unresolved symbols) of the page to return",
      }),
    };
    const shown = { annotations: { readOnlyHint: true }, _meta: { "anthropic/maxResultSizeChars": MAX_RESPONSE_CHARS } };
    const type = (description: string) => expect.objectContaining({ type: "string", enum: [...SectionTypeSchema.options], description });
    expect(tools).toEqual([
      expect.objectContaining({
        ...shown, name: "validate_prd_section",
        description: "Run deterministic Hard Output Rules validation on a single PRD section. Returns violations found — zero LLM calls, pure regex/parsing." +
          REPORT_PAGING_DESCRIPTION,
        inputSchema: expect.objectContaining({
          required: ["content", "section_type"],
          properties: {
            content: { type: "string", description: "The markdown content of the PRD section" },
            section_type: type("The type of PRD section being validated"), ...paging,
          },
        }),
      }),
      expect.objectContaining({
        ...shown, name: "validate_prd_document",
        description: "Run full document validation including cross-section checks (SP arithmetic, AC numbering, FR-AC coverage, test traceability). Returns comprehensive validation report." +
          REPORT_PAGING_DESCRIPTION,
        inputSchema: expect.objectContaining({
          required: ["sections"],
          properties: {
            sections: {
              type: "array", description: "Array of PRD sections to validate",
              items: expect.objectContaining({
                required: ["type", "content"],
                properties: { type: type("Section type"), content: { type: "string", description: "Section content" } },
              }),
            },
            prd_context: {
              type: "string", enum: [...PRDContextSchema.options],
              description: "The kind of the PRD. A cross-section check that only a section this kind does not have can satisfy is left out, unless the document holds that section: a proposal or a poc has no testing section, so its criteria name no test. Without it, every check applies.",
            },
            ...paging,
          },
        }),
      }),
    ]);
  });

  const cases: Array<[Tool, Record<string, unknown>, object]> = [
    ["validate_prd_section", { content: STORIES, section_type: "user_stories" }, validateSection(STORIES, "user_stories")],
    ["validate_prd_document", { sections: [{ type: "user_stories", content: STORIES }] }, validateDocument([{ type: "user_stories", content: STORIES }])],
  ];

  it.each(cases)("%s answers the report of its validator, with the symbols of the graph when it is given one", async (name, args, expected) => {
    const plain = await reportOf(name, args);
    expect(plain.violations.length).toBeGreaterThanOrEqual(3);
    expect(unchecked(plain)).toEqual(unchecked(expected as Record<string, unknown>));
    expect(plain.symbolExistence).toBeUndefined();
    const checked = await reportOf(name, { ...args, known_symbols });
    expect(checked.symbolExistence).toMatchObject({ knownSymbols: 1, unresolvedSymbols: [{ symbol: "Ghost.run" }] });
  });

  it("holds a PRD to the checks its kind can satisfy: a proposal has no testing section, a feature has one", async () => {
    const sections = [
      { type: "requirements", content: "| ID | Requirement |\n|---|---|\n| FR-001 | The button copies the text. |\n| FR-002 | The page shows the count. |" },
      { type: "acceptance_criteria", content: "- AC-001: Given a text, when the user copies it, then the clipboard holds it (FR-001)." },
    ];
    const coverage = async (args: object) => (await reportOf("validate_prd_document", { sections, ...args })).violations
      .map(({ rule }: { rule: string }) => rule).filter((rule: string) => rule.endsWith("_to_ac_coverage") || rule.endsWith("_to_test_coverage"));
    expect(await coverage({ prd_context: "proposal" })).toEqual(["fr_to_ac_coverage"]);
    expect(await coverage({ prd_context: "feature" })).toEqual(["fr_to_ac_coverage", "ac_to_test_coverage"]);
    expect(await coverage({})).toEqual(["fr_to_ac_coverage", "ac_to_test_coverage"]);
    // A `tiny` run plans a testing section whatever the kind: the document that holds one is held to it.
    const tested = (content: string) => coverage({ prd_context: "proposal", sections: [...sections, { type: "testing", content }] });
    expect(await tested("Replay the copy.")).toEqual(["fr_to_ac_coverage", "ac_to_test_coverage"]);
    expect(await tested("Replay AC-001.")).toEqual(["fr_to_ac_coverage"]);
  });

  it.each(cases)("%s answers the page asked for, and refuses an offset no report has", async (name, args) => {
    const { __page: { total } } = await reportOf(name, args);
    expect((await reportOf(name, { ...args, item_offset: 1 })).__page).toMatchObject({ offset: 1, count: total - 1, total });
    expect(await call(name, { ...args, item_offset: total })).toMatchObject({ isError: true, text: expect.stringContaining("out of range") });
    for (const item_offset of [-1, 0.5]) expect(await call(name, { ...args, item_offset })).toMatchObject({ isError: true, text: expect.stringContaining("item_offset") });
  });
});
