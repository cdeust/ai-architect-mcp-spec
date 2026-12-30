import { describe, expect, it } from "vitest";
import { securityMentions, securityTerm } from "../index.js";

const ids = (content: string) => securityMentions(content).map(({ id }) => id);

describe("a security term is a word, not letters inside another word", () => {
  it.each([
    "The two chains share one cause.", "Shared and sharing code shall keep its shape.", "SHARED STATE", "a shallow handshake",
    "Aesthetics are out of scope.", "Possession of the obsession is a supersession.", "The secretary keeps a secret.",
    "tokenomics", "piiano", "The hashtag is shown.", "ShapeOfToday", "a sharedHandle", "un état sessionné", "éaes",
  ])("reads no term in %j", (content) => {
    expect(ids(content)).toEqual([]);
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
    }
  });

  it("numbers the terms in their own order, each at its first mention", () => {
    expect(securityMentions("One token, one hash, two tokens, two hashes."))
      .toEqual([{ id: "SEC-01-HASH", keyword: "hash", index: 15 }, { id: "SEC-02-TOKEN", keyword: "token", index: 4 }]);
  });

  it("gives the pattern of every mention of a term, by its name in lower case", () => {
    expect(Array.from("A token, a userhash and tokens".matchAll(securityTerm("token")!), ({ index }) => index)).toEqual([2, 24]);
    expect(Array.from("éaes, AES".matchAll(securityTerm("aes")!), ({ index }) => index)).toEqual([6]);
    expect(securityTerm("pii")).toBeDefined();
    expect(securityTerm("encrypt")).toBeUndefined();
  });
});
