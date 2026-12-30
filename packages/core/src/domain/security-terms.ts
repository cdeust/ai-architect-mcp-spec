/**
 * The security terms a section names, read as words, once for the claims made
 * of it (@prd-gen/verification) and the lexicon of its rules (@prd-gen/validation).
 *
 * A term was once looked up as a run of letters, so "share" named SHA and
 * "possession" a session: architect-os run 52637433064 judged a claim about
 * SHA in a paragraph that held none, refused it, and spent a revision on it.
 * A term is now one of its written forms, between two word edges. A word that
 * runs a term together with another in lower case ("userhash") is not one,
 * unless its form is listed.
 */

/**
 * Between two characters of which one is no letter ("content_sha256",
 * "SHA-256"), or where a capital starts a word: after a lower-case letter
 * ("createHash"), or after a capital and before a lower-case letter
 * ("JWTSigner"). The rule of identifierWords (claim-extractor.ts, verification), as an
 * assertion, so that a form may hold an edge itself ("OAuth", "JWTs").
 */
const EDGE = String.raw`(?:(?<!\p{L})|(?!\p{L})|(?<=\p{Ll})(?=\p{Lu})|(?<=\p{Lu})(?=\p{Lu}\p{Ll}))`;

/**
 * Each form, a pattern in lower case, as it is written: in lower case, with a capital, in capitals.
 * precondition: a form starts with the letter that takes the capital, never with an optional prefix, which is a form of its own.
 */
const words = (...forms: readonly string[]): string[] =>
  forms.flatMap((form) => [form, form[0]!.toUpperCase() + form.slice(1), form.toUpperCase()]);

const term = (keyword: string, forms: readonly string[]) =>
  ({ keyword, re: new RegExp(`${EDGE}(?:${forms.join("|")})${EDGE}`, "u") });

/** The keyword that names each claim, in the order the claims are numbered, and the forms that make it. */
const SECURITY_TERMS = [
  term("authentication", words("authentications?", "reauthentications?", "preauthentications?")),
  term("authorization", words("authorizations?", "reauthorizations?", "preauthorizations?")),
  term("encryption", words("encryptions?", "reencryptions?")),
  term("secrets", words("secrets", "secretsmanager")),
  term("PII", [...words("piis?"), "PIIs"]),
  term("OAuth", [...words("oauth", "xoauth"), "OAuth"]),
  term("JWT", [...words("jwts?"), "JWTs"]),
  term("TLS", [...words("tlsv?", "mtlsv?", "dtlsv?"), "D?TLSv"]),
  term("AES", words("aes")),
  term("SHA", [...words("shas?", "shasum", "hmacsha"), "SHAs"]),
  term("hash", words("hash(?:es|ed|ing|ers?|age|ée?s?)?", "rehash(?:es|ed|ing)?", "unhashed")),
  term("token", words("tokens?", "tokeni[sz](?:e[ds]?|ers?|ing|ation)", "detokeni[sz](?:e[ds]?|ing|ation)", "authtokens?", "idtokens?")),
  term("session", words("sessions?", "sessionless", "sessionid", "jsessionid")),
];

/** A security claim of a section: its ID, its keyword, and the offset of the first word that makes it. */
export interface SecurityMention {
  readonly id: string;
  readonly keyword: string;
  readonly index: number;
}

/** One mention for each term `content` names, in the order of the terms. */
export function securityMentions(content: string): SecurityMention[] {
  return SECURITY_TERMS
    .flatMap(({ keyword, re }) => {
      const match = re.exec(content);
      return match ? [{ keyword, index: match.index }] : [];
    })
    .map(({ keyword, index }, at) => ({ id: `SEC-${(at + 1).toString().padStart(2, "0")}-${keyword.toUpperCase()}`, keyword, index }));
}

const BY_NAME = new Map(SECURITY_TERMS.map(({ keyword, re }) => [keyword.toLowerCase(), new RegExp(re.source, "gu")]));

/** The pattern of every mention of the term `name` (in lower case), or nothing when it is not one of the terms. */
export const securityTerm = (name: string): RegExp | undefined => BY_NAME.get(name);
