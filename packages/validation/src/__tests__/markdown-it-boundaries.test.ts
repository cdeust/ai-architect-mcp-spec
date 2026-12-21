import { describe, expect, it } from "vitest";
import { requestLead } from "../request-lead.js";
import { requirementDefinitions } from "../hard-output-rules/rules/requirement-definitions.js";

describe("requestLead at HTML block boundaries", () => {
  // markdown-it 15.1.0, HTML_SEQUENCES in dist/markdown-it.mjs. A non-breaking
  // space is text, both after a tag name and after an otherwise complete tag.
  it.each([
    ["div", "<div\u00a0class=x> Add SSO."],
    ["pre", "<pre\u00a0class=x> Add SSO."],
    ["span", "Add SSO."],
  ])("keeps the first paragraph when a non-breaking space interrupts the %s block", (tag, paragraph) => {
    const lead = (space: string) => {
      const open = tag === "span" ? "<span>" + space : `<${tag}${space}class=x>`;
      return requestLead(`${open}\nAdd SSO.\n</${tag}>\n\nLater.`);
    };
    expect(lead(" ")).toEqual({ paragraph: "Later." });
    expect(lead("\t")).toEqual({ paragraph: "Later." });
    expect(lead("\u00a0")).toEqual({ paragraph });
  });
});

it("shares table completion across a document and starts fresh for the next document", () => {
  // markdown-it 15.1.0, table() in dist/markdown-it.mjs allows 100,000
  // missing cells per document. Two tables of 500 rows each omit 100
  // metadata cells per row. The last definition fits exactly.
  const table = (id: string) => [
    "ID|Statement" + "|Status".repeat(100),
    "-|-" + "|-".repeat(100),
    ...Array<string>(499).fill("note|context"),
    `${id}|Export`,
  ].join("\n");
  const next = "ID|Statement|Status\n-|-|-\nFR-003|Read|Done\nFR-004|Write";
  const complete = { id: "FR-003", text: "Read" };
  const sparse = { id: "FR-004", text: "Write" };

  expect(requirementDefinitions([table("FR-001"), table("FR-002"), next].join("\n\n"))).toEqual([
    { id: "FR-001", text: "Export" },
    { id: "FR-002", text: "Export" },
    complete,
  ]);
  expect(requirementDefinitions(next)).toEqual([complete, sparse]);
});
