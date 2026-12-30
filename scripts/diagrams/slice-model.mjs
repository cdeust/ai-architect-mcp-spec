/**
 * slice-model.mjs — the reading of docs/diagrams/spec-slice.json.
 *
 * The file says what Spec's slice of the playbook builds, leaves open or plans,
 * and why. This module refuses a file that says more than the repository shows:
 * a `ready` capability names code and a test that exist, the test sits in a
 * project of the root vitest config, uniquely declares the named test, and its body mentions
 * a name the code also holds; a `next` names its entry in docs/ROADMAP.md and
 * says in one sentence what is missing (`missing`), as a `gap` does (`gap`). A test that proves a capability carries the
 * marker `spec-slice: <id>`: a ready row requires it in its test, and a gap or
 * next row is refused while any test the suite runs still carries it, so a
 * capability cannot be turned into a gap by editing this file alone. Nothing
 * here executes a test or attests semantic relevance: a passing run and review are separate evidence. The repository is read through
 * `repo.read(path)` (the text or undefined) and `repo.list(dir)` (the files
 * under a directory, recursively).
 */

import { parseSync } from "vite";
import { codeOf } from "./code-line.mjs";
import { checkOrder, stageOfFile } from "./run-order.mjs";

export const STATUSES = ["ready", "gap", "next"];
export const COLUMNS = ["Plan", "Design", "Build", "Test", "Deploy", "Maintain"];
// Spec's stages only: the stations of architect-os are drawn in the picture
// it generates, docs/diagrams/three-repositories.svg (shared-data.mjs), never as stages here.
export const OWNERS = ["spec"];
export const PAIRED_STAGE = "paired";
export const PLAYBOOK_PAGES = 54;
export const ROADMAP_PATH = "docs/ROADMAP.md";
export const VITEST_ROOT = "vitest.config.mts";
// A status word is drawn only inside its badge (the typography rule of
// architect-os journal section 226, ported): a title that carries one would
// state a status the badge does not compute.
export const STATUS_WORD = /\b(ready|gap|next)\b/i;

const KEYS = {
  slice: ["version", "playbook", "practices", "edges", "stages", "architect_os", "capabilities", "live_runs"],
  playbook: ["title", "pdf", "sha256", "figure", "outside_figure"],
  practice: ["id", "title", "column", "pages", "outside"],
  edge: ["from", "to", "kind"],
  stage: ["id", "number", "title", "owner", "runs", "short", "text", "example"],
  example: ["path", "title", "says"],
  architect_os: ["repository", "commit", "note"],
  capability: ["id", "stage", "title", "status", "practice", "page", "code", "tests", "gap", "absent", "roadmap", "missing"],
  absent: ["path", "symbol"],
  code: ["path", "symbol"],
  test: ["path", "title", "mentions"],
  live: ["id", "date", "spec_commit", "record", "exercised", "outcome", "not_exercised"],
  record: ["repository", "commit", "path"],
};

const LIST_KIND = { practices: "practice", edges: "edge", stages: "stage", capabilities: "capability", live_runs: "live" };

// A path in a Markdown link and an id in an SVG attribute or a test marker are
// written as they are, so each is held to a closed set of characters.
const SAFE_PATH = /^[A-Za-z0-9._/-]+$/;
const SAFE_ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const ROADMAP_ID = /^[A-Z]+-[0-9]+$/;

const isText = (v) => typeof v === "string" && v.trim().length > 0;
const isList = (v) => Array.isArray(v);

function keysOf(kind, value, where, errors) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    errors.push({ code: "SLICE_NOT_OBJECT", where });
    return false;
  }
  for (const key of Object.keys(value)) {
    if (!KEYS[kind].includes(key)) errors.push({ code: "SLICE_UNKNOWN_KEY", where: `${where}.${key}` });
  }
  return true;
}

function unique(items, where, errors) {
  const seen = new Set();
  for (const item of items) {
    if (seen.has(item.id)) errors.push({ code: "SLICE_DUPLICATE_ID", where: `${where}:${item.id}` });
    seen.add(item.id);
  }
  return seen;
}

