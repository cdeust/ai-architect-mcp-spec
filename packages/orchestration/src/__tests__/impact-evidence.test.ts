import { describe, expect, it } from "vitest";
import { ImpactEvidenceInputSchema } from "../impact-evidence.js";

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
});
