import { expect, it } from "vitest";
import { DefineHandoffV1Schema } from "../index.js";

const requirement = { id: "FR-001", text: "Stop before publication with `--until ci`." };
const criterion = { id: "AC-001", text: "The command stops after CI (FR-001).", requirement_ids: ["FR-001"] };
const handoff = { version: 1, run_id: "run_define_v1", requirements: [requirement], acceptance: [criterion] };

it("accepts descriptive text and stable references in the v1 contract", () => {
  expect(DefineHandoffV1Schema.parse(handoff)).toEqual(handoff);
});

it.each([
  { version: 2 },
  { run_id: "" },
  { build: { command: "git push" } },
  { requirements: [] },
  { requirements: [{ ...requirement, args: ["--force"] }] },
  { requirements: [{ ...requirement, id: "AC-001" }] },
  { requirements: [{ ...requirement, id: "OLD-FR-001" }] },
  { requirements: [{ ...requirement, id: "FR-001-x" }] },
  { requirements: [{ ...requirement, id: "FR-1234567890" }] },
  { requirements: [{ ...requirement, text: " \n" }] },
  { requirements: [{ ...requirement, text: "..." }] },
  { requirements: [requirement, requirement] },
  { requirements: [requirement, { ...requirement, id: "NFR-001" }] },
  { acceptance: [] },
  { acceptance: [{ ...criterion, policy: "unrestricted" }] },
  { acceptance: [{ ...criterion, id: "FR-001" }] },
  { acceptance: [{ ...criterion, id: "OLD-AC-001" }] },
  { acceptance: [{ ...criterion, id: "AC-001-x" }] },
  { acceptance: [{ ...criterion, id: "AC-1234567890" }] },
  { acceptance: [{ ...criterion, text: "" }] },
  { acceptance: [{ ...criterion, text: "(FR-001)." }] },
  { acceptance: [criterion, criterion] },
  { acceptance: [{ ...criterion, requirement_ids: [] }] },
  { acceptance: [{ ...criterion, requirement_ids: ["FR-001", "FR-001"] }] },
  { acceptance: [{ ...criterion, requirement_ids: ["FR-001", "FR-002"] }] },
])("refuses an incompatible handoff %j", change => {
  expect(DefineHandoffV1Schema.safeParse({ ...handoff, ...change }).success).toBe(false);
});

it("accepts both identifier lengths supported by the document parser", () => {
  const payload = {
    ...handoff,
    requirements: [
      { id: "FR-1", text: "Keep one receipt." },
      { id: "NFR-123456789", text: "Record its digest." },
    ],
    acceptance: [
      { id: "AC-1", text: "Test the receipt.", requirement_ids: ["FR-1"] },
      { id: "AC-123456789", text: "Test the digest.", requirement_ids: ["NFR-123456789"] },
    ],
  };
  expect(DefineHandoffV1Schema.parse(payload)).toEqual(payload);
});

it.each(["OLD-FR-001", "FR-001-extra"])("rejects a mirrored malformed requirement ID %s", id => {
  expect(DefineHandoffV1Schema.safeParse({
    ...handoff,
    requirements: [{ ...requirement, id }],
    acceptance: [{ ...criterion, requirement_ids: [id] }],
  }).success).toBe(false);
});

it.each([
  [{ requirements: [requirement, requirement] }, "Define identifiers must be unique: FR-001."],
  [{ acceptance: [criterion, criterion] }, "Define identifiers must be unique: AC-001."],
  [{ acceptance: [criterion, { ...criterion, id: "AC-002" }, criterion, { ...criterion, id: "AC-002" }, criterion] },
    "Define identifiers must be unique: AC-001, AC-002."],
  [{ acceptance: [{ ...criterion, requirement_ids: ["FR-001", "FR-001"] }] }, "These criteria repeat a requirement reference: AC-001."],
  [{ acceptance: [{ ...criterion, requirement_ids: ["FR-001", "FR-002"] }] }, "These requirements are referenced and never defined: FR-002."],
  [{ requirements: [requirement, { ...requirement, id: "NFR-002" }] }, "These requirements have no acceptance criterion: NFR-002."],
  // One issue per rule, naming everything that breaks it.
  [{ acceptance: [{ ...criterion, requirement_ids: ["FR-001", "FR-001"] }, { ...criterion, id: "AC-002" }, { ...criterion, id: "AC-003", requirement_ids: ["FR-001", "FR-001"] }] },
    "These criteria repeat a requirement reference: AC-001, AC-003."],
  [{ acceptance: [{ ...criterion, requirement_ids: ["FR-001", "FR-003", "FR-002"] }, { ...criterion, id: "AC-002", requirement_ids: ["FR-003"] }] },
    "These requirements are referenced and never defined: FR-003, FR-002."],
  [{ requirements: [requirement, { ...requirement, id: "NFR-002" }, { ...requirement, id: "FR-003" }] },
    "These requirements have no acceptance criterion: NFR-002, FR-003."],
  [{ requirements: [{ ...requirement, text: "FR-001." }] }, "The definition states nothing in prose."],
] as const)("gives the contract diagnostic for %j", (change, message) => {
  const parsed = DefineHandoffV1Schema.safeParse({ ...handoff, ...change });
  expect(parsed.error?.issues).toContainEqual(expect.objectContaining({ code: "custom", message }));
});

it("says how a criterion names its requirement when it names none", () => {
  const parsed = DefineHandoffV1Schema.safeParse({ ...handoff, acceptance: [{ ...criterion, requirement_ids: [] }] });
  expect(parsed.error?.issues[0]).toMatchObject({
    path: ["acceptance", 0, "requirement_ids"], message: "names no requirement; end the criterion with a reference, e.g. (FR-001) or (NFR-001)",
  });
});