function checkPlaybook(slice, errors) {
  if (!keysOf("playbook", slice.playbook, "playbook", errors)) return;
  for (const key of KEYS.playbook) {
    if (!isText(slice.playbook[key])) errors.push({ code: "SLICE_MISSING_TEXT", where: `playbook.${key}` });
  }
  if (!/^[0-9a-f]{64}$/.test(slice.playbook.sha256)) errors.push({ code: "SLICE_BAD_SHA256", where: "playbook.sha256" });
}

function pagesHold(pages) {
  return isList(pages) && pages.length === 2 && pages.every(Number.isInteger) &&
    pages[0] >= 1 && pages[0] <= pages[1] && pages[1] <= PLAYBOOK_PAGES;
}

function checkPractice(practice, index, errors) {
  const where = `practices[${index}]`;
  if (!isText(practice.id) || !isText(practice.title)) errors.push({ code: "SLICE_MISSING_TEXT", where });
  if (!COLUMNS.includes(practice.column)) errors.push({ code: "SLICE_BAD_COLUMN", where });
  if (!pagesHold(practice.pages)) errors.push({ code: "SLICE_BAD_PAGES", where });
  if (practice.outside !== undefined && !isText(practice.outside)) errors.push({ code: "SLICE_MISSING_TEXT", where: `${where}.outside` });
}

function checkEdges(slice, practiceIds, errors) {
  const seen = new Set();
  slice.edges.forEach((edge, index) => {
    const where = `edges[${index}]`;
    if (!practiceIds.has(edge.from) || !practiceIds.has(edge.to)) errors.push({ code: "SLICE_UNKNOWN_PRACTICE", where });
    if (edge.from === edge.to) errors.push({ code: "SLICE_SELF_EDGE", where });
    if (edge.kind !== "requires" && edge.kind !== "helps") errors.push({ code: "SLICE_BAD_EDGE_KIND", where });
    const key = `${edge.from}>${edge.to}`;
    if (seen.has(key)) errors.push({ code: "SLICE_DUPLICATE_EDGE", where });
    seen.add(key);
  });
}

/**
 * An example shows words a file of the repository holds, never words written
 * for the image: each row is who speaks and what they say, and `path` holds
 * what they say as it is.
 */
export function checkExample(example, where, repo, errors) {
  if (!keysOf("example", example, where, errors)) return;
  const text = repo.read(example.path);
  if (text === undefined) return errors.push({ code: "EXAMPLE_FILE_MISSING", where: `${where}:${example.path}` });
  if (example.title !== undefined && !isText(example.title)) errors.push({ code: "SLICE_MISSING_TEXT", where: `${where}.title` });
  const rows = isList(example.says) && example.says.length > 0 && example.says.every((row) => isList(row) && row.length === 2 && row.every(isText));
  if (!rows) return errors.push({ code: "SLICE_MISSING_TEXT", where: `${where}.says` });
  for (const [, says] of example.says) {
    if (!text.includes(says)) errors.push({ code: "EXAMPLE_NOT_HELD", where: `${where}:${says}` });
  }
}

function checkStages(slice, repo, errors) {
  slice.stages.forEach((stage, index) => {
    const where = `stages[${index}]`;
    if (stage.number !== index + 1) errors.push({ code: "SLICE_STAGE_ORDER", where });
    if (!OWNERS.includes(stage.owner)) errors.push({ code: "SLICE_BAD_OWNER", where });
    if (!isText(stage.title) || !isText(stage.short) || !isText(stage.text)) errors.push({ code: "SLICE_MISSING_TEXT", where });
    checkExample(stage.example, `${where}.example`, repo, errors);
  });
  if (keysOf("architect_os", slice.architect_os, "architect_os", errors)) {
    if (!/^[0-9a-f]{40}$/.test(slice.architect_os.commit)) errors.push({ code: "SLICE_BAD_COMMIT", where: "architect_os.commit" });
    if (!isText(slice.architect_os.repository) || !isText(slice.architect_os.note)) errors.push({ code: "SLICE_MISSING_TEXT", where: "architect_os" });
  }
}

/** The stages go through a run in the order of the code, and a capability stands in the one whose part of the run its code is the handler of. */
function checkRuns(slice, repo, errors) {
  checkOrder(slice.stages.flatMap((stage) => stage.runs ?? []), repo, { code: "SLICE_RUN_ORDER_DIFFERS", where: "stages" }, errors);
  const stageOf = new Map(slice.stages.flatMap(({ id, runs = [] }) => runs.map((each) => [each, id])));
  slice.capabilities.forEach((cap, index) => {
    for (const { path } of isList(cap.code) ? cap.code.filter((entry) => isText(entry?.path)) : []) {
      const stage = stageOf.get(stageOfFile(repo, path));
      if (stage !== undefined && stage !== cap.stage) errors.push({ code: "CAPABILITY_OUTSIDE_ITS_STAGE", where: `capabilities[${index}]: ${path} runs in ${stage}` });
    }
  });
}

