import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import {
  projectAcceptanceVerdicts,
  readReviewAuthority,
  ReviewIdSchema,
  type StepReviewRecord,
  type VerifiedPlan,
} from "../implementation-review.js";

const hash = (input: string) => createHash("sha256").update(input).digest("hex");
const plan: VerifiedPlan = {
  version: 1, run_id: "run_review_fixture", define_sha256: hash("define"), proposal_sha256: hash("proposal"),
  plan_sha256: hash("plan"),
  proposal: { step: "delivery", objective: "Retain receipts.", verification: "Compare bytes.", acceptance_ids: ["AC-001"] },
};

function authority() {
  const files = { "brief.md": "Retain receipts.\n", "step.json": "{}\n", "scout.receipts.md": "Compare bytes.\n" };
  const policy = "owner policy\n";
  const manifest = {
    version: 1,
    run_id: plan.run_id,
    step: plan.proposal.step,
    source_sha256: { define: plan.define_sha256, proposal: plan.proposal_sha256, policy: hash(policy) },
    files_sha256: Object.fromEntries(Object.entries(files).map(([name, text]) => [name, hash(text)])),
  };
  return {
    version: 1, review_id: "candidate", repository_id: "project",
    base_revision: "1".repeat(40), reviewed_revision: "2".repeat(40), manifest, policy, files,
    decision: { version: 1, decision: "approve", approval_sha256: hash(JSON.stringify(manifest)) },
  };
}

it("binds an independent approval to the authoritative plan and all bytes", () => {
  const value = authority();
  expect(readReviewAuthority(value, value.review_id, plan)).toEqual(value);
});

type Authority = ReturnType<typeof authority>;
const tampering: Record<string, (value: Authority) => void> = {
  "wrong authority version": value => { value.version = 2; },
  "wrong manifest version": value => { value.manifest.version = 2; },
  "wrong decision version": value => { value.decision.version = 2; },
  "refused decision": value => { value.decision.decision = "refuse"; },
  "empty repository identity": value => { value.repository_id = ""; },
  "wrong run": value => { value.manifest.run_id = "run_wrong_fixture"; },
  "wrong step": value => { value.manifest.step = "release"; },
  "wrong Define": value => { value.manifest.source_sha256.define = hash("other Define"); },
  "wrong proposal": value => { value.manifest.source_sha256.proposal = hash("other proposal"); },
  "rewritten policy": value => { value.policy += "other policy"; },
  "different input bytes": value => { value.files["brief.md"] += "extra prose"; },
  "missing approved input": value => { Reflect.deleteProperty(value.files, "scout.receipts.md"); },
  "unlisted input": value => { Object.assign(value.files, { "scout.extra.md": "extra" }); },
  "substituted input with the same count": value => {
    Reflect.deleteProperty(value.files, "scout.receipts.md");
    Object.assign(value.files, { "scout.extra.md": "extra" });
  },
  "missing brief digest": value => {
    delete value.manifest.files_sha256["brief.md"];
    Reflect.deleteProperty(value.files, "brief.md");
  },
  "missing Step digest and input": value => {
    delete value.manifest.files_sha256["step.json"];
    Reflect.deleteProperty(value.files, "step.json");
  },
  "unsafe input name": value => {
    Object.assign(value.files, { "../brief.md": "extra" });
    value.manifest.files_sha256["../brief.md"] = hash("extra");
  },
  "decorated input name": value => {
    Object.assign(value.files, { "brief.md.bak": "extra" });
    value.manifest.files_sha256["brief.md.bak"] = hash("extra");
  },
  "missing mandatory digest": value => { delete value.manifest.files_sha256["step.json"]; },
  "path-like revision": value => { value.reviewed_revision = "refs/heads/main"; },
  "discarded reserved key": value => {
    value.files = { ...value.files, ...JSON.parse('{"__proto__":"hidden"}') };
    expect(Object.hasOwn(value.files, "__proto__")).toBe(true);
  },
};

it.each(Object.entries(tampering))("refuses %s even with a refreshed manifest approval", (_case, alter) => {
  const value = authority();
  alter(value);
  value.decision.approval_sha256 = hash(JSON.stringify(value.manifest));
  expect(readReviewAuthority(value, value.review_id, plan)).toBeUndefined();
});

it("requires the approval of the architect-os manifest JSON without a trailing newline", () => {
  const value = authority();
  value.decision.approval_sha256 = hash(JSON.stringify(value.manifest) + "\n");
  expect(readReviewAuthority(value, value.review_id, plan)).toBeUndefined();
});

