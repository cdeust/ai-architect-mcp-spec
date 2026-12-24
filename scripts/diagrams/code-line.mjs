/**
 * code-line.mjs — the line of a file that holds what a picture says. A source
 * names the file and the line as it is written there (`path`, `symbol`), and
 * the job of a workflow when the line stands in several (`job`). The line must
 * be there once, and outside a comment: a name left in a comment, or a second
 * one that would answer for the first, proves nothing.
 */

import { parseSync } from "vite";
import { jobText } from "./workflow-reader.mjs";

const SCRIPT = /\.(?:ts|mjs|js)$/;
/** A text of Python is kept, one between three quotes is not: it documents. */
const PYTHON = /"""[\s\S]*?"""|'''[\s\S]*?'''|("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*')|#.*/g;
/** In a workflow and in a script of the shell a comment starts a line or follows a blank. */
const MARKED = /(^|\s)#.*$/gm;

/** What each script gave, by its text: one check asks for the same files again, and parsing is most of its cost. */
const parsed = new Map();
function withoutScriptComments(text) {
  if (!parsed.has(text)) {
    const { comments, errors } = parseSync("code.ts", text);
    // What cannot be read holds nothing.
    parsed.set(text, errors.length > 0 ? "" : comments.reduceRight((kept, { start, end }) => kept.slice(0, start) + kept.slice(end), text));
  }
  return parsed.get(text);
}

/** The text of a file without its comments. */
export function codeOf(path, text) {
  if (SCRIPT.test(path)) return withoutScriptComments(text);
  if (path.endsWith(".py")) return text.replace(PYTHON, (_whole, kept = "") => kept);
  return /\.(?:ya?ml|sh)$/.test(path) ? text.replace(MARKED, "$1") : text;
}

/** The line a source names is in its file, once and outside a comment. */
export function checkCode({ path, job, symbol }, repo, errors) {
  const text = repo.read(path);
  if (text === undefined) return errors.push({ code: "STRUCTURE_PATH_MISSING", where: path });
  const code = codeOf(path, text);
  const times = symbol ? (job === undefined ? code : jobText(code, job)).split(symbol).length - 1 : 0;
  if (times === 1) return;
  errors.push({ code: times === 0 ? "STRUCTURE_SYMBOL_ABSENT" : "STRUCTURE_SYMBOL_TWICE", where: `${path}${job === undefined ? "" : `, job ${job}`}:${symbol}` });
}

/** A list the picture draws must hold the names the code holds, all of them, in any order. */
export function checkNames(drawn, held, { code, where }, errors) {
  const [said, read] = [drawn, held].map((list) => [...list].sort().join(", "));
  if (said !== read || held.length === 0) errors.push({ code, where: `${where}: ${said} is not ${read}` });
}