/** The directories of the vitest projects the root config lists: a test elsewhere is never run. */
export function vitestProjects(repo) {
  const text = repo.read(VITEST_ROOT);
  if (text === undefined) return [];
  return [...text.matchAll(/"\.\/([^"]+)\/vitest\.config\.m?ts"/g)].map((match) => match[1]);
}

function inProject(path, projects) {
  return projects.some((dir) => {
    if (!path.startsWith(`${dir}/`)) return false;
    return dir.startsWith("packages/") ? path.startsWith(`${dir}/src/`) && path.endsWith(".test.ts") : path.endsWith(".test.mjs");
  });
}

function checkCode(entry, where, repo, errors) {
  if (!keysOf("code", entry, where, errors)) return undefined;
  if (!SAFE_PATH.test(entry.path)) errors.push({ code: "SLICE_BAD_PATH", where });
  const text = repo.read(entry.path);
  if (text === undefined) errors.push({ code: "EVIDENCE_MISSING_FILE", where: `${where}:${entry.path}` });
  else if (!isText(entry.symbol) || !codeOf(entry.path, text).includes(entry.symbol)) errors.push({ code: "EVIDENCE_SYMBOL_ABSENT", where: `${where}:${entry.symbol}` });
  return text;
}

/** Only named value imports from Vitest are registration functions. */
function vitestBindings(program) {
  const bindings = new Map();
  for (const statement of program.body) {
    if (statement.type !== "ImportDeclaration" || statement.source.value !== "vitest" || statement.importKind === "type") continue;
    for (const spec of statement.specifiers) {
      if (spec.type === "ImportSpecifier" && spec.importKind !== "type") {
        bindings.set(spec.local.name, spec.imported.name);
      }
    }
  }
  return bindings;
}

/** Fail closed on local shadowing of an imported registrar, including destructured bindings. */
function suiteBindings(callback, outer) {
  const active = new Map(outer);
  function remove(pattern) {
    if (!pattern) return;
    if (pattern.type === "Identifier") active.delete(pattern.name);
    else if (pattern.type === "ArrayPattern") pattern.elements.forEach(remove);
    else if (pattern.type === "ObjectPattern") pattern.properties.forEach(prop => remove(prop.type === "RestElement" ? prop.argument : prop.value));
    else if (pattern.type === "RestElement") remove(pattern.argument);
    else if (pattern.type === "AssignmentPattern") remove(pattern.left);
  }
  function scan(node) {
    if (!node || typeof node !== "object") return;
    if (["FunctionDeclaration", "ClassDeclaration", "TSEnumDeclaration", "TSModuleDeclaration"].includes(node.type)) { remove(node.id); return; }
    if (["ArrowFunctionExpression", "FunctionExpression", "ClassExpression"].includes(node.type)) return;
    if (node.type === "VariableDeclarator") remove(node.id);
    // A nested block may hoist a var; attributing a shadow conservatively never invents evidence.
    for (const child of Object.values(node)) scan(child);
  }
  remove(callback.id);
  callback.params.forEach(remove);
  scan(callback.body);
  return active;
}

/**
 * The declarations of a test file, read once for a text. They depend on the text and on its language alone, and one
 * check asks for them again for each capability a file proves and each marker it carries; parsing is most of what a
 * check costs.
 */
const declared = { "test.ts": new Map(), "test.mjs": new Map() };
function declarations(path, text) {
  const language = path.endsWith(".ts") ? "test.ts" : "test.mjs";
  const known = declared[language];
  if (!known.has(text)) known.set(text, declarationsOf(language, text));
  return known.get(text);
}