it("accepts full SHA-256 Git revisions and refuses digest decorations", () => {
  const value = { ...authority(), base_revision: "a".repeat(64), reviewed_revision: "b".repeat(64) };
  expect(readReviewAuthority(value, value.review_id, plan)).toEqual(value);
  for (const revision of ["0".repeat(39), "0".repeat(41), "0".repeat(63), "0".repeat(65), "A".repeat(40)]) {
    expect(readReviewAuthority({ ...value, reviewed_revision: revision }, value.review_id, plan)).toBeUndefined();
  }
});

it("validates the opaque review selector at its full allowed length", () => {
  for (const usable of ["a", "9", "receipt-2", "0" + "a".repeat(62)]) {
    expect(ReviewIdSchema.parse(usable)).toBe(usable);
  }
  for (const refused of ["", "-a", "Upper", "a/b", "a\n", "a".repeat(64)]) {
    expect(ReviewIdSchema.safeParse(refused).success).toBe(false);
  }
});

it("refuses a request that names a different authority record", () => {
  const value = authority();
  expect(readReviewAuthority(value, "other", plan)).toBeUndefined();
});

it.each(["prefix" + plan.define_sha256, plan.define_sha256 + "suffix"])(
  "refuses decorated source fingerprints even when the caller supplies the same value",
  define_sha256 => {
    const value = authority();
    value.manifest.source_sha256.define = define_sha256;
    value.decision.approval_sha256 = hash(JSON.stringify(value.manifest));
    expect(readReviewAuthority(value, value.review_id, { ...plan, define_sha256 })).toBeUndefined();
  },
);

const multiPlan: VerifiedPlan = {
  ...plan,
  proposal: { ...plan.proposal, acceptance_ids: ["AC-001", "AC-002", "AC-003"] },
};

function passedStepRecord(base = authority()): StepReviewRecord {
  return {
    step: base.manifest.step,
    tree: { commit: base.base_revision },
    inputs: { ...base.manifest.files_sha256 },
    outcome: "passed",
    reviews: [
      {
        name: "correctness",
        verdict: "accept",
        criteria: [
          { id: "AC-001", status: "met" },
          { id: "AC-002", status: "met" },
          { id: "AC-003", status: "met" },
        ],
      },
      {
        name: "security",
        verdict: "accept",
        criteria: [
          { id: "AC-001", status: "met" },
          { id: "AC-002", status: "met" },
          { id: "AC-003", status: "met" },
        ],
      },
    ],
  };
}

