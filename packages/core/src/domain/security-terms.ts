/**
 * The security terms a section names, read once for the claims made of it
 * (@prd-gen/verification) and the lexicon of its rules (@prd-gen/validation).
 *
 * A term is read wherever its letters stand, in any case and inside any word:
 * "STARTTLS", "AESGCM", "content_sha256" and "userhash" each name one. One
 * thing sets letters aside: the whole word that holds them is an ordinary word
 * listed below for that term, in lower case, with an initial capital or in
 * capitals. So "share" names no SHA: architect-os run 52637433064 judged a
 * claim about SHA in a paragraph that held none, refused it, and spent a
 * revision on it.
 *
 * The list says what is NOT read, never what is: a word missing from it costs
 * one judgement too many, where a form missing from a list of what is read
 * would leave a claim that nobody judges.
 */

/**
 * The edge of a word, in a sentence or in an identifier: beside a character
 * that is no letter ("shared_state", "SHAPE2"), or where a capital starts a
 * word, after a lower-case letter ("sharedState") or after a capital and
 * before a lower-case letter ("SHAREDState").
 */
const EDGE = String.raw`(?:(?<!\p{L})|(?!\p{L})|(?<=\p{Ll})(?=\p{Lu})|(?<=\p{Lu})(?=\p{Lu}\p{Ll}))`;

/** The other characters that toLowerCase() turns into a letter of a term, and that no ordinary word is written with: the Kelvin sign, and the dotted capital I. */
const OTHER_CAPITALS: Readonly<Record<string, string>> = { k: "\u212a", i: "\u0130" };

/** `letters` in any case, spelled out: with the flag `i`, an edge could not tell a capital from another letter. */
const anyCase = (letters: string): string =>
  Array.from(letters, (letter) => `[${letter}${letter.toUpperCase()}${OTHER_CAPITALS[letter] ?? ""}]`).join("");

/** An ordinary word as a text writes it. Any other capital starts a word of an identifier: "beToken" is no "betoken". */
const writings = (word: string): string[] => [word, word[0]!.toUpperCase() + word.slice(1), word.toUpperCase()];

/**
 * The mentions of a term: its letters, unless one of `ordinary` holds them
 * there, from one edge to another. What is read around an offset is no longer
 * than a word of the list, so the reading is linear in the text.
 */
function term(keyword: string, ...ordinary: string[]) {
  const letters = keyword.toLowerCase();
  /** Each writing of an ordinary word, cut where the letters of the term start. */
  const words = ordinary.flatMap((list) => list.match(/\S+/g)!).flatMap((word) => {
    const at = word.indexOf(letters);
    return writings(word).map((one) => ({ before: one.slice(0, at), after: one.slice(at) }));
  });
  /** The words of one start share its edges, which cost the most to compile. */
  const holders = Array.from(new Set(words.map(({ before }) => before)), (start) =>
    `(?<=${EDGE}${start})(?:${words.filter(({ before }) => before === start).map(({ after }) => after).join("|")})${EDGE}`);
  const written = anyCase(letters);
  return { keyword, pattern: holders.length === 0 ? written : `(?!${holders.join("|")})${written}` };
}

/**
 * The keyword that names each claim, in the order the claims are numbered,
 * and the ordinary words that hold its letters and name something else.
 *
 * source: Webster's Second International, the `web2` list of BSD and macOS
 * (/usr/share/dict/words): the current words among those that hold the
 * letters, with their plurals, comparatives, superlatives, `-ed` and `-ing`
 * forms. The 759 Markdown documents of this repository, of architect-os and of its replayed
 * Defines (2026-12-30) hold 22 of them, all for SHA, and gave the one word
 * that is not in web2, `unshare`. A term without a list has no current word in
 * either. Left out because they name cryptography too: `shake` (SHAKE256) and
 * Shamir (secret sharing).
 */
const SECURITY_TERMS = [
  term("authentication"),
  term("authorization"),
  term("encryption"),
  term("secrets"),
  term("PII"),
  term("OAuth", "coauthor coauthors coauthored coauthoring coauthorship"),
  term("JWT"),
  term("TLS"),
  term("AES", `
    caesar caesars caesarean caesarian caesium caesura aesthete aesthetes aesthetic aesthetics aesthetical aesthetically aestheticism
    anaesthesia maestro maestros`),
  term("SHA", `
    share shares shared sharing sharer sharers shareable shareholder shareholders unshare unshares unshared unsharing
    shall shallow shallower shallowest shallowly shallowness
    shape shapes shaped shaping shapeless shapely reshape reshapes reshaped reshaping
    shadow shadows shadowed shadowing shadowy overshadow overshadows overshadowed overshadowing foreshadow foreshadows foreshadowed foreshadowing
    shade shades shaded shading shader shaders shard shards sharded sharding
    sharp sharper sharpest sharply sharpness sharpen sharpens sharpened sharpening
    shaft shafts shaken shaking shaky handshake handshakes handshaking
    shabby shack shackle shackles shackled shame shamed shameful shameless shave shaved shaving
    marshal marshals marshaled marshaling marshalled marshalling mishap mishaps mishandle mishandles mishandled mishandling
    distinguishable indistinguishable extinguishable publishable perishable punishable washable establishable accomplishable finishable
    shannon`),
  term("hash", "hashish"),
  term("token", "betoken betokens betokened betokening foretoken foretokens"),
  term("session", `
    possession possessions possessional obsession obsessions obsessional dispossession prepossession repossession repossessions
    supersession intersession`),
];

/** A security claim of a section: its ID, its keyword, and the offset of the first mention that makes it. */
export interface SecurityMention {
  readonly id: string;
  readonly keyword: string;
  readonly index: number;
}

/** The pattern of every mention of each term, by the name of the term in lower case. */
const BY_NAME = new Map(SECURITY_TERMS.map(({ keyword, pattern }) => [keyword.toLowerCase(), new RegExp(pattern, "gu")]));

/** The pattern of every mention of the term `name` (in lower case), or nothing when it is not one of the terms. */
export const securityTerm = (name: string): RegExp | undefined => BY_NAME.get(name);

/** One mention for each term `content` names, in the order of the terms. */
export function securityMentions(content: string): SecurityMention[] {
  return SECURITY_TERMS
    .flatMap(({ keyword }) => {
      const [first] = content.matchAll(securityTerm(keyword.toLowerCase())!);
      return first ? [{ keyword, index: first.index }] : [];
    })
    .map(({ keyword, index }, at) => ({ id: `SEC-${(at + 1).toString().padStart(2, "0")}-${keyword.toUpperCase()}`, keyword, index }));
}