/** Static witness index, not a test result: only ordinary, unconditionally declared Vitest tests count. */
function declarationsOf(language, text) {
  const { program, comments, errors } = parseSync(language, text);
  if (errors.length) return [];
  const found = [];
  function visit(statements, bindings) {
    for (const statement of statements) {
      const call = statement.expression;
      if (statement.type !== "ExpressionStatement" || call?.type !== "CallExpression" || call.callee.type !== "Identifier") continue;
      const [title, body] = call.arguments;
      if (body?.type !== "ArrowFunctionExpression" && body?.type !== "FunctionExpression") continue;
      const name = bindings.get(call.callee.name);
      if (name === "describe") { if (body.body.type === "BlockStatement") visit(body.body.body, suiteBindings(body, bindings)); continue; }
      if (!["test", "it"].includes(name) || title?.type !== "Literal" || typeof title.value !== "string") continue;
      const comment = comments.findLast(entry => entry.end <= statement.start);
      const markers = comment?.type === "Line" && !text.slice(comment.end, statement.start).trim()
        ? [...comment.value.matchAll(/(?:^|\s)spec-slice: ([a-z0-9-]+)(?=\s|$)/g)].map(match => match[1]) : [];
      found.push({ title: title.value, markers, body: body.body, start: statement.start });
    }
  }
  visit(program.body, vitestBindings(program));
  return found;
}

/** Registration line expected in Vitest's own static collection output (verified by the diagram suite). */
export function witnessLine(path, text, title) {
  const matches = declarations(path, text).filter(test => test.title === title);
  return matches.length === 1 ? text.slice(0, matches[0].start).split("\n").length : undefined;
}

/** Comments, imports and neighbouring test bodies are not references of this witness. */
function mentions(node, name) {
  if (!node || typeof node !== "object") return false;
  if (node.type === "Identifier" && node.name === name) return true;
  if (node.type === "Literal" && (typeof node.value === "string" && node.value.includes(name) || node.regex?.pattern.includes(name))) return true;
  if (node.type === "TemplateElement" && node.value.raw.includes(name)) return true;
  return Object.values(node).some(value => mentions(value, name));
}

/** The capability ids marked on a statically active test declaration. */
export function markedCapabilities(repo, projects) {
  const marked = new Set();
  for (const dir of projects) {
    for (const path of repo.list(dir).filter((file) => inProject(file, projects))) {
      const text = repo.read(path);
      if (text?.includes("spec-slice:")) {
        for (const test of declarations(path, text)) for (const id of test.markers) marked.add(id);
      }
    }
  }
  return marked;
}

/** A test of the capability `id`: it runs, it is marked with it, and it names what one of its code files holds. */
function checkTest(entry, where, { id, codeTexts, repo, projects }, errors) {
  if (!keysOf("test", entry, where, errors)) return;
  if (!SAFE_PATH.test(entry.path)) errors.push({ code: "SLICE_BAD_PATH", where });
  const text = repo.read(entry.path);
  if (text === undefined) return errors.push({ code: "EVIDENCE_MISSING_FILE", where: `${where}:${entry.path}` });
  if (!inProject(entry.path, projects)) return errors.push({ code: "EVIDENCE_TEST_NOT_RUN", where: `${where}:${entry.path}` });
  const hits = declarations(entry.path, text).filter(test => test.title === entry.title);
  if (!isText(entry.title) || hits.length !== 1) return errors.push({ code: "EVIDENCE_TEST_TITLE_ABSENT", where: `${where}:${entry.title}` });
  const [test] = hits;
  if (!test.markers.includes(id)) errors.push({ code: "EVIDENCE_TEST_UNMARKED", where: `${where}:${id}` });
  if (!isText(entry.mentions) || !mentions(test.body, entry.mentions) || !codeTexts.some(code => code?.includes(entry.mentions))) {
    errors.push({ code: "EVIDENCE_TEST_UNLINKED", where: `${where}:${entry.mentions}` });
  }
}

function checkReady(cap, where, context, errors) {
  const { repo } = context;
  const open = ["gap", "roadmap", "absent", "missing"].some((key) => cap[key] !== undefined);
  if (open) errors.push({ code: "READY_WITH_OPEN_ITEM", where });
  if (!isList(cap.code) || cap.code.length === 0 || !isList(cap.tests) || cap.tests.length === 0) {
    return errors.push({ code: "READY_WITHOUT_EVIDENCE", where });
  }
  const codeTexts = cap.code.map((entry, i) => checkCode(entry, `${where}.code[${i}]`, repo, errors));
  const proven = { ...context, id: cap.id, codeTexts };
  cap.tests.forEach((entry, i) => checkTest(entry, `${where}.tests[${i}]`, proven, errors));
}

