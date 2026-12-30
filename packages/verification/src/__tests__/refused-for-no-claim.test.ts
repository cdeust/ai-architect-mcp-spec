/**
 * Two claims no text made, each refused by its judge, in one Define of
 * architect-os (step launcher-root-proven, replayed on 2026-12-30): they were
 * the only refusals of its first review, and a revision was spent on them.
 * The texts are those of that document.
 */
import { expect, it } from "vitest";
import { extractClaimsFromDocument } from "../claim-extractor.js";
import { extractClaimSpansFromDocument } from "../claim-spans.js";

const DATA_MODEL = `## Data Model

The change stores nothing. It adds no table, no type, no enum, no index, no migration and no file format, so this section holds no DDL statement: no CREATE TYPE and no CREATE TABLE exists to be referenced. The data of the change is a set of path values computed in memory when a module is loaded, described below. Source: user-request.

- **A new type for the launcher checkout** (a branded string or a record with the root and the manifest). Rejected: FR-002 keeps the constant a string exported under the same name;`;

const NOT_AFFECTED = `### Security areas not affected

- **Sandbox execution and \`PKG\`.** \`packages/sandbox/src/code-tool.ts\` is not edited, so what the sandbox may run or read is unchanged.
- **Hosted build verification.** \`verifyHostedCommit\` loads the source file and receives the value it receives today.
- **Receipt format and authority checks.** The shape of the receipt and every other check of the reader are outside the change (FR-005).`;

it("makes no claim of a data model that declares nothing, nor of the shape of a receipt, and keeps the claims beside them", () => {
  const document = [
    { type: "data_model", content: DATA_MODEL },
    { type: "security_considerations", content: `### Secrets handling\n\nThe change reads no secrets.\n\n${NOT_AFFECTED}` },
  ] as const;
  expect(extractClaimsFromDocument(document).map(({ claim_id, evidence }) => [claim_id, evidence])).toEqual([["SEC-01-SECRETS", "The change reads no secrets."]]);
  expect(extractClaimSpansFromDocument(document).map(({ claim_id }) => claim_id)).toEqual(["SEC-01-SECRETS"]);
});
