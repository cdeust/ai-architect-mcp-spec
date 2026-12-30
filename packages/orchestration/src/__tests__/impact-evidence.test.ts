import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { DefineGroundingSchema, groundingDraft, groundingExcerpts, groundingProof, ImpactEvidenceInputSchema, projectImpact } from "../impact-evidence.js";

describe("hosted Define observations", () => {
  const symbol = { qualified_name: "billing.ts::total", file_path: "billing.ts", match_mode: "exact_name" };
  const packet = {
    commit: "a".repeat(40), tree: "b".repeat(40),
    producer: { version: "0.15.0", binary_sha256: "c".repeat(64) },
    graph_stats: { nodes: 42, edges: 21, communities: 2, processes: 1 },
    matched_symbols: [symbol],
  };
  it("takes every match and every path of a large request, whatever their number and their length", () => {
    const large = {
      ...packet,
      matched_symbols: Array.from({ length: 500 }, (_, i) => ({ ...symbol, qualified_name: "界".repeat(500) + i, file_path: "src/" + "d/".repeat(300) + i })),
      matched_paths: Array.from({ length: 5_000 }, (_, i) => `src/${"d/".repeat(300)}${i}.ts`),
    };
    expect(DefineGroundingSchema.parse(large)).toEqual(large);
  });

  it("takes a producer version of any length, in a Define packet and in impact evidence", () => {
    const version = "0.17.0+" + "é".repeat(5_000);
    const define = { ...packet, producer: { ...packet.producer, version } };
    expect(DefineGroundingSchema.parse(define)).toEqual(define);
    const input = fixture("src/billing.ts");
    const produced = { ...input.evidence, producer: { ...input.evidence.producer, version: version.slice(0, 1_000) } };
    expect(ImpactEvidenceInputSchema.safeParse({ ...input, evidence: produced }).success).toBe(true);
    for (const empty of ["", 1]) expect(DefineGroundingSchema.safeParse({ ...packet, producer: { ...packet.producer, version: empty } }).success).toBe(false);
  });

  it("takes as the digest of the producer 64 hexadecimal digits and nothing around them, in both packets", () => {
    const input = fixture("src/billing.ts");
    const taken = (binary_sha256: string) => [
      DefineGroundingSchema.safeParse({ ...packet, producer: { ...packet.producer, binary_sha256 } }).success,
      ImpactEvidenceInputSchema.safeParse({ ...input, evidence: { ...input.evidence, producer: { ...input.evidence.producer, binary_sha256 } } }).success,
    ];
    const digest = "0123456789abcdef".repeat(4);
    expect(taken(digest)).toEqual([true, true]);
    for (const wrong of ["f" + digest, digest + "f", "sha256:" + digest, digest + "\n", digest.slice(1), digest.toUpperCase(), ""])
      expect(taken(wrong), JSON.stringify(wrong)).toEqual([false, false]);
  });

  it("keeps the bytes and the digests of a packet without paths as they were before it could hold them", () => {
    const sha = (text: string) => createHash("sha256").update(text).digest("hex");
    const value = DefineGroundingSchema.parse(packet);
    expect(JSON.stringify(value)).toBe(JSON.stringify(packet));
    // Read from the version before matched_paths (d6368bf1).
    expect(groundingProof(value)).toEqual({ define_grounding_sha256: "5b4e236a153c288589c96154ea4fcc2a74427f6199d69ecc41b845d63317c1c3" });
    expect(sha(groundingDraft(value))).toBe("a73289fe5dc441c7d8f725ac00db824c975f8c657b8ac70d0ca7e01e2f1a9be5");
    expect(sha(JSON.stringify(groundingExcerpts("Add a total to the bill.", value)))).toBe("762893d86b29508a53056e36b8c781b6ba49edf96caaee63bc025057bc32ad6d");
  });

  it("carries the paths Codebase proved, last, to the drafter, the judges and the digest", () => {
    // A directory ends with a slash, as prepare_prd_input writes it (Codebase 0.17.0, tests/intent_selection.rs).
    const proven = { ...packet, matched_paths: ["features/steps/", "cucumber.mjs", "docs/équipe.md"] };
    const value = DefineGroundingSchema.parse({ matched_paths: proven.matched_paths, ...packet });
    const bytes = JSON.stringify(proven);
    expect(JSON.stringify(value)).toBe(bytes);
    expect(groundingProof(value)).toEqual({ define_grounding_sha256: createHash("sha256").update(bytes).digest("hex") });
    expect(groundingDraft(value)).toContain(bytes);
    expect(groundingExcerpts("Add a total to the bill.", value)[0]).toBe(`{"define_grounding_v1":${bytes}}`);
    expect(DefineGroundingSchema.parse({ ...packet, matched_paths: [] }).matched_paths).toEqual([]);
  });

  it.each([
    ["given twice", ["src/a.ts", "src/a.ts"]], ["empty", [""]], ["the root", ["/"]], ["absolute", ["/src/a.ts"]], ["outside", ["../a.ts"]],
    ["on a drive", ["C:/a.ts"]], ["with a backslash", ["src\\a.ts"]], ["with an empty part", ["src//a.ts"]], ["with two slashes at its end", ["src//"]],
    ["here", ["./"]], ["inside .git", [".git/"]], ["with an unseen character", ["src/a\u200b.ts"]], ["with half a character", ["src/\ud800.ts"]], ["not a text", [1]],
  ])("refuses a path %s", (_name, matched_paths) => {
    expect(DefineGroundingSchema.safeParse({ ...packet, matched_paths }).success).toBe(false);
  });

  it("leaves a draft, its proof and what the judges read untouched when no observations were supplied", () => {
    expect(groundingDraft()).toBe("");
    expect(groundingProof()).toBeUndefined();
    expect(groundingExcerpts("Add a total to the bill.")).toEqual([]);
  });

  it("allows an empty observation without converting a candidate into a match", () => {
    expect(DefineGroundingSchema.parse({ ...packet, matched_symbols: [] }).matched_symbols).toEqual([]);
    expect(DefineGroundingSchema.parse(packet)).toEqual(packet);
  });
  it.each([
    { tree: "b".repeat(64) },
    { candidate_symbols: [] },
    { matched_symbols: [symbol, symbol] },
    { matched_symbols: [{ ...symbol, match_mode: "lexical" }] },
    { matched_symbols: [{ ...symbol, file_path: "../outside" }] },
    { matched_symbols: [{ ...symbol, file_path: "src/" }] },
    { matched_symbols: [{ ...symbol, qualified_name: "" }] },
  ])("rejects malformed evidence %#", delta => {
    expect(DefineGroundingSchema.safeParse({ ...packet, ...delta }).success).toBe(false);
  });
});