/**
 * A gap names where its building would show (a file and a name it would hold);
 * once the name is there, the gap is refused as built, so a capability that
 * lands cannot stay drawn as missing.
 */
function checkAbsent(cap, where, repo, errors) {
  if (!isList(cap.absent) || cap.absent.length === 0) return errors.push({ code: "GAP_WITHOUT_PROBE", where });
  cap.absent.forEach((entry, i) => {
    const at = `${where}.absent[${i}]`;
    if (!keysOf("absent", entry, at, errors)) return;
    if (!isText(entry.path) || !isText(entry.symbol)) return errors.push({ code: "SLICE_MISSING_TEXT", where: at });
    if (repo.read(entry.path)?.includes(entry.symbol)) errors.push({ code: "GAP_BUILT", where: `${at}:${entry.symbol}` });
  });
}

function checkOpen(cap, where, context, errors) {
  const { repo, roadmap } = context;
  if (context.marked.has(cap.id)) errors.push({ code: "OPEN_STILL_PROVEN", where: `${where}:spec-slice: ${cap.id}` });
  if (cap.code !== undefined || cap.tests !== undefined) errors.push({ code: "OPEN_WITH_EVIDENCE", where });
  if (cap.status === "gap") {
    if (!isText(cap.gap)) errors.push({ code: "GAP_WITHOUT_REASON", where });
    if (cap.roadmap !== undefined || cap.missing !== undefined) errors.push({ code: "GAP_WITH_ROADMAP", where });
    return checkAbsent(cap, where, repo, errors);
  }
  if (cap.gap !== undefined || cap.absent !== undefined) errors.push({ code: "NEXT_WITH_GAP", where });
  if (!isText(cap.missing)) errors.push({ code: "NEXT_WITHOUT_REASON", where });
  const listed = roadmap !== undefined && roadmap.includes(`**${cap.roadmap}**`);
  if (!ROADMAP_ID.test(cap.roadmap) || !listed) errors.push({ code: "NEXT_WITHOUT_ROADMAP", where });
}

function checkCapability(cap, index, context, errors) {
  const where = `capabilities[${index}]`;
  if (!isText(cap.id) || !isText(cap.title)) errors.push({ code: "SLICE_MISSING_TEXT", where });
  if (!SAFE_ID.test(cap.id)) errors.push({ code: "SLICE_BAD_ID", where });
  if (STATUS_WORD.test(cap.title)) errors.push({ code: "TYPOGRAPHY_STATUS_WORD", where });
  if (!context.specStages.has(cap.stage)) errors.push({ code: "CAPABILITY_OUTSIDE_SPEC", where });
  if (cap.practice !== undefined || cap.page !== undefined) {
    const practice = context.practices.get(cap.practice);
    if (!practice) errors.push({ code: "SLICE_UNKNOWN_PRACTICE", where });
    else if (!Number.isInteger(cap.page) || cap.page < practice.pages[0] || cap.page > practice.pages[1]) {
      errors.push({ code: "SLICE_PAGE_OUTSIDE_PRACTICE", where });
    }
  }
  if (!STATUSES.includes(cap.status)) return errors.push({ code: "SLICE_BAD_STATUS", where });
  if (cap.status === "ready") checkReady(cap, where, context, errors);
  else checkOpen(cap, where, context, errors);
}

function checkPracticeCoverage(slice, errors) {
  const cited = new Set(slice.capabilities.map((cap) => cap.practice).filter(Boolean));
  for (const practice of slice.practices) {
    const outside = practice.outside !== undefined;
    if (cited.has(practice.id) && outside) errors.push({ code: "PRACTICE_CITED_AND_OUTSIDE", where: practice.id });
    if (!cited.has(practice.id) && !outside) errors.push({ code: "PRACTICE_UNACCOUNTED", where: practice.id });
  }
}