// spec-slice: verdict-return (docs/diagrams/spec-slice.json: this test proves the capability)
it("binds delivered Step verdicts to the approved authority and projects acceptance statuses conservatively", () => {
  const base = authority();
  const withVerdicts = { ...base, step_record: passedStepRecord(base) };
  expect(readReviewAuthority(withVerdicts, withVerdicts.review_id, multiPlan)).toEqual(withVerdicts);

  const defineAcceptance = [
    { id: "AC-001", text: "First." },
    { id: "AC-002", text: "Second." },
    { id: "AC-003", text: "Third." },
    { id: "AC-004", text: "Out of plan scope." },
  ];

  // Without step_record: every criterion stays evidence_required.
  expect(projectAcceptanceVerdicts(defineAcceptance, multiPlan.proposal.acceptance_ids)).toEqual(
    defineAcceptance.map(c => ({ ...c, status: "evidence_required" })),
  );

  // Passing Step: every Plan criterion becomes met; Define criteria outside Plan scope stay evidence_required.
  expect(
    projectAcceptanceVerdicts(defineAcceptance, multiPlan.proposal.acceptance_ids, withVerdicts.step_record),
  ).toEqual([
    { id: "AC-001", text: "First.", status: "met" },
    { id: "AC-002", text: "Second.", status: "met" },
    { id: "AC-003", text: "Third.", status: "met" },
    { id: "AC-004", text: "Out of plan scope.", status: "evidence_required" },
  ]);

  // Refused Step: unmet overrides met/not_established, and a refused Step never projects met.
  const refusedRecord: StepReviewRecord = {
    ...passedStepRecord(base),
    outcome: "refused",
    reviews: [
      {
        name: "a",
        verdict: "accept",
        criteria: [
          { id: "AC-001", status: "met" },
          { id: "AC-002", status: "met" },
          { id: "AC-003", status: "not_established" },
        ],
      },
      {
        name: "r-1",
        verdict: "request_changes",
        criteria: [
          { id: "AC-001", status: "met" },
          { id: "AC-002", status: "unmet" },
          { id: "AC-003", status: "unmet" },
        ],
      },
      {
        name: "a" + "b".repeat(31),
        verdict: "invalid",
      },
    ],
  };
  const refusedAuthority = { ...base, step_record: refusedRecord };
  expect(readReviewAuthority(refusedAuthority, refusedAuthority.review_id, multiPlan)).toEqual(refusedAuthority);
  expect(projectAcceptanceVerdicts(defineAcceptance, multiPlan.proposal.acceptance_ids, refusedRecord)).toEqual([
    { id: "AC-001", text: "First.", status: "not_established" },
    { id: "AC-002", text: "Second.", status: "unmet" },
    { id: "AC-003", text: "Third.", status: "unmet" },
    { id: "AC-004", text: "Out of plan scope.", status: "evidence_required" },
  ]);

  // Refused Step whose only review is invalid: accepted by authority, every criterion stays evidence_required.
  const onlyInvalidRecord: StepReviewRecord = {
    ...passedStepRecord(base),
    outcome: "refused",
    reviews: [{ name: "broken", verdict: "invalid" }],
  };
  const onlyInvalidAuthority = { ...base, step_record: onlyInvalidRecord };
  expect(readReviewAuthority(onlyInvalidAuthority, onlyInvalidAuthority.review_id, multiPlan)).toEqual(onlyInvalidAuthority);
  expect(projectAcceptanceVerdicts(defineAcceptance, multiPlan.proposal.acceptance_ids, onlyInvalidRecord)).toEqual(
    defineAcceptance.map(c => ({ ...c, status: "evidence_required" })),
  );

  // Empty Plan acceptance_ids: a valid review omits criteria and is accepted; supplying criteria is refused.
  const emptyPlan: VerifiedPlan = { ...plan, proposal: { ...plan.proposal, acceptance_ids: [] } };
  const noCriteriaAuthority = {
    ...base,
    step_record: { ...passedStepRecord(base), reviews: [{ name: "correctness", verdict: "accept" as const }] },
  };
  expect(readReviewAuthority(noCriteriaAuthority, noCriteriaAuthority.review_id, emptyPlan)).toEqual(noCriteriaAuthority);
  expect(readReviewAuthority(withVerdicts, withVerdicts.review_id, emptyPlan)).toBeUndefined();

  // Defense in depth: projectAcceptanceVerdicts never returns met for not_established even on a passed record.
  expect(
    projectAcceptanceVerdicts(
      [{ id: "AC-001" }],
      ["AC-001"],
      { ...passedStepRecord(base), reviews: [{ name: "r1", verdict: "accept", criteria: [{ id: "AC-001", status: "not_established" }] }] },
    ),
  ).toEqual([{ id: "AC-001", status: "not_established" }]);

  // Passing-vs-not_established precedence when no review says unmet.
  const partialRefused: StepReviewRecord = {
    ...passedStepRecord(base),
    outcome: "refused",
    reviews: [
      { name: "r1", verdict: "accept", criteria: [{ id: "AC-001", status: "met" }] },
      { name: "r2", verdict: "request_changes", criteria: [{ id: "AC-001", status: "not_established" }] },
    ],
  };
  expect(projectAcceptanceVerdicts([{ id: "AC-001" }], ["AC-001"], partialRefused)).toEqual([
    { id: "AC-001", status: "not_established" },
  ]);
});