function fixture(path: string) {
  const snapshot = {
    commit: "a".repeat(40),
    tree: "b".repeat(40),
    paths: [path],
    symbol: "billing.ts::total",
  };
  return {
    expected: snapshot,
    evidence: {
      version: "impact_evidence_v1",
      snapshot,
      producer: { version: "0.15.0", binary_sha256: "c".repeat(64) },
      facts: [],
      coverage: {
        checked_files: 1,
        incomplete: 0,
        freshness: "fresh",
        epistemic: "lower-bound",
        truncated: false,
      },
    },
  };
}

describe("Codebase impact scope uses platform-independent relative paths", () => {
  it.each(["billing.ts", "src/billing.ts"])("accepts the relative path %s", path => {
    expect(ImpactEvidenceInputSchema.safeParse(fixture(path)).success).toBe(true);
  });

  it.each(["/src/billing.ts", "C:/src/billing.ts", "d:src/billing.ts"])(
    "does not accept an absolute or drive-relative path %s",
    path => {
      expect(ImpactEvidenceInputSchema.safeParse(fixture(path)).success).toBe(false);
    },
  );
  it("checks literal metadata spelling and display encoding before projection", () => {
    const ordinary = fixture("src/catalog/équipe.ts");
    expect(ImpactEvidenceInputSchema.safeParse(ordinary).success).toBe(true);
    // These are literal metadata labels, never paths passed to a filesystem.
    expect(ImpactEvidenceInputSchema.safeParse(fixture("catalog/report:summary.ts")).success).toBe(true);
    for (const reference of [
      "src//catalog/équipe.ts", "src" + String.fromCharCode(92) + "catalog/équipe.ts",
      "", ".", "..", ".git", ".GiT", "Q:",
    ]) {
      expect(ImpactEvidenceInputSchema.safeParse(fixture(reference)).success).toBe(false);
    }
    for (const character of [0xd800, 0x200b, 0x0009]) {
      const malformed = {
        ...ordinary,
        evidence: {
          ...ordinary.evidence,
          producer: { ...ordinary.evidence.producer, version: "0.15" + String.fromCharCode(character) },
        },
      };
      expect(ImpactEvidenceInputSchema.safeParse(malformed).success).toBe(false);
    }
  });

});


function observedImpact() {
  const input = fixture("src/billing.ts");
  const target = input.expected.symbol;
  return {
    ...input,
    expected: { ...input.expected, paths: ["src/billing.ts", "src/équipe.ts", "src/Report.ts"] },
    evidence: {
      ...input.evidence,
      snapshot: { ...input.evidence.snapshot, paths: ["src/équipe.ts", "src/Report.ts", "src/billing.ts"] },
      facts: [
        { caller: "src/équipe.ts::monthly", target },
        { caller: "src/Report.ts::monthly", target },
        { caller: "src/Report.ts::daily", target },
      ],
      coverage: { checked_files: 3, incomplete: 1, freshness: "fresh", epistemic: "lower-bound", truncated: true },
    },
  };
}

