/**
 * code-facts.mjs — the numbers a view states, read where the code holds them.
 *
 * A source of the views (docs/diagrams/spec-*.json) types no number in a
 * sentence a reader sees. It names each one under `facts`, by the file and the
 * symbol that hold it (`within` narrows the file to one block), or by the list
 * of the source it counts, and its sentences hold the name between braces:
 *
 *   "facts": { "attempts": { "path": "packages/…/section-generation-constants.ts", "symbol": "MAX_ATTEMPTS" },
 *              "layers": { "list": "architecture.layers" } }
 *   "back": "A broken rule sends it back: {attempts} attempts."
 *
 * `{name}` gives the number, `{name:times}` once, twice or "3 times",
 * `{name:more}` once more, twice more or "3 times more", `{name:KiB}` a number
 * of bytes in KiB. A constant that moves changes the picture, so the committed
 * one is stale; a constant that is gone, or a number typed by hand, is refused.
 */

/** What one of these keys holds is evidence, an id or words quoted from a file, not a sentence written for a view. */
const NOT_PROSE = new Set([
  "facts", "path", "symbol", "code", "tests", "absent", "example", "quotes", "id", "stage", "practice", "roadmap", "package", "workflow",
  "playbook", "edges", "repository", "commit", "live_runs", "runs", "job", "tools", "list",
]);
/** The names that hold a digit and count nothing. */
const NAMES = /\b(?:SHA-256|e2e)\b/g;
/** A digit, or the word of a number; "one" is left out, being also an article and a pronoun. */
const TYPED = /\d|\b(?:two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|dozen|once|twice|thrice)\b/i;
const HOLE = /\{([a-z][a-z_]*)(?::([A-Za-z]+))?\}/g;

const times = (n) => ({ 1: "once", 2: "twice" })[n] ?? `${n} times`;
const FORMS = {
  undefined: String,
  times,
  more: (n) => `${times(n)} more`,
  KiB: (n) => `${n / 1024} KiB`,
};

/** The whole number, or the product of whole numbers, `text` gives to `symbol`; undefined unless it gives exactly one. */
export function numberOf(text, symbol) {
  const name = symbol.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const given = [...text.matchAll(new RegExp(`(?<![\\w-])${name}(?:\\s*:\\s*[A-Za-z]+)?[\\s=:]+(\\d[\\d_]*(?:\\s*\\*\\s*\\d[\\d_]*)*)(?![\\w.]|\\s*(?:[-+*]|/(?!/)))`, "g"))];
  if (given.length !== 1) return undefined;
  return given[0][1].split("*").map((factor) => Number(factor.replaceAll("_", "").trim())).reduce((product, factor) => product * factor, 1);
}

/** The text a fact is read in: the file, or the block that `within` opens there, up to its closing brace; undefined unless it opens once. */
function placeOf(text, within) {
  if (text === undefined || within === undefined) return text;
  const parts = text.split(within);
  return parts.length === 2 ? parts[1].slice(0, parts[1].indexOf("}")) : undefined;
}

const listAt = (source, path) => path.split(".").reduce((value, key) => value?.[key], source);

/** The number a fact names, or why it cannot be read. */
function readFact({ path, within, symbol, list }, source, repo) {
  if (list !== undefined) {
    const counted = listAt(source, list);
    return Array.isArray(counted) ? { number: counted.length } : { code: "FACT_NOT_A_LIST", why: list };
  }
  const file = repo.read(path);
  if (file === undefined) return { code: "FACT_FILE_MISSING", why: path };
  const place = placeOf(file, within);
  const number = place === undefined ? undefined : numberOf(place, symbol);
  return number === undefined ? { code: "FACT_NOT_READ", why: `${path} gives ${symbol} no single number` } : { number };
}

function readFacts(source, repo, errors) {
  const numbers = new Map();
  for (const [name, fact] of Object.entries(source.facts ?? {})) {
    const { number, code, why } = readFact(fact, source, repo);
    if (code) errors.push({ code, where: `${name}: ${why}` });
    else numbers.set(name, number);
  }
  return numbers;
}

/** `text` with each hole filled; a hole no fact fills, or a number typed beside them, is an error at `where`. */
function filled(text, where, { source, numbers, used, errors }) {
  if (TYPED.test(text.replace(HOLE, "").replace(NAMES, ""))) errors.push({ code: "FACT_TYPED_BY_HAND", where: `${where}: ${text}` });
  return text.replace(HOLE, (hole, name, form) => {
    used.add(name);
    if (!Object.hasOwn(source.facts ?? {}, name) || !Object.hasOwn(FORMS, String(form))) errors.push({ code: "FACT_UNKNOWN", where: `${where}: ${hole}` });
    return numbers.has(name) && FORMS[form] ? FORMS[form](numbers.get(name)) : hole;
  });
}

function filledIn(value, where, context) {
  if (typeof value === "string") return filled(value, where, context);
  if (Array.isArray(value)) return value.map((each, index) => filledIn(each, `${where}[${index}]`, context));
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, each]) => [key, NOT_PROSE.has(key) ? each : filledIn(each, where === "" ? key : `${where}.${key}`, context)]));
}

/** The source with its numbers in place and without its `facts`, and the reasons a number is refused. */
export function withFacts(source, repo) {
  const errors = [];
  const context = { source, numbers: readFacts(source, repo, errors), used: new Set(), errors };
  const { facts, ...prose } = source;
  const value = filledIn(prose, "", context);
  for (const name of Object.keys(facts ?? {})) if (!context.used.has(name)) errors.push({ code: "FACT_UNUSED", where: name });
  return { value, errors };
}
