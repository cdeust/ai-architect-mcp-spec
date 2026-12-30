/** The lexicon reads a security term as the claims do (core/domain/security-terms.ts), and any other phrase as a stem. */
import { describe, expect, it } from "vitest";
import { findAbsenceViolation } from "../hard-output-rules/rules/helpers.js";
import { hasExplicitOptOut, matchCount, matchesAny } from "../hard-output-rules/rules/lexicon.js";

const unspecified = (content: string, signal: string) => findAbsenceViolation(content, [signal], 1, "secure_communication", "technical_specification", "m").length === 1;

describe("a security term of the lexicon", () => {
  it.each([
    ["aes", "The Caesar cipher is out of scope."], ["hash", "No hashish is sold."], ["session", "Possession of the file is enough."],
  ])("%j is not read in %j", (term, content) => expect(unspecified(content, term)).toBe(true));

  it.each([
    ["aes", "AES-256-GCM"], ["hash", "createHash"], ["hash", "The userhash column stays."], ["tls", "STARTTLS"], ["session", "SESSIONS"], ["tls", "over TLSv1.3"], ["pii", "no_pii_in_logs"], ["oauth", "OAuth2"], ["jwt", "JWTs"],
  ])("%j is read in %j", (term, content) => expect(unspecified(content, term)).toBe(false));

  it("counts for the lookups of the concepts too", () => {
    expect(matchesAny("Caesar", ["encryptionAtRestSignals"])).toBe(false);
    expect(matchesAny("AES", ["encryptionAtRestSignals"])).toBe(true);
    expect(matchCount("Caesar sold hashish", ["cryptoSignals"])).toBe(0);
    expect(matchCount("AES, then a hash", ["cryptoSignals"])).toBe(2);
  });

  it("opts a rule out where it is read, at any of its mentions", () => {
    const far = " ".repeat(300);
    expect(hasExplicitOptOut("The hashish is not applicable.", ["cryptoTopic"])).toBe(false);
    expect(hasExplicitOptOut(`A hash.${far}The hash is not applicable.`, ["cryptoTopic"])).toBe(true);
    expect(hasExplicitOptOut(`An XSS.${far}The xss is not applicable.`, ["injectionTopic"])).toBe(true);
    expect(hasExplicitOptOut(`A hash.${far}Not applicable.`, ["cryptoTopic"])).toBe(false);
  });
});

it("reads any other phrase as a stem, in any case", () => {
  expect(matchCount("Rows are ANONYMIZED.", ["maskingSignals"])).toBe(1);
  expect(matchCount("Rows are kept.", ["maskingSignals"])).toBe(0);
});

it("puts a text in lower case once for all the phrases it looks for: a copy for each is what a long section paid for", () => {
  const text = "Nothing of the kind is named here.";
  /** How many times `read` puts the text it is given in lower case. */
  const copies = (read: (content: string) => void) => {
    let count = 0;
    const counted = Object.assign(new String(text), { toLowerCase: () => (count += 1, text.toLowerCase()) });
    read(counted as unknown as string);
    return count;
  };
  expect(copies((content) => matchCount(content, ["maskingSignals", "cryptoSignals"]))).toBe(1);
  expect(copies((content) => matchesAny(content, ["maskingSignals", "cryptoSignals"]))).toBe(1);
  expect(copies((content) => hasExplicitOptOut(content, ["cryptoTopic", "injectionTopic"]))).toBe(1);
  expect(copies((content) => findAbsenceViolation(content, ["mask", "redact", "aes"], 1, "secure_communication", "technical_specification", "m"))).toBe(1);
});