describe("Codebase impact projection of ordinary observations", () => {
  it("preserves scope, coverage, producer and facts in the canonical UTF-16 order", () => {
    const input = observedImpact();
    const raw = ImpactEvidenceInputSchema.parse(input);
    const projection = projectImpact(raw);
    const expected = {
      coverage: { checked_files: 3, epistemic: "lower-bound", freshness: "fresh", incomplete: 1, truncated: true },
      facts: [
        { caller: "src/Report.ts::daily", target: "billing.ts::total" },
        { caller: "src/Report.ts::monthly", target: "billing.ts::total" },
        { caller: "src/équipe.ts::monthly", target: "billing.ts::total" },
      ],
      producer: { binary_sha256: "c".repeat(64), version: "0.15.0" },
      snapshot: {
        commit: "a".repeat(40),
        paths: ["src/Report.ts", "src/billing.ts", "src/équipe.ts"],
        symbol: "billing.ts::total",
        tree: "b".repeat(40),
      },
      version: "impact_evidence_v1",
    };
    expect(projection).toStrictEqual({
      ...expected,
      evidence_sha256: createHash("sha256").update(JSON.stringify(expected), "utf8").digest("hex"),
      provenance: "supplied_not_attested",
      approval_binding: "none",
    });
    const shuffled = ImpactEvidenceInputSchema.parse({
      evidence: {
        facts: [...input.evidence.facts].reverse(),
        producer: { binary_sha256: input.evidence.producer.binary_sha256, version: input.evidence.producer.version },
        snapshot: { ...input.evidence.snapshot, paths: [...input.evidence.snapshot.paths].reverse() },
        coverage: { ...input.evidence.coverage, checked_files: 3 },
        version: input.evidence.version,
      },
      expected: { ...input.expected, paths: [...input.expected.paths].reverse() },
    });
    expect(projectImpact(shuffled)).toStrictEqual(projection);
  });

  it.each(["stale", "unknown"])("does not project an analysis of %s freshness", freshness => {
    const input = observedImpact();
    input.evidence.coverage.freshness = freshness;
    expect(projectImpact(ImpactEvidenceInputSchema.parse(input))).toBeUndefined();
  });

  it.each([
    { tree: "d".repeat(40) },
    { paths: ["src/billing.ts", "src/Report.ts"] },
    { symbol: "billing.ts::subtotal" },
  ])("does not reuse observations for an ordinary different scope: %j", change => {
    const input = observedImpact();
    expect(projectImpact(ImpactEvidenceInputSchema.parse({
      ...input, expected: { ...input.expected, ...change },
    }))).toBeUndefined();
  });

  it("allows all analysed files to be incomplete, with no fabricated facts", () => {
    const input = fixture("src/billing.ts");
    input.evidence.coverage.incomplete = input.evidence.coverage.checked_files;
    const projected = projectImpact(ImpactEvidenceInputSchema.parse(input));
    expect(projected?.coverage).toMatchObject({ checked_files: 1, incomplete: 1, epistemic: "lower-bound" });
    expect(projected?.facts).toStrictEqual([]);
  });

  it("rejects an inconsistent aggregate exceeding the number of analysed files", () => {
    const input = observedImpact();
    input.evidence.coverage.incomplete = 4;
    expect(ImpactEvidenceInputSchema.safeParse(input).success).toBe(false);
  });

  it("does not equate references to a different normal target with the requested symbol", () => {
    const input = observedImpact();
    input.evidence.facts[1]!.target = "billing.ts::subtotal";
    expect(ImpactEvidenceInputSchema.safeParse(input).success).toBe(false);
  });

  it("requires a distinct call fact per caller and a distinct path per scope", () => {
    const input = observedImpact();
    expect(ImpactEvidenceInputSchema.safeParse({
      ...input, evidence: { ...input.evidence, facts: [...input.evidence.facts, input.evidence.facts[0]] },
    }).success).toBe(false);
    expect(ImpactEvidenceInputSchema.safeParse({
      ...input, expected: { ...input.expected, paths: [...input.expected.paths, input.expected.paths[0]] },
    }).success).toBe(false);
  });

  it("requires both identifiers in a snapshot to use the same object format", () => {
    const input = observedImpact();
    expect(ImpactEvidenceInputSchema.safeParse({
      ...input, expected: { ...input.expected, tree: "a".repeat(64) },
    }).success).toBe(false);
  });

  it("accepts exactly 8 KiB and rejects one additional byte from a normal expanded report", () => {
    const input = observedImpact();
    const target = input.expected.symbol;
    const fact = (i: number, length: number) => ({
      caller: `src/route-${i.toString().padStart(2, "0")}-${"a".repeat(length)}.ts::run`,
      target,
    });
    const facts = Array.from({ length: 32 }, (_, i) => fact(i, 0));
    input.evidence.facts = facts;
    const bytesToAdd = 8192 - Buffer.byteLength(JSON.stringify(input));
    const perFact = Math.floor(bytesToAdd / facts.length);
    input.evidence.facts = facts.map((_, i) => fact(i, perFact + Number(i < bytesToAdd % facts.length)));
    expect(Buffer.byteLength(JSON.stringify(input))).toBe(8192);
    expect(ImpactEvidenceInputSchema.safeParse(input).success).toBe(true);
    input.evidence.facts[0]!.caller += "s";
    expect(ImpactEvidenceInputSchema.safeParse(input).success).toBe(false);
  });
});


