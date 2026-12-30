import { describe, expect, it } from "vitest";
import { extractClaims } from "../claim-extractor.js";
import { extractClaimSpans } from "../claim-spans.js";

const ids = (content: string) => extractClaims("security_considerations", content).map(({ claim_id }) => claim_id);

describe("a security claim is made by a word, not by letters inside another word", () => {
  it.each([
    "The two chains share one cause.", "Shared and sharing code shall keep its shape.", "SHARED STATE", "a shallow handshake",
    "Aesthetics are out of scope.", "Possession of the obsession is a supersession.", "The secretary keeps a secret.",
    "tokenomics", "piiano", "The hashtag is shown.", "ShapeOfToday", "a sharedHandle", "un état sessionné", "éaes",
  ])("makes no claim of %j", (content) => {
    expect(ids(content)).toEqual([]);
    expect(extractClaimSpans("security_considerations", content)).toEqual([]);
  });

  it.each([
    ["AUTHENTICATION", ["authentication", "Authentication", "AUTHENTICATION", "authentications", "reauthentication", "re-authentication", "preauthentication"]],
    ["AUTHORIZATION", ["authorization", "authorizations", "reauthorization", "preauthorization", "authorization_code"]],
    ["ENCRYPTION", ["encryption", "encryptions", "reencryption", "encryptionKey"]],
    ["SECRETS", ["secrets", "Secrets", "SECRETS_DIR", "secretsmanager:GetSecretValue", "SecretsManager"]],
    ["PII", ["PII", "pii", "PIIs", "piis", "no_pii_in_logs", "PIIField"]],
    ["OAUTH", ["OAuth", "OAuth2", "OAuth 2.0", "oauth", "OAUTH", "OAuthClient", "XOAUTH2"]],
    ["JWT", ["JWT", "JWTs", "jwt", "jwts", "JWTSigner", "verifyJwt"]],
    ["TLS", ["TLS", "TLS1.3", "TLSv1.3", "tlsv1.2", "mTLS", "mtls", "mtlsv1.2", "DTLS", "dtlsv1.2", "DTLSv1.2", "TLSConfig", "crypto_tls12"]],
    ["AES", ["AES", "AES-256-GCM", "AES256", "aes", "AESKey"]],
    ["SHA", ["SHA", "SHA-256", "SHA256", "SHAs", "shas", "sha-1", "content_sha256", "contentSha256", "HMAC-SHA256", "HMACSHA256", "HmacSHA256", "shasum", "sha1sum"]],
    ["HASH", [
      "hash", "hashes", "hashed", "hashing", "hasher", "hashers", "hashage", "hashé", "hashées", "HASHED",
      "rehash", "rehashes", "rehashing", "rehashed", "unhashed", "createHash", "content-hash", "partition_hash",
    ]],
    ["TOKEN", [
      "token", "tokens", "Tokens", "TOKENS", "tokenize", "tokenized", "tokenises", "tokenizing", "tokenizer", "tokenizers", "tokenization", "Tokenization", "detokenization", "Detokenized",
      "access_token", "accessToken", "tokenService", "authtoken", "authtokens", "idtoken", "idtokens", "XMLToken",
    ]],
    ["SESSION", ["session", "sessions", "sessionless", "session_id", "sessionStore", "SESSIONID", "JSESSIONID", "sessionid", "Sessionid", "jsessionid"]],
  ])("reads each form of %s", (keyword, forms) => {
    for (const form of forms) {
      const content = `The service keeps ${form}, as before.`;
      expect(ids(content), form).toEqual([`SEC-01-${keyword}`]);
      expect(extractClaimSpans("security_considerations", content), form)
        .toEqual([{ claim_id: `SEC-01-${keyword}`, section_type: "security_considerations", span: content }]);
    }
  });

  it("takes the evidence and the span where the word stands, not where its letters first appear", () => {
    const content = "Both chains share a cause.\n\nIntegrity:\neach file is compared by its SHA-256.\n\nNothing else.";
    expect(extractClaims("security_considerations", content)).toEqual([{
      claim_id: "SEC-01-SHA", claim_type: "security", text: "Security claim involving SHA",
      evidence: "Integrity:\neach file is compared by its SHA-256.", source_section: "security_considerations",
    }]);
    expect(extractClaimSpans("security_considerations", content).map(({ span }) => span))
      .toEqual(["Integrity:\neach file is compared by its SHA-256."]);
  });

  it("numbers the claims in the order of the keywords, one for each, at its first mention", () => {
    const content = "One token.\n\nOne hash.\n\nTwo tokens, two hashes.";
    const claims = extractClaims("security_considerations", content);
    expect(claims.map(({ claim_id, evidence }) => [claim_id, evidence])).toEqual([["SEC-01-HASH", "One hash."], ["SEC-02-TOKEN", "One token."]]);
    expect(extractClaimSpans("security_considerations", content).map(({ claim_id }) => claim_id)).toEqual(["SEC-01-HASH", "SEC-02-TOKEN"]);
  });

  it.each([["\n", "\n\n"], ["\r\n", "\r\n\r\n"], ["\n", "\n \t\n"]])("gives the whole paragraph, whatever its length (%j, %j)", (line, blank) => {
    const lines = ["  " + "x".repeat(30_000), "Every token is rotated.", "y".repeat(30_000)];
    const content = ["Before.", lines.join(line), "After."].join(blank);
    expect(extractClaims("security_considerations", content).map(({ evidence }) => evidence)).toEqual([lines.join("\n")]);
    const last = ["Before.", lines.join(line)].join(blank);
    expect(extractClaims("security_considerations", last).map(({ evidence }) => evidence)).toEqual([lines.join("\n")]);
  });
});
