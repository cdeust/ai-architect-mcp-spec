import { describe, expect, it } from "vitest";
import { extractClaims } from "../claim-extractor.js";
import { extractClaimSpans } from "../claim-spans.js";

const ids = (content: string) => extractClaims("security_considerations", content).map(({ claim_id }) => claim_id);

describe("a security claim is made where its term stands as a word", () => {
  it("makes none of letters inside another word", () => {
    expect(ids("The two chains share one cause.")).toEqual([]);
    expect(extractClaimSpans("security_considerations", "The two chains share one cause.")).toEqual([]);
  });

  it("takes the evidence and the span where the word stands, not where its letters first appear", () => {
    const content = "Both chains share a cause.\n\nIntegrity:\neach file is compared by its SHA-256.\n\nNothing else.";
    expect(extractClaims("security_considerations", content)).toEqual([{
      claim_id: "SEC-01-SHA", claim_type: "security", text: "Security claim involving SHA",
      evidence: content, source_section: "security_considerations",
    }]);
    expect(extractClaimSpans("security_considerations", content).map(({ span }) => span))
      .toEqual(["Integrity:\neach file is compared by its SHA-256."]);
  });

  it("numbers the claims in the order of the keywords, one for each, at its first mention", () => {
    const content = "One token.\n\nOne hash.\n\nTwo tokens, two hashes.";
    expect(ids(content)).toEqual(["SEC-01-HASH", "SEC-02-TOKEN"]);
    expect(extractClaimSpans("security_considerations", content).map(({ claim_id, span }) => [claim_id, span])).toEqual([["SEC-01-HASH", "One hash."], ["SEC-02-TOKEN", "One token."]]);
  });
});