describe("Codebase data selectors and volume bounds", () => {
  it("accepts SHA-256 snapshots and retains case-sensitive Unicode paths", () => {
    const input = observedImpact();
    const snapshot = {
      ...input.expected,
      commit: "a1".repeat(32),
      tree: "b2".repeat(32),
      paths: ["src/café.ts", "src/Café.ts", "src/📦.ts"],
    };
    const report = ImpactEvidenceInputSchema.parse({
      expected: snapshot, evidence: { ...input.evidence, snapshot },
    });
    expect(projectImpact(report)?.snapshot).toEqual({ ...snapshot, paths: [
      "src/Café.ts", "src/café.ts", "src/📦.ts",
    ] });
  });

  it.each([0, 1, 32, 33])("applies the scope selection cap with %i files", count => {
    const input = observedImpact();
    const paths = Array.from({ length: count }, (_, i) => `src/file-${i}.ts`);
    const scope = { ...input.expected, paths };
    const result = ImpactEvidenceInputSchema.safeParse({
      expected: scope, evidence: { ...input.evidence, snapshot: scope },
    });
    expect(result.success).toBe(count >= 1 && count <= 32);
  });

  it.each([0, 32, 33])("applies the observation cap with %i call facts", count => {
    const input = observedImpact();
    const target = input.expected.symbol;
    const facts = Array.from({ length: count }, (_, i) => ({ caller: `src/file-${i}.ts::render`, target }));
    const result = ImpactEvidenceInputSchema.safeParse({
      ...input, evidence: { ...input.evidence, facts },
    });
    expect(result.success).toBe(count <= 32);
    if (result.success) expect(projectImpact(result.data)?.facts.length).toBe(count);
  });

  it.each([0, 1, 2.5])("requires a positive whole number of checked files: %i", checkedFiles => {
    const input = fixture("src/billing.ts");
    input.evidence.coverage.checked_files = checkedFiles;
    expect(ImpactEvidenceInputSchema.safeParse(input).success).toBe(checkedFiles === 1);
  });

  it.each([0, 1, -1, 0.5])("requires a nonnegative whole count of incomplete files: %i", incomplete => {
    const input = fixture("src/billing.ts");
    input.evidence.coverage.incomplete = incomplete;
    expect(ImpactEvidenceInputSchema.safeParse(input).success).toBe(incomplete === 0 || incomplete === 1);
  });
});


describe("ordinary repository scope labels", () => {
  it("retains nested directory names and matches their exact target symbol", () => {
    const input = observedImpact();
    const expected = {
      ...input.expected,
      paths: ["produits/v2/contrat de prix.ts", "produits/taux.ts"],
      symbol: "produits/v2/contrat de prix.ts::prixTotal",
    };
    const facts = [{ caller: "produits/taux.ts::valeur", target: expected.symbol }];
    const packet = { expected, evidence: { ...input.evidence, snapshot: expected, facts } };
    expect(projectImpact(ImpactEvidenceInputSchema.parse(packet))).toMatchObject({
      snapshot: { ...expected, paths: ["produits/taux.ts", "produits/v2/contrat de prix.ts"] }, facts,
    });
    expect(projectImpact(ImpactEvidenceInputSchema.parse({
      ...packet, expected: { ...expected, symbol: "produits/v2/contrat de prix.ts::tauxTotal" },
    }))).toBeUndefined();
  });

  it.each([0, 1, 384, 385])("enforces the nonempty report text bound at length %i", length => {
    const input = fixture("src/billing.ts");
    const symbol = "é".repeat(length);
    const snapshot = { ...input.expected, symbol };
    const report = ImpactEvidenceInputSchema.safeParse({
      expected: snapshot, evidence: { ...input.evidence, snapshot },
    });
    expect(report.success).toBe(length >= 1 && length <= 384);
    if (report.success) expect(projectImpact(report.data)?.snapshot.symbol).toBe(symbol);
  });
});