const stepRecordTampering: Record<string, (record: Record<string, unknown>) => void> = {
  "wrong step name": record => { record.step = "other"; },
  "wrong base commit": record => { (record.tree as Record<string, unknown>).commit = "9".repeat(40); },
  "short base commit": record => { (record.tree as Record<string, unknown>).commit = "1".repeat(39); },
  "unknown field on step_record": record => { record.extra = true; },
  "unknown field on tree": record => { (record.tree as Record<string, unknown>).clean = true; },
  "missing input digest": record => { delete (record.inputs as Record<string, unknown>)["scout.receipts.md"]; },
  "extra input digest": record => { (record.inputs as Record<string, unknown>)["scout.extra.md"] = hash("x"); },
  "substituted input digest with same count": record => {
    delete (record.inputs as Record<string, unknown>)["scout.receipts.md"];
    (record.inputs as Record<string, unknown>)["scout.extra.md"] = hash("x");
  },
  "mismatched input digest": record => { (record.inputs as Record<string, unknown>)["brief.md"] = hash("other"); },
  "reserved __proto__ key in inputs": record => {
    record.inputs = { ...(record.inputs as Record<string, unknown>), ...JSON.parse(`{"__proto__":"${hash("x")}"}`) };
  },
  "empty reviews list": record => { record.reviews = []; },
  "duplicate review name": record => {
    const first = (record.reviews as unknown[])[0];
    record.reviews = [first, structuredClone(first)];
  },
  "empty review criteria array": record => {
    ((record.reviews as Array<Record<string, unknown>>)[0]!).criteria = [];
  },
  "valid review omitting criteria when plan has acceptance ids": record => {
    delete ((record.reviews as Array<Record<string, unknown>>)[1]!).criteria;
  },
  "valid review missing one plan criterion": record => {
    ((record.reviews as Array<Record<string, unknown>>)[0]!).criteria = [
      { id: "AC-001", status: "met" },
      { id: "AC-002", status: "met" },
    ];
  },
  "valid review with reordered plan criteria": record => {
    ((record.reviews as Array<Record<string, unknown>>)[0]!).criteria = [
      { id: "AC-002", status: "met" },
      { id: "AC-001", status: "met" },
      { id: "AC-003", status: "met" },
    ];
  },
  "invalid review carrying criteria": record => {
    record.outcome = "refused";
    record.reviews = [{ name: "bad", verdict: "invalid", criteria: [{ id: "AC-001", status: "unmet" }] }];
  },
  "passed outcome with request_changes review": record => {
    record.reviews = [{
      name: "r1",
      verdict: "request_changes",
      criteria: [
        { id: "AC-001", status: "met" },
        { id: "AC-002", status: "met" },
        { id: "AC-003", status: "met" },
      ],
    }];
  },
  "passed outcome with invalid review": record => {
    record.reviews = [{ name: "r1", verdict: "invalid" }];
  },
  "passed outcome with unmet criterion": record => {
    record.reviews = [{
      name: "r1",
      verdict: "accept",
      criteria: [
        { id: "AC-001", status: "met" },
        { id: "AC-002", status: "unmet" },
        { id: "AC-003", status: "met" },
      ],
    }];
  },
  "passed outcome with not_established criterion": record => {
    record.reviews = [{
      name: "r1",
      verdict: "accept",
      criteria: [
        { id: "AC-001", status: "met" },
        { id: "AC-002", status: "not_established" },
        { id: "AC-003", status: "met" },
      ],
    }];
  },
  "duplicate criterion id in one review": record => {
    record.reviews = [{
      name: "r1",
      verdict: "accept",
      criteria: [
        { id: "AC-001", status: "met" },
        { id: "AC-001", status: "met" },
        { id: "AC-003", status: "met" },
      ],
    }];
  },
  "criterion id outside plan scope": record => {
    record.reviews = [{
      name: "r1",
      verdict: "accept",
      criteria: [
        { id: "AC-001", status: "met" },
        { id: "AC-002", status: "met" },
        { id: "AC-999", status: "met" },
      ],
    }];
  },
  "empty review name": record => { ((record.reviews as Array<Record<string, unknown>>)[0]!).name = ""; },
  "digit-leading review name": record => { ((record.reviews as Array<Record<string, unknown>>)[0]!).name = "1a"; },
  "hyphen-leading review name": record => { ((record.reviews as Array<Record<string, unknown>>)[0]!).name = "-a"; },
  "uppercase review name": record => { ((record.reviews as Array<Record<string, unknown>>)[0]!).name = "Rev"; },
  "underscore review name": record => { ((record.reviews as Array<Record<string, unknown>>)[0]!).name = "a_b"; },
  "overlong review name": record => { ((record.reviews as Array<Record<string, unknown>>)[0]!).name = "a".repeat(33); },
  "newline in review name": record => { ((record.reviews as Array<Record<string, unknown>>)[0]!).name = "a\nb"; },
};

it.each(Object.entries(stepRecordTampering))("refuses step_record with %s", (_case, alter) => {
  const base = authority();
  const record = passedStepRecord(base) as unknown as Record<string, unknown>;
  alter(record);
  expect(readReviewAuthority({ ...base, step_record: record }, base.review_id, multiPlan)).toBeUndefined();
});