function checkLiveRuns(slice, errors) {
  const ready = new Set(slice.capabilities.filter((cap) => cap.status === "ready").map((cap) => cap.id));
  slice.live_runs.forEach((run, index) => {
    const where = `live_runs[${index}]`;
    if (keysOf("record", run.record, `${where}.record`, errors)) {
      const { repository, commit, path } = run.record;
      if (!/^[0-9a-f]{40}$/.test(commit)) errors.push({ code: "SLICE_BAD_COMMIT", where: `${where}.record.commit` });
      if (!SAFE_PATH.test(repository) || !SAFE_PATH.test(path)) errors.push({ code: "SLICE_BAD_PATH", where: `${where}.record` });
    }
    if (!/^[0-9a-f]{40}$/.test(run.spec_commit)) errors.push({ code: "SLICE_BAD_COMMIT", where: `${where}.spec_commit` });
    for (const key of ["outcome", "not_exercised"]) {
      if (!isText(run[key])) errors.push({ code: "SLICE_MISSING_TEXT", where: `${where}.${key}` });
    }
    if (!isList(run.exercised)) return errors.push({ code: "SLICE_NOT_LIST", where: `${where}.exercised` });
    for (const id of run.exercised) {
      if (!ready.has(id)) errors.push({ code: "LIVE_RUN_NOT_READY", where: `${where}:${id}` });
    }
  });
}

/**
 * Every reason the file is refused, as `{code, where}`; an empty list means it
 * holds. `repo.read(path)` gives a file of the repository, or undefined.
 */
export function validateSlice(slice, repo) {
  const errors = [];
  if (!keysOf("slice", slice, "slice", errors)) return errors;
  if (slice.version !== 1) errors.push({ code: "SLICE_BAD_VERSION", where: "version" });
  for (const key of ["practices", "edges", "stages", "capabilities", "live_runs"]) {
    if (!isList(slice[key])) return [...errors, { code: "SLICE_NOT_LIST", where: key }];
    // An entry that is not an object refuses the file before any rule reads it.
    slice[key].forEach((entry, index) => keysOf(LIST_KIND[key], entry, `${key}[${index}]`, errors));
  }
  if (errors.some((error) => error.code === "SLICE_NOT_OBJECT")) return errors;
  checkPlaybook(slice, errors);
  slice.practices.forEach((practice, index) => checkPractice(practice, index, errors));
  const practiceIds = unique(slice.practices, "practices", errors);
  checkEdges(slice, practiceIds, errors);
  checkStages(slice, repo, errors);
  checkRuns(slice, repo, errors);
  unique(slice.stages, "stages", errors);
  unique(slice.capabilities, "capabilities", errors);
  const specStages = new Set([...slice.stages.filter((s) => s.owner === "spec").map((s) => s.id), PAIRED_STAGE]);
  const projects = vitestProjects(repo);
  const context = {
    repo, specStages, projects, roadmap: repo.read(ROADMAP_PATH), marked: markedCapabilities(repo, projects),
    practices: new Map(slice.practices.map((practice) => [practice.id, practice])),
  };
  slice.capabilities.forEach((cap, index) => checkCapability(cap, index, context, errors));
  checkPracticeCoverage(slice, errors);
  checkLiveRuns(slice, errors);
  return errors;
}

/**
 * The coverage of each practice the slice cites, computed from its capabilities
 * alone: `partial` when one of them is a gap, `planned` when none is a gap but
 * one is `next`, `covered` only when every one is ready; and `ready` of `total`.
 */
export function practiceCoverage(slice) {
  const coverage = new Map();
  for (const practice of slice.practices) {
    const caps = slice.capabilities.filter((cap) => cap.practice === practice.id);
    if (caps.length === 0) continue;
    const ready = caps.filter((cap) => cap.status === "ready").length;
    const state = caps.some((cap) => cap.status === "gap") ? "partial" : ready === caps.length ? "covered" : "planned";
    coverage.set(practice.id, { state, ready, total: caps.length });
  }
  return coverage;
}

/** What an open capability still misses, in one sentence; undefined for one that is built. */
export const whatIsMissing = (cap) => (cap.status === "gap" ? cap.gap : cap.missing);

/** Entry points of the figure: practices that no `requires` edge points into. */
export function entryPractices(slice) {
  const required = new Set(slice.edges.filter((edge) => edge.kind === "requires").map((edge) => edge.to));
  return new Set(slice.practices.map((practice) => practice.id).filter((id) => !required.has(id)));
}

export function statusCounts(slice) {
  const counts = { ready: 0, gap: 0, next: 0 };
  for (const cap of slice.capabilities) counts[cap.status] += 1;
  return counts;
}
