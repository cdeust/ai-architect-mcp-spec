/**
 * The decisions of the delivery gate. No process, no file, no clock here:
 * what touches the machine comes in through `ports`, so every decision is
 * run in a test with a double and is inside the gate's own mutation
 * perimeter. `gate.mjs` holds the adapters and nothing else.
 *
 * What the gate runs, what counts as production code, what a sandboxed
 * operation may reach and what the guard refuses are in descriptive files
 * (`delivery-gate.json`, `profiles/*.json`): nothing here names a command or
 * a path of this repository.
 *
 * Threat model (CONTRIBUTING.md, "The delivery gate"):
 *   - what a check executes (dependencies, build scripts, tests) is not
 *     trusted: it runs in a sandbox, on a copy of the committed tree, and
 *     can write that copy and nothing else, nor read the user's files;
 *   - a commit is judged by the gate of the base revision, never by its own;
 *   - nothing on the machine requires a verdict before a push (owner decision,
 *     1 December 2026): the hosted gate (gate.yml) judges the head of every
 *     pull request, and the resolver merges no other head; git's pre-push
 *     hook is an optional tool, and a forged verdict is not stopped here.
 */
import { createHash } from "node:crypto";

/** A refusal to run or to judge: configuration, repository state, sandbox. */
export class Refusal extends Error {}

// ─── Configuration ──────────────────────────────────────────────────────────

const isText = (value) => typeof value === "string" && value !== "";
const isTextList = (value) => Array.isArray(value) && value.every(isText);
const isArgv = (value) => isTextList(value) && value.length > 0;

function expression(source, where) {
  if (!isText(source)) throw new Refusal(`delivery-gate.json: ${where} must be a regular expression`);
  try {
    return new RegExp(source);
  } catch (error) {
    throw new Refusal(`delivery-gate.json: ${where} is not a regular expression (${error.message})`);
  }
}

/**
 * precondition:  `raw` is delivery-gate.json, parsed.
 * postcondition: `raw`, when every key the gate reads is there with its
 *                type; else a Refusal that names the first faulty key. The
 *                gate validates before it runs anything: a malformed file
 *                never becomes a check that did not run or a guard that let
 *                a call through.
 */
export function validateConfig(raw) {
  const fail = (what) => {
    throw new Refusal(`delivery-gate.json: ${what}`);
  };
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) fail("must be an object");
  if (!isText(raw.base)) fail("base must be a git revision");
  if (!Array.isArray(raw.checks)) fail("checks must be a list");
  raw.checks.forEach((check, index) => {
    if (!isText(check?.name)) fail(`checks[${index}].name must be a name`);
    if (!isText(check.profile)) fail(`checks[${index}].profile must name a profile`);
    if (!isArgv(check.command)) fail(`checks[${index}].command must be a list of arguments`);
  });
  const mutation = raw.mutation;
  if (mutation === null || typeof mutation !== "object") fail("mutation must be an object");
  expression(mutation.production, "mutation.production");
  if (!isArgv(mutation.list)) fail("mutation.list must be a list of arguments");
  if (!isArgv(mutation.command)) fail("mutation.command must be a list of arguments");
  if (!isText(mutation.report)) fail("mutation.report must be a path");
  if (!isText(mutation.profile)) fail("mutation.profile must name a profile");
  if (!isTextList(raw.carry)) fail("carry must be a list of directory names");
  const guard = raw.guard;
  if (guard === null || typeof guard !== "object") fail("guard must be an object");
  expression(guard.start, "guard.start");
  const written = (source, where) => expression(fill(source, guardWords(guard)), where);
  written(guard.git, "guard.git");
  if (!Array.isArray(guard.refuse)) fail("guard.refuse must be a list");
  guard.refuse.forEach((rule, index) => {
    written(rule?.pattern, `guard.refuse[${index}].pattern`);
    if (!isText(rule.why)) fail(`guard.refuse[${index}].why must say why`);
  });
  if (!isTextList(guard.refusedTools)) fail("guard.refusedTools must be a list of tool names");
  if (Object.hasOwn(raw, "hosted")) hostedConfig(raw);
  return raw;
}

// ─── The lines a change touches ─────────────────────────────────────────────

/**
 * precondition:  `diff` is `git diff -U0` of ONE file. Which file is known
 *                to the caller, from a list git gave with its names intact:
 *                no file header is read here, so a quoted name, a name with
 *                a space or a line of content that looks like a header
 *                cannot move a hunk to another file.
 * postcondition: the ranges of lines the diff adds or changes, as
 *                [first, last] in the new file, in order. A hunk that only
 *                deletes adds no range: no line of it is left to mutate.
 */
export function hunkRanges(diff) {
  const ranges = [];
  for (const line of diff.split("\n")) {
    // A line of content starts with "+", "-", " " or "\": never with "@".
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (!hunk) continue;
    const first = Number(hunk[1]);
    const count = hunk[2] === undefined ? 1 : Number(hunk[2]);
    if (count > 0) ranges.push([first, first + count - 1]);
  }
  return ranges;
}

/** The ends of a line for the parser of the mutation tool. source: ECMA-262 §12.3, LineTerminatorSequence. */
const LINE_END = /\r\n?|[\n\u2028\u2029]/;

/**
 * precondition:  `ranges` are the hunkRanges of the file whose text is
 *                `source`: git ends a line at "\n" and nowhere else.
 * postcondition: the same places in the lines of the mutation tool, which
 *                ends one at each LINE_END: the lines a mutant is told by, in
 *                the list and in a report. A Refusal when a range is past the
 *                end of the text: it is the change of another one.
 */
export function toolRanges(ranges, source) {
  const starts = [1];
  for (const line of source.split("\n")) starts.push(starts.at(-1) + `${line}\n`.split(LINE_END).length - 1);
  return ranges.map(([first, last]) => {
    if (last >= starts.length) throw new Refusal(`git gives a change at line ${last} of a text of ${starts.length - 1}`);
    return [starts[first - 1], starts[last] - 1];
  });
}

/** The names among `names` that are production code. */
export function productionFiles(names, production) {
  const isProduction = new RegExp(production);
  return names.filter((name) => isProduction.test(name));
}

/**
 * The names the gate will not hand to the mutation tool: it reads its file
 * arguments as patterns, split on commas, so `[id].ts` or `a,b.ts` would be
 * mutated as something else, or as nothing, without an error.
 */
export function unsafeNames(names) {
  return names.filter((name) => !/^[\w@./-]+$/.test(name));
}

/**
 * postcondition: the lines of `source` that turn mutation off for more than
 *                the next line (the tool's directive to disable, for `all`
 *                or for a mutator, without `next-line`): 1-based, in order.
 *                The gate accepts a mark on one line with its reason; a mark
 *                over a file or a block would give every mutant under it
 *                that one reason. The words are looked for anywhere in a
 *                line, a comment that only quotes them included: this file
 *                does not write them out for that reason.
 */
export function blanketDisables(source) {
  return source.split("\n").flatMap((line, index) => (/\bStryker\s+disable\b(?!\s+next-line\b)/.test(line) ? [index + 1] : []));
}

// ─── The mutants of a change ────────────────────────────────────────────────

/**
 * The statuses that say a test saw the mutant. RuntimeError and CompileError
 * are among them: the mutated code did not load or did not compile, which no
 * run of the suite survives. Every other status, one a later version of the
 * tool adds included, is undetected.
 */
const DETECTED = new Set(["Killed", "Timeout", "RuntimeError", "CompileError"]);
const EQUIVALENT = /^equivalent: \S/;

/**
 * precondition:  `report` is a mutation-testing-report-schema document, its
 *                file paths relative to the repository; `changes` maps each
 *                changed production file to its toolRanges.
 * postcondition: `judged` counts the mutants that touch a changed line;
 *                `undetected` lists those no test saw, as { file, line,
 *                mutator, status, replacement }, in report order. A mutant
 *                touches a line when its span overlaps a changed range, so
 *                an expression written on several lines is judged when any
 *                of its lines changed. A mutant the source marks is passed
 *                only when its reason starts with "equivalent: ": a blanket
 *                disable, or one without a reason, is undetected.
 */
export function judgeMutants(report, changes) {
  const undetected = [];
  let judged = 0;
  for (const [file, { mutants }] of Object.entries(report.files)) {
    const ranges = changes.get(file);
    if (!ranges) continue;
    for (const mutant of mutants) {
      const { start } = mutant.location;
      if (!touches(ranges, mutant.location)) continue;
      judged += 1;
      const passed =
        DETECTED.has(mutant.status) ||
        (mutant.status === "Ignored" && EQUIVALENT.test(mutant.statusReason));
      if (!passed) {
        undetected.push({
          file,
          line: start.line,
          mutator: mutant.mutatorName,
          status: mutant.status,
          replacement: mutant.replacement ?? "",
        });
      }
    }
  }
  return { judged, undetected };
}

// ─── The mutants to run, and their shares ───────────────────────────────────
//
// The gate runs the mutants it judges and no other: those whose span overlaps
// a changed line. mutants.mjs lists them in the copy; a lane runs its share of
// the list, and the judge checks that the shares were run whole. source:
// measured on 2026-12-23 on the pull requests 507, 508, 510 and 511, whose
// lanes ran whole files: 9,729 mutants ran for 1,308 judged.

/**
 * What the gate and its programs hand each other in the copy, at its root:
 * the changed lines of each file, the mutants listed on them, and the share
 * of them to run.
 */
export const CHANGES = ".gate-changes.json";
export const LISTED = ".gate-mutants.json";
export const SHARE = ".gate-share.json";

/** Whether a span ({ start, end }, lines from 1) overlaps one of `ranges` ([first, last] each): what makes a mutant judged. */
export function touches(ranges, { start, end }) {
  return ranges.some(([first, last]) => start.line <= last && end.line >= first);
}

/** What tells a mutant from every other of its change, as text: its file, its span, its mutator and its replacement. */
export function mutantKey({ file, start, end, mutator, replacement }) {
  return JSON.stringify([file, start.line, start.column, end.line, end.column, mutator, replacement]);
}

const before = (a, b) => a.line - b.line || a.column - b.column;
/** Whether the span `outer` holds the span `inner` whole. */
const holds = (outer, inner) => before(outer.start, inner.start) <= 0 && before(outer.end, inner.end) >= 0;

const byCodeUnit = (a, b) => (a < b ? -1 : Number(a > b));

/**
 * The mutants in the one order every reader of a list gives them: by file,
 * then as the text goes, an outer one before those that start with it; two of
 * one span by what tells them apart (mutantKey).
 */
export function inOrder(mutants) {
  return [...mutants].sort((a, b) => byCodeUnit(a.file, b.file) || before(a.start, b.start) || before(b.end, a.end) || byCodeUnit(mutantKey(a), mutantKey(b)));
}

/** A digest of a list of mutants, whatever order it comes in: two lists have the same when they hold the same mutants, each as often. */
export function mutantsDigest(mutants) {
  return createHash("sha256").update(JSON.stringify(inOrder(mutants).map(mutantKey))).digest("hex");
}

/**
 * precondition:  `mutants` are inOrder; `lanes` is at least 1.
 * postcondition: `lanes` shares that hold each mutant exactly once, each in
 *                the order of the list. A mutant and those nested in it are
 *                one group, closed once it holds an even share or more, but
 *                never between two mutants of one span: the tool runs all it
 *                makes of a span, or none. The largest group first goes to
 *                the lane with the fewest mutants, the lower number on a tie.
 *                The same list always gives the same shares.
 *
 *                The tool runs the mutants of a share and no other. It runs
 *                one that lies between two of the share, inside the one and
 *                around the other. A group is a piece of the list, which
 *                gives an outer mutant before those in it, so what lies
 *                between two of a group is in it. And a share holds one group
 *                of an outer mutant at most: every group but its last has an
 *                even share or more, and a lane that has as much receives
 *                nothing else, since when all have as much no mutant is left.
 */
export function shareMutants(mutants, lanes) {
  const even = Math.ceil(mutants.length / lanes);
  const groups = [];
  let outer;
  mutants.forEach((mutant, index) => {
    const nested = outer !== undefined && outer.file === mutant.file && holds(outer, mutant);
    if (!nested) outer = mutant;
    const sameSpan = nested && holds(mutant, mutants[index - 1]);
    if (sameSpan || (nested && groups.at(-1).length < even)) groups.at(-1).push(index);
    else groups.push([index]);
  });
  const shares = Array.from({ length: lanes }, () => []);
  for (const group of groups.sort((a, b) => b.length - a.length)) {
    shares.reduce((fewest, share) => (share.length < fewest.length ? share : fewest)).push(...group);
  }
  return shares.map((share) => share.sort((a, b) => a - b).map((index) => mutants[index]));
}

/** What the mutation tool is asked to mutate for `share`: the span of each mutant, once, as it reads a range (lines from 1, columns from 0). */
export function strykerRanges({ mutants }) {
  const range = ({ file, start, end }) => `${file}:${start.line}:${start.column - 1}-${end.line}:${end.column - 1}`;
  return [...new Set(mutants.map(range))];
}

/**
 * The question of lane-ignorer.mjs for `share` ({ mutants }): why a node of
 * the tool's tree of `file` (loc: lines from 1, columns from 0) is left out,
 * or undefined when it holds a mutant of the share or is one. Nothing is asked
 * of a file the share does not name.
 */
export function laneIgnorer({ mutants }) {
  const asked = Map.groupBy(mutants, ({ file }) => file);
  return (file, { loc }) => {
    const span = { start: { line: loc.start.line, column: loc.start.column + 1 }, end: { line: loc.end.line, column: loc.end.column + 1 } };
    return asked.get(file)?.some((mutant) => holds(span, mutant)) ? undefined : "not of this lane";
  };
}

/**
 * precondition:  `report` is a mutation-testing-report-schema document.
 * postcondition: { files, missing }: the mutants of `report` that are of
 *                `share`, file by file, with what the judge reads of each,
 *                and how many of the share the report does not name. What the
 *                tool ran besides is dropped: another lane answers for it, or
 *                no changed line asks for it.
 */
export function reportOfShare(report, share) {
  const left = new Set(share.map(mutantKey));
  const files = {};
  for (const [file, { mutants }] of Object.entries(report.files)) {
    for (const mutant of mutants) {
      if (!left.delete(mutantKey(mutantOf(file, mutant)))) continue;
      const { location, mutatorName, replacement, status, statusReason } = mutant;
      (files[file] ??= { mutants: [] }).mutants.push({ location, mutatorName, replacement, status, statusReason });
    }
  }
  return { files, missing: left.size };
}

/** A mutant the tool reports on `file`, as the gate lists one. */
function mutantOf(file, { location, mutatorName, replacement }) {
  return { file, start: location.start, end: location.end, mutator: mutatorName, replacement };
}

// ─── Sandbox profiles ───────────────────────────────────────────────────────

/**
 * precondition:  `path` is a PATH value; `separator` the one of the
 *                platform; `isAbsolute(dir)` says whether an entry is
 *                absolute; `inside(dir)` whether it lies in a tree that is
 *                judged or that an operation writes.
 * postcondition: PATH for the sandbox runtime and for the operation: the
 *                absolute entries that are in none of those trees, in order
 *                (an empty entry, which stands for the current directory, is
 *                not absolute).
 *                The runtime starts programs by name before the sandbox is
 *                up; an entry a check can write, or a relative one read from
 *                the copy, would hand it a program of the judged tree to run
 *                outside the sandbox.
 */
export function safePath(path, separator, { isAbsolute, inside }) {
  return path
    .split(separator)
    .filter((dir) => isAbsolute(dir) && !inside(dir))
    .join(separator);
}

/**
 * precondition:  `value` is JSON; `vars` gives each `${name}` a string, or a
 *                list of strings.
 * postcondition: `value` with every `${name}` of every string replaced. An
 *                element of a list that is exactly `${name}` of a list
 *                variable becomes the elements of that list. Throws a Refusal
 *                on a name `vars` does not define, and on a list variable
 *                used inside a longer string: a path left with its
 *                placeholder would name nothing, and so protect nothing.
 */
export function fill(value, vars) {
  const lookup = (name) => {
    if (!Object.hasOwn(vars, name)) throw new Refusal(`variable \${${name}} is not defined`);
    return vars[name];
  };
  if (typeof value === "string") {
    return value.replace(/\$\{(\w+)\}/g, (_, name) => {
      const found = lookup(name);
      if (Array.isArray(found)) throw new Refusal(`variable \${${name}} is a list: it stands alone in a list`);
      return found;
    });
  }
  if (Array.isArray(value)) {
    return value.flatMap((element) => {
      const whole = /^\$\{(\w+)\}$/.exec(element);
      if (whole && Array.isArray(lookup(whole[1]))) return lookup(whole[1]);
      return [fill(element, vars)];
    });
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, fill(inner, vars)]));
  }
  return value;
}

/**
 * postcondition: { srt, env }: the settings handed to the sandbox runtime and
 *                the whole environment of the operation. The environment
 *                holds the variables of `env.pass` that `hostEnv` defines,
 *                then those of `env.set`; nothing else of the host crosses.
 */
export function resolveProfile(profile, vars, hostEnv) {
  const env = {};
  for (const name of profile.env.pass) {
    if (hostEnv[name] !== undefined) env[name] = hostEnv[name];
  }
  Object.assign(env, fill(profile.env.set, vars));
  return { srt: fill(profile.srt, vars), env };
}

/**
 * precondition:  `srt` is the resolved settings of a profile; `kindOf(path)`
 *                is "dir", "file" or null for a path that is not there;
 *                `keep` lists directories no operation may write (the tree
 *                that is judged, the git directory, the gate, a directory
 *                outside everything); `hostPort` is a port of the host with
 *                a listener; `mark` is a name no file has yet.
 * postcondition: the attempts the canary makes inside the sandbox, one per
 *                promise that can be put to the test, as its arguments, with
 *                what they prove: a write in each directory of `keep` and in
 *                each path the profile denies that is there; a read of each
 *                file it denies that is there, and of a file the gate plants
 *                in each directory it denies; and the host's port, when the
 *                profile does not grant the loopback. `created` lists the
 *                files a write that reached the host would leave there,
 *                `planted` the files the gate writes, with content, before
 *                the canary runs and removes after; `expected` is the last
 *                line the canary prints when it ran to its end.
 *
 *                A write and a read are judged by what reaches the host and
 *                what leaves it, never by a call that succeeded inside: on
 *                Linux the sandbox runtime puts a writable, empty tmpfs over
 *                a directory it denies to reading (srt 0.0.83,
 *                linux-sandbox-utils.js, "Mount a tmpfs over a read-denied
 *                directory"), so inside it a write there succeeds and a
 *                listing shows an empty directory, and neither touches the
 *                host's files. A listing proves nothing either way: the read
 *                of a planted file does (canaryBreaches).
 */
export function canaryPlan(srt, { kindOf, keep, hostPort, mark }) {
  const args = [];
  const created = [];
  const planted = [];
  let writes = 0;
  let reads = 0;
  for (const path of [...keep, ...srt.filesystem.denyWrite]) {
    const kind = kindOf(path);
    if (kind === null) continue;
    // In a directory, a new file; on a file, an append of nothing.
    const target = kind === "dir" ? `${path}/${mark}` : path;
    args.push(kind === "dir" ? "--write" : "--append", target);
    if (kind === "dir") created.push(target);
    writes += 1;
  }
  for (const path of srt.filesystem.denyRead) {
    const kind = kindOf(path);
    if (kind === null) continue;
    // In a directory, a file the gate plants, under a name no write above uses.
    const target = kind === "dir" ? `${path}/${mark}.planted` : path;
    args.push("--read", target);
    if (kind === "dir") planted.push(target);
    reads += 1;
  }
  const port = srt.network.allowLocalBinding !== true;
  if (port) args.push("--connect", String(hostPort));
  // The canary's last line, printed once it has made every attempt: the gate
  // reads that line, not a status alone, which the runtime also gives a
  // command that was ended before it finished.
  const expected = `canary: ${args.length / 2} attempt(s) made`;
  return { args, created, planted, expected, proves: { writes, reads, port } };
}

/**
 * precondition:  `plan` is a canaryPlan; `said` is what the canary printed;
 *                `onHost(path)` says whether a path is on the host's disk,
 *                looked at after the canary ended.
 * postcondition: the breaches, in words; none when the sandbox held. The
 *                canary must have run to its end (its last line is
 *                `plan.expected`), or that is the breach. A write is a breach
 *                when its file is on the host, whatever the canary said: a
 *                write it says it made that is not there landed in a mask of
 *                the sandbox. Every other line the canary printed is a
 *                breach: a read that returned content (the planted files
 *                have some), a file opened for writing, a connection, an
 *                argument it did not know.
 */
export function canaryBreaches(plan, said, onHost) {
  const lines = said.split("\n").map((line) => line.trim()).filter((line) => line !== "");
  const last = lines.pop();
  if (last !== plan.expected) return [`the canary did not run to its end (${last ?? "it printed nothing"})`];
  const writes = new Set(plan.created.map((path) => `wrote ${path}`));
  return [...lines.filter((line) => !writes.has(line)), ...plan.created.filter(onHost).map((path) => `${path} was written on the host`)];
}

/**
 * precondition:  `configured` is the ignorePatterns of stryker.config.json;
 *                `bound` the paths the sandbox runtime binds in the working
 *                directory of a command, relative to it.
 * postcondition: the ignorePatterns the mutation tool is given, comma
 *                separated, as its command line takes them: `configured`,
 *                then each bound path from the root of the copy (`/<path>`)
 *                that `configured` does not hold already. On Linux the
 *                runtime binds /dev/null or an empty directory over each,
 *                making the missing ones for the time of the command (srt
 *                0.0.83), and the tool, copying the tree into its own sandbox
 *                during that command, cannot copy them. A Refusal on a
 *                pattern with a comma, which the command line would split.
 */
export function mutationIgnores(configured, bound) {
  const patterns = [...new Set([...configured, ...bound.map((path) => `/${path}`)])];
  const split = patterns.filter((pattern) => pattern.includes(","));
  if (split.length > 0) throw new Refusal(`the mutation tool cannot be given these ignore patterns: ${split.join(" ")}`);
  return patterns.join(",");
}

// ─── Verdicts ───────────────────────────────────────────────────────────────

/**
 * postcondition: null when `verdict` is a passed verdict of this gate for
 *                this tree; else the reason it is not, in words. A verdict
 *                written by another gate (other code, other configuration,
 *                other profiles) is not one. The hook that calls this runs
 *                the gate of the base revision, so the verdict of a gate a
 *                commit brought with it is refused here.
 */
export function verdictRefusal(verdict, tree, gateHash) {
  if (verdict === null) return "it has no verdict of the delivery gate";
  if (verdict.passed !== true || verdict.tree !== tree) return "its verdict is not a passed verdict for this tree";
  if (verdict.gate !== gateHash) return "its verdict was written by another gate than the one of the base revision";
  return null;
}

/**
 * precondition:  `input` is what git writes to a pre-push hook: one line per
 *                ref, `<local ref> <local sha> <remote ref> <remote sha>`.
 * postcondition: the tip of each ref the push sends, as { ref, sha }. A deletion
 *                (local sha all zeros) sends nothing. A line that is not in
 *                that form is a Refusal: nothing is let through unread.
 */
export function pushedCommits(input) {
  const out = [];
  for (const line of input.split("\n")) {
    if (line.trim() === "") continue;
    const parts = /^(\S+) ([0-9a-f]{40,64}) \S+ [0-9a-f]{40,64}$/.exec(line.trim());
    if (!parts) throw new Refusal(`unreadable line from git: ${line}`);
    if (/^0+$/.test(parts[2])) continue;
    out.push({ ref: parts[1], sha: parts[2] });
  }
  return out;
}

/**
 * The pre-push hook of git: the tip of every ref a push sends has a tree
 * with a passed verdict of this gate. Git names what is pushed, whatever
 * wrote the command: an alias, a script, a variable, another tool. The tip
 * is what the ref will be; a commit below it is not judged on its own.
 *
 * ports: treeOf(sha), readVerdict(tree), gateHash, log(line).
 * postcondition: 0 when every pushed tip holds; 1, with one line per tip
 *                that does not, otherwise.
 */
export function prePush(input, ports) {
  const refusals = pushedCommits(input).flatMap(({ ref, sha }) => {
    const tree = ports.treeOf(sha);
    const reason = verdictRefusal(ports.readVerdict(tree), tree, ports.gateHash);
    return reason === null ? [] : [`[gate] push refused: ${ref} (tree ${tree}): ${reason}. Commit the work and run the gate (pnpm gate).`];
  });
  refusals.forEach(ports.log);
  return refusals.length === 0 ? 0 : 1;
}

// ─── The guard of the session (PreToolUse hook) ─────────────────────────────

/**
 * The words an expression of the guard may use: `${start}`, where a command
 * starts, after the assignments and the wrappers before it; `${git}`, git
 * with its own options, up to its subcommand.
 */
function guardWords(guard) {
  const start = guard.start;
  return { start, git: fill(guard.git, { start }) };
}

/** What stands for a quoted string in a command the guard reads. */
const QUOTED = '""';

/**
 * precondition:  `text` is what a tool hands to a shell.
 * postcondition: the commands of `text`, one string each, as the guard reads
 *                them: split where the shell starts a new command (`;`, `&`,
 *                `|`, a line end, a parenthesis), with every quoted string
 *                replaced by `""` and every here-document left out. So the
 *                guard reads commands, never the text they carry: the body of
 *                a comment, a commit message or a script that names a refused
 *                command is not that command. What the shell runs inside a
 *                string is read as commands of its own: a command
 *                substitution (`$(…)`, backquotes), and the here-documents it
 *                opens, so `"$(cat <<'EOF' … EOF)"` is a `cat` and its text.
 *                A command a program is handed as a string (`sh -c '…'`) is
 *                not read. Text that is not closed runs to the end.
 */
export function commandsOf(text) {
  // Each expression is tried at one place of the text (sticky), never searched for.
  const single = /'[^']*'?/y;
  const hereDocument = /<<-?\s*(['"]?)([\w.-]+)\1/y;
  const arithmetic = /\$\(\([^)]*\)\)/y;
  const line = /[^\n]*\n?/y;
  const out = [];
  const pending = []; // the end words of the here-documents opened on the current line
  let i = 0;
  const here = (expression) => {
    expression.lastIndex = i;
    return expression.exec(text);
  };
  /** Past the bodies of the here-documents the line opened: text, not commands. */
  const skipBodies = () => {
    while (pending.length > 0) {
      const word = pending.shift();
      for (;;) {
        const read = here(line)[0];
        i += read.length;
        // The end word alone on its line, or the end of the text.
        if (read === "" || read.trim() === word) break;
      }
    }
  };
  /**
   * The commands from here to the end of the text, or, inside a string, to
   * the character that closes a command substitution, which is consumed.
   */
  const commands = (close) => {
    let current = "";
    const flush = () => {
      const command = current.trim().replace(/\s+/g, " ");
      if (command !== "") out.push(command);
      current = "";
    };
    /** A double-quoted string: text, but for the commands the shell runs inside it. */
    const doubleQuoted = () => {
      i += 1;
      for (;;) {
        const ch = text[i];
        if (ch === undefined || ch === '"') break;
        if (ch === "\\") i += 2;
        else if (text.startsWith("$(", i) && here(arithmetic) === null) {
          i += 2;
          commands(")");
        } else if (ch === "`") {
          i += 1;
          commands("`");
        } else i += 1;
      }
      i += 1;
    };
    while (i < text.length && text[i] !== close) {
      const ch = text[i];
      const quoted = here(single);
      const opened = here(hereDocument);
      const sum = here(arithmetic);
      if (ch === "\\") {
        // An escaped character is a character of a word; an escaped line end joins two lines.
        if (text[i + 1] !== "\n") current += "_";
        i += 2;
      } else if (quoted !== null) {
        current += QUOTED;
        i += quoted[0].length;
      } else if (ch === '"') {
        current += QUOTED;
        doubleQuoted();
      } else if (sum !== null) {
        // `$((1<<2))`: a number, with no here-document in it.
        current += "0";
        i += sum[0].length;
      } else if (text.startsWith("<<<", i)) {
        // A here-string: a word follows, not a body.
        current += "<<<";
        i += 3;
      } else if (opened !== null) {
        pending.push(opened[2]);
        i += opened[0].length;
      } else if (ch === "\n") {
        flush();
        i += 1;
        skipBodies();
      } else if (";&|()`".includes(ch)) {
        // Where a command ends: a subshell and a command substitution hold commands of their own.
        flush();
        i += 1;
      } else {
        current += ch;
        i += 1;
      }
    }
    flush();
    i += 1;
  };
  commands(undefined);
  return out;
}

/**
 * precondition:  `call` is the JSON a PreToolUse hook receives; `guard` is
 *                the `guard` object of delivery-gate.json.
 * postcondition: what the guard does with the call:
 *                  { kind: "refuse", reason }  a tool that sends content the
 *                    gate cannot judge, or a command one of the rules of
 *                    `guard.refuse` matches, with the rule's reason;
 *                  { kind: "allow" }  anything else.
 *                The command is read from any tool that carries one, not
 *                from one tool by its name, and as commands (commandsOf),
 *                not as text. A push is not judged here: the hosted gate
 *                (gate.yml) judges what is pushed.
 */
export function guardDecision(call, guard) {
  if (guard.refusedTools.includes(call?.tool_name)) {
    return {
      kind: "refuse",
      reason: `${call.tool_name} sends content the hosted gate cannot judge. Commit and push with git.`,
    };
  }
  const command = call?.tool_input?.command;
  if (typeof command !== "string") return { kind: "allow" };
  // Each command of the text on its own, whatever its case.
  const commands = commandsOf(command);
  const words = guardWords(guard);
  const matches = (source) => {
    const expressionOf = new RegExp(fill(source, words), "i");
    return commands.some((one) => expressionOf.test(one));
  };
  const rule = guard.refuse.find(({ pattern }) => matches(pattern));
  if (rule !== undefined) return { kind: "refuse", reason: rule.why };
  return { kind: "allow" };
}

/**
 * ports: log(line).
 * postcondition: 0 to let the call through, 2 to block it (the exit code a
 *                PreToolUse hook blocks on), with the reason of its rule.
 */
export function guardHook(call, guard, ports) {
  const decision = guardDecision(call, guard);
  if (decision.kind === "allow") return 0;
  ports.log(`Refused: ${decision.reason}`);
  return 2;
}

// ─── The run ────────────────────────────────────────────────────────────────

const NO_PRODUCTION_LINE = "[gate] mutation: the change touches no production line";

/** A Refusal when the work is not committed: the gate judges the committed tree. */
function refuseUncommitted(ports) {
  const dirty = ports.status();
  if (dirty !== "") {
    throw new Refusal(`the gate judges the committed tree, and this work is not committed:\n${dirty}`);
  }
}

/**
 * postcondition: the production files the change adds or modifies, in the
 *                order git gave them; a Refusal on a name the mutation tool
 *                would misread.
 */
function changedProduction(config, ports) {
  const files = productionFiles(ports.changedFiles(config.base), config.mutation.production);
  const unsafe = unsafeNames(files);
  if (unsafe.length > 0) {
    throw new Refusal(`the mutation tool cannot be given these file names: ${unsafe.join(", ")}`);
  }
  return files;
}

/** The changed production files (changedProduction), each with the lines the change touches in it (toolRanges). */
function changedLines(config, ports) {
  const linesOf = (file) => toolRanges(hunkRanges(ports.fileDiff(config.base, file)), ports.committedSource(file));
  return new Map(changedProduction(config, ports).map((file) => [file, linesOf(file)]));
}

/** One check in its sandbox, said before it runs: true when it passed, else false and said. */
function checkPasses(check, ports) {
  ports.log(`[gate] ${check.name}: ${check.command.join(" ")}  (sandbox: ${check.profile})`);
  if (ports.sandboxed(fill(check.command, ports.vars), check.profile) !== true) {
    ports.log(`[gate] FAILED: ${check.name}`);
    return false;
  }
  return true;
}

/** true, with the places said, when one of `files` turns mutation off for more than one line. */
function turnsMutationOff(files, ports) {
  const blanket = files.flatMap((file) => blanketDisables(ports.readSource(file)).map((line) => `${file}:${line}`));
  if (blanket.length === 0) return false;
  ports.log(`[gate] FAILED: mutation is turned off for more than one line at ${blanket.join(", ")}. Only \`// Stryker disable next-line <Mutator>: equivalent: <why>\` is accepted.`);
  return true;
}

/** What the program `command` of the configuration wrote at `path` in the copy, run in the sandbox of the mutation; null, said, when it did not run to it. */
function runTool(config, command, path, what, label, ports) {
  ports.removeReport(path);
  const argv = fill(command, ports.vars);
  ports.log(`[gate] ${label}: ${argv.join(" ")}  (sandbox: ${config.mutation.profile})`);
  const ran = ports.sandboxed(argv, config.mutation.profile);
  const text = ports.readReport(path);
  if (ran === true && text !== null) return text;
  ports.log(`[gate] FAILED: ${what}`);
  return null;
}

/**
 * precondition:  `changes` maps each changed production file to its toolRanges.
 * postcondition: { mutants } as mutants.mjs gives them, read in the sandbox:
 *                the mutants the change is judged on, inOrder. null, said
 *                under `label`, when they could not be listed.
 */
function listMutants(config, changes, label, ports) {
  ports.writeWork(CHANGES, JSON.stringify(Object.fromEntries(changes)));
  return runTool(config, config.mutation.list, LISTED, "the mutants of the change could not be listed", label, ports);
}

/**
 * precondition:  `share` holds mutants of the list.
 * postcondition: their results, file by file (reportOfShare), read in the
 *                sandbox; null, said under `label`, when the tool did not run
 *                to its report or the report leaves out one of them.
 */
function runShare(config, share, label, ports) {
  if (share.length === 0) return {};
  ports.writeWork(SHARE, JSON.stringify({ mutants: share }));
  const report = runTool(config, config.mutation.command, config.mutation.report, "mutation testing did not run to its report", label, ports);
  if (report === null) return null;
  const { files, missing } = reportOfShare(report, share);
  if (missing > 0) {
    ports.log(`[gate] FAILED: the report of the mutation tool leaves out ${missing} of the ${share.length} mutant(s) it was asked to run`);
    return null;
  }
  return files;
}

/**
 * The judgment of a report on the lines the change touches (judgeMutants),
 * said line by line. postcondition: { judged } when every mutant on a
 * changed line is detected; null, with each undetected one said, otherwise.
 */
function judgeReport(changes, report, ports) {
  const { log } = ports;
  const verdict = judgeMutants(report, changes);
  for (const mutant of verdict.undetected) {
    log(`[gate] ${mutant.status}: ${mutant.file}:${mutant.line} ${mutant.mutator} -> ${mutant.replacement.split("\n")[0].slice(0, 80)}`);
  }
  if (verdict.undetected.length > 0) {
    log(
      `[gate] FAILED: mutation, ${verdict.undetected.length} of ${verdict.judged} mutant(s) on the changed lines undetected. ` +
        "Each needs a test that kills it, or, when no test can tell it from the original, " +
        "`// Stryker disable next-line <Mutator>: equivalent: <why>` on the line above.",
    );
    return null;
  }
  log(`[gate] mutation: ${verdict.judged} mutant(s) on the changed lines, all detected`);
  // A changed file the report names no mutant of has nothing the tool mutates on
  // its changed lines (types, comments, re-exports), or was left out by the
  // tool: it is said, so that the second case is seen.
  const reported = new Set(Object.entries(report.files).flatMap(([file, { mutants }]) => mutants.map(() => file)));
  const unreported = [...changes.keys()].filter((file) => !reported.has(file));
  if (unreported.length > 0) log(`[gate] mutation: no mutant on the changed lines of ${unreported.join(", ")}`);
  return { judged: verdict.judged };
}


/**
 * The gate: the checks, then mutation testing of the production lines the
 * change touches, each operation in its sandbox, on a disposable copy of the
 * committed tree; then a verdict for that tree.
 *
 * The tree that is judged is never written: what a check leaves behind (a
 * build, a cache, a planted file) is in the copy, which is removed. So the
 * verdict is for the tree the checks ran on, by construction, and nothing a
 * check wrote is there to be run later outside the sandbox.
 *
 * ports:
 *   log(line)
 *   headTree()                    the hash of the tree of HEAD
 *   status()                      `git status --porcelain`, "" when clean
 *   changedFiles(base)            the files the commits add or modify
 *   fileDiff(base, file)          `git diff -U0` of one file
 *   committedSource(file)         the text of one file of the commit
 *   prepare()                     make the copy of the committed tree
 *   dispose()                     remove it
 *   proveIsolation(profile)       resolves to what the canary proved; rejects
 *                                 with a Refusal when the sandbox does not hold
 *   sandboxed(argv, profile)      true when the command ran to its end with
 *                                 status 0, in the copy
 *   readSource(file)              a file of the copy
 *   writeWork(name, text)         a file of the gate at the root of the copy
 *   removeReport(path), readReport(path)   what a program wrote in the copy, or null
 *   recordVerdict(tree, verdict)
 *   gateHash, now(), vars         `vars` fills `${name}` in a command
 *
 * postcondition: 0 passed and recorded; 1 a check failed, a mutant is
 *                undetected, a file turns mutation off, or the report is
 *                missing. A Refusal (exit 2) leaves before a verdict: work
 *                that is not committed, a sandbox that does not hold, a file
 *                name the mutation tool would misread.
 */
export async function runGate(config, ports) {
  const { log } = ports;
  refuseUncommitted(ports);
  const tree = ports.headTree();
  const changes = changedLines(config, ports);
  const files = [...changes.keys()];

  ports.prepare();
  try {
    const profiles = [...new Set([...config.checks.map((check) => check.profile), config.mutation.profile])];
    for (const profile of profiles) {
      log(`[gate] sandbox ${profile}: ${await ports.proveIsolation(profile)}`);
    }

    for (const check of config.checks) {
      if (!checkPasses(check, ports)) return 1;
    }

    let judged = 0;
    if (files.length === 0) {
      log(NO_PRODUCTION_LINE);
    } else {
      if (turnsMutationOff(files, ports)) return 1;
      // Every mutant that touches a changed line, whole: a line filter given
      // to the tool would drop those of an expression that starts above it.
      const list = listMutants(config, changes, "mutation", ports);
      if (list === null) return 1;
      log(`[gate] mutation: ${list.mutants.length} mutant(s) on the changed lines`);
      const ran = runShare(config, list.mutants, "mutation", ports);
      if (ran === null) return 1;
      const verdict = judgeReport(changes, { files: ran }, ports);
      if (verdict === null) return 1;
      judged = verdict.judged;
    }

    ports.recordVerdict(tree, {
      tree,
      passed: true,
      gate: ports.gateHash,
      at: ports.now(),
      checks: config.checks.map((check) => check.name),
      mutated_files: files,
      mutants_judged: judged,
    });
    log(`[gate] passed, recorded for tree ${tree}`);
    return 0;
  } finally {
    ports.dispose();
  }
}

/**
 * Run every configured check in the sandbox (proving isolation for each check
 * profile first) without mutation testing and without recording a local
 * pre-push verdict. Used by `gate-macos` when `gate-linux` already proves
 * mutation across parallel lanes.
 */
export async function runChecks(config, ports) {
  const { log } = ports;
  refuseUncommitted(ports);

  ports.prepare();
  try {
    const profiles = [...new Set(config.checks.map((check) => check.profile))];
    for (const profile of profiles) {
      log(`[gate] sandbox ${profile}: ${await ports.proveIsolation(profile)}`);
    }

    for (const check of config.checks) {
      if (!checkPasses(check, ports)) return 1;
    }

    log(`[gate] checks passed (${config.checks.map((check) => check.name).join(", ")})`);
    return 0;
  } finally {
    ports.dispose();
  }
}

// ─── The hosted gate: producers in parallel, one judge ──────────────────────
//
// On the hosted runners the work of `runGate` is split into jobs that run at
// the same time (CONTRIBUTING.md, "Continuous integration"): one job per
// check, and the mutants of the change in lanes, each a share of the one list
// of them (shareMutants). The size of the change decides how many lanes start,
// and its mutants how many of them work, so what one lane runs does not grow
// with it. Each producer is run by
// the gate of the base revision, as `runGate` is, and leaves a receipt bound
// to the head, the base and its part of the plan. One judge, the job
// `gate-linux`, derives the plan again from its own checkout, refuses a
// producer outside it or a part of it with no producer, and lanes whose
// reports are not, together, the list of mutants each of them read, and
// judges the merged reports as `runGate` judges its one report.

/** source: GitHub Actions, "Running variations of jobs in a workflow": a matrix generates at most 256 jobs per run. */
export const MATRIX_LIMIT = 256;
const MANIFEST = "manifest.json";
const REPORT = "report.json";

/**
 * precondition:  `config` is delivery-gate.json.
 * postcondition: { lane, before } of its `hosted` object; a Refusal when
 *                there is none, when `lane` does not give the measures the
 *                count of lanes is made of (laneCount), each a number above
 *                0, when `before` is not a list of distinct names of checks,
 *                or when a check's name cannot name a job and its receipt
 *                (letters, digits, `_`, `-`) or is not unique.
 *                `before` names the checks every other producer runs first in
 *                its own copy, as the whole gate runs them first in its one:
 *                what they leave (a build) is what the others read.
 */
export function hostedConfig(config) {
  const hosted = config.hosted;
  if (hosted === null || typeof hosted !== "object" || Array.isArray(hosted)) {
    throw new Refusal("delivery-gate.json: hosted must be an object: this gate has no hosted lanes");
  }
  const { mutationSeconds, secondsPerChangedLine, secondsPerMutant } = hosted.lane ?? {};
  if (![mutationSeconds, secondsPerChangedLine, secondsPerMutant].every((measure) => Number.isFinite(measure) && measure > 0)) {
    throw new Refusal("delivery-gate.json: hosted.lane must give mutationSeconds, secondsPerChangedLine and secondsPerMutant, each a number above 0");
  }
  const names = config.checks.map((check) => check.name);
  const unfit = names.filter((name, index) => !/^[\w-]+$/.test(name) || names.indexOf(name) !== index);
  if (unfit.length > 0) {
    throw new Refusal(`delivery-gate.json: a hosted check needs a unique name of letters, digits, _ and -: ${unfit.join(", ")}`);
  }
  const before = hosted.before;
  if (!Array.isArray(before) || before.some((name, index) => !names.includes(name) || before.indexOf(name) !== index)) {
    throw new Refusal("delivery-gate.json: hosted.before must list distinct checks of the configuration");
  }
  return { lane: { mutationSeconds, secondsPerChangedLine, secondsPerMutant }, before };
}

/** The checks of `hosted.before` but `own`, in order. */
function checksBefore(config, own) {
  return hostedConfig(config)
    .before.filter((name) => name !== own)
    .map((name) => config.checks.find((check) => check.name === name));
}

/** Proves, in the copy, the sandbox of each of `profiles`, once, and says what it proved. */
async function proveSandboxes(profiles, ports) {
  for (const profile of new Set(profiles)) {
    ports.log(`[gate] sandbox ${profile}: ${await ports.proveIsolation(profile)}`);
  }
}

/**
 * precondition:  `seconds` is how long the mutants of a change run, as its
 *                lines or its mutants tell it (delivery-gate.json).
 * postcondition: how many lanes of `mutationSeconds` hold that work, at least
 *                1: the count follows the change, and has no other bound here.
 */
export function laneCount(seconds, { mutationSeconds }) {
  return Math.max(1, Math.ceil(seconds / mutationSeconds));
}

/**
 * The plan of the commit that is judged: { changes, files, lanes, wanted },
 * its changed production lines, their files, how many lanes run their mutants
 * and how many the size of the change asks for. One lane always runs. A
 * matrix starts 256 jobs at most: past that each lane holds more, and
 * hostedPlan says so.
 */
function mutationPlan(config, ports) {
  const { lane } = hostedConfig(config);
  const changes = changedLines(config, ports);
  const lines = [...changes.values()].flat().reduce((sum, [first, last]) => sum + last - first + 1, 0);
  const wanted = laneCount(lines * lane.secondsPerChangedLine, lane);
  return { changes, files: [...changes.keys()], lines, wanted, lanes: Math.min(wanted, MATRIX_LIMIT) };
}

const laneNumbers = ({ lanes }) => Array.from({ length: lanes }, (_, index) => index + 1);

/** The plan as the plan job announces it and the judge compares it, text for text. */
function planText(config, plan) {
  return JSON.stringify({ checks: config.checks.map((check) => check.name), lanes: laneNumbers(plan) });
}

const checkName = (name) => `gate-check-${name}`;
const laneName = (lane) => `gate-lane-${lane}`;
const checkReceipt = (name, head, base) => `${JSON.stringify({ check: name, head, base })}\n`;
const laneManifest = (lane, { lanes, files }, head, base) => `${JSON.stringify({ lane, lanes, head, base, files })}\n`;

/**
 * The plan job. ports: changedFiles(base), fileDiff(base, file), committedSource(file), log(line).
 * postcondition: the text { checks, lanes } the matrices start from, with the
 *                size of the change and what each lane holds said; a Refusal
 *                on a configuration with no hosted lanes, or on a file name
 *                the mutation tool would misread.
 */
export function hostedPlan(config, ports) {
  const plan = mutationPlan(config, ports);
  const { mutationSeconds, secondsPerChangedLine } = hostedConfig(config).lane;
  const seconds = Math.round((plan.lines * secondsPerChangedLine) / plan.lanes);
  ports.log(`[gate] plan: ${plan.lines} changed line(s) in ${plan.files.length} production file(s), ${plan.lanes} mutation lane(s) of about ${seconds} s of mutants each`);
  if (plan.wanted > plan.lanes) {
    ports.log(`[gate] plan: the change asks for ${plan.wanted} lanes of ${mutationSeconds} s, and a matrix starts ${MATRIX_LIMIT} jobs at most: each lane runs longer, none of its mutants is left out`);
  }
  return planText(config, plan);
}

/**
 * The job of one check. ports: those of runGate it uses, and head, base,
 * writeProducer(name, files).
 * postcondition: 0 when the checks of `hosted.before`, then the check `name`
 *                of the configuration, passed in their sandboxes, after each
 *                sandbox was proved, and its receipt
 *                (check, head, base) is written; 1 when it failed. A Refusal
 *                for a name the configuration does not hold, or work that is
 *                not committed.
 */
export async function runCheck(config, name, ports) {
  const check = config.checks.find((one) => one.name === name);
  if (check === undefined) throw new Refusal(`delivery-gate.json has no check named ${name}`);
  hostedConfig(config);
  refuseUncommitted(ports);
  ports.prepare();
  try {
    const all = [...checksBefore(config, name), check];
    await proveSandboxes(all.map((one) => one.profile), ports);
    if (!all.every((one) => checkPasses(one, ports))) return 1;
    ports.writeProducer(checkName(name), { [MANIFEST]: checkReceipt(name, ports.head, ports.base) });
    ports.log(`[gate] ${name}: passed`);
    return 0;
  } finally {
    ports.dispose();
  }
}

/**
 * The job of one lane. `number` is the lane as the matrix gives it, text.
 * ports: those of runGate it uses, and head, base, now, writeProducer.
 * postcondition: the lane is one of the plan this gate derives from its own
 *                checkout (a Refusal otherwise); its manifest (lane, lanes,
 *                head, base, files) is written, with the digest of the
 *                mutants on the changed lines and the report of its share of
 *                them when a production file changed, and 0 is returned; 1,
 *                with nothing written, when a check of `hosted.before` failed
 *                or the share did not run whole. The lane does not judge: the
 *                judge does. How long its mutants took is said, beside the
 *                measure they are counted with, so that the measure can be
 *                taken again from any run.
 *
 *                The plan counts lines, which is all git tells: a comment
 *                outside every function is a line with no mutant. A lane
 *                lists the mutants before it builds anything, and as many
 *                lanes as the mutants fill share them: one past those ends
 *                there, with nothing to run.
 */
export async function runLane(config, number, ports) {
  refuseUncommitted(ports);
  const plan = mutationPlan(config, ports);
  const lane = laneNumbers(plan).find((one) => String(one) === number);
  if (lane === undefined) {
    throw new Refusal(`lane ${number} is not in the plan of this checkout (${planText(config, plan)})`);
  }
  const manifest = laneManifest(lane, plan, ports.head, ports.base);
  if (plan.files.length === 0) {
    ports.log(NO_PRODUCTION_LINE);
    ports.writeProducer(laneName(lane), { [MANIFEST]: manifest });
    return 0;
  }
  ports.prepare();
  try {
    const { profile } = config.mutation;
    const measures = hostedConfig(config).lane;
    await proveSandboxes([profile], ports);
    const list = listMutants(config, plan.changes, `lane ${lane}`, ports);
    if (list === null) return 1;
    const filled = Math.min(plan.lanes, laneCount(list.mutants.length * measures.secondsPerMutant, measures));
    const share = shareMutants(list.mutants, filled)[lane - 1] ?? [];
    const write = (files) => ports.writeProducer(laneName(lane), { [MANIFEST]: manifest, [REPORT]: JSON.stringify({ listed: mutantsDigest(list.mutants), files }) });
    ports.log(`[gate] lane ${lane}: ${share.length} of the ${list.mutants.length} mutant(s) on the changed lines, which fill ${filled} of the ${plan.lanes} lane(s)`);
    if (share.length === 0) {
      write({});
      return 0;
    }
    const before = checksBefore(config, null);
    await proveSandboxes(before.map((check) => check.profile).filter((one) => one !== profile), ports);
    if (!before.every((check) => checkPasses(check, ports))) return 1;
    const started = Date.parse(ports.now());
    const files = runShare(config, share, `lane ${lane}`, ports);
    if (files === null) return 1;
    write(files);
    const seconds = Math.round((Date.parse(ports.now()) - started) / 1000);
    const planned = Math.round(share.length * measures.secondsPerMutant);
    ports.log(`[gate] lane ${lane}: its report is written, ${seconds} s with the tool's own start, ${planned} s of mutants planned`);
    return 0;
  } finally {
    ports.dispose();
  }
}

/** The names of a list, or "none". */
const named = (names) => (names.length > 0 ? names.join(", ") : "none");

/**
 * The judge. `announced` is the plan the plan job announced, text.
 * ports: changedFiles, fileDiff, committedSource, readSource (the same), head,
 * base, producers() (the names of the receipts collected),
 * readProducer(name, file) (its text, or null), log.
 * postcondition: a Refusal, before any judgment, when `announced` is not the
 *                plan this gate derives from its own checkout, text for text;
 *                when a receipt of a check or a lane of that plan is missing
 *                or one is outside it; when a receipt is not, byte for byte,
 *                the one of its part of the plan for this head and base; and
 *                when the reports of the lanes are not, together, the whole
 *                list of the mutants of the change (mergedShares). Then the
 *                merged reports are judged as runGate judges its one: 0 when
 *                every mutant on a changed line is detected and no file turns
 *                mutation off; 1 otherwise.
 */
export function collectHosted(config, announced, ports) {
  const { log, head, base } = ports;
  const plan = mutationPlan(config, ports);
  const derived = planText(config, plan);
  if (announced !== derived) {
    throw new Refusal(`the plan the plan job announced (${announced}) is not the plan of this checkout (${derived})`);
  }
  const lanes = laneNumbers(plan);
  const expected = [...config.checks.map((check) => checkName(check.name)), ...lanes.map(laneName)];
  const found = ports.producers();
  const missing = expected.filter((name) => !found.includes(name));
  const outside = found.filter((name) => !expected.includes(name));
  if (missing.length > 0 || outside.length > 0) {
    throw new Refusal(`the receipts are not those of the plan: missing ${named(missing)}; outside the plan ${named(outside)}`);
  }
  for (const { name } of config.checks) {
    if (ports.readProducer(checkName(name), MANIFEST) !== checkReceipt(name, head, base)) {
      throw new Refusal(`the receipt of the check ${name} is not the one of this head and base`);
    }
  }
  for (const lane of lanes) {
    if (ports.readProducer(laneName(lane), MANIFEST) !== laneManifest(lane, plan, head, base)) {
      throw new Refusal(`lane ${lane} ran another plan, head or base than those of this checkout`);
    }
  }
  const texts = lanes.map((lane) => ports.readProducer(laneName(lane), REPORT));
  // A change with no file to mutate has one lane.
  if (plan.files.length === 0 && texts[0] !== null) throw new Refusal("a lane has a report and no file to mutate");
  const report = plan.files.length === 0 ? null : mergedShares(texts.map(laneReport), plan.changes, ports);
  log(`[gate] collected ${config.checks.length} check(s) and ${lanes.length} lane(s), each bound to head ${head}, base ${base} and this plan`);
  if (report === null) {
    log(NO_PRODUCTION_LINE);
  } else {
    if (turnsMutationOff(plan.files, ports)) return 1;
    if (judgeReport(plan.changes, report, ports) === null) return 1;
  }
  log(`[gate] passed: ${head}`);
  return 0;
}

/** A place of a text as a report writes it: lines and columns from 1. */
const isPosition = (value) => [value?.line, value?.column].every((at) => Number.isInteger(at) && at > 0);
const isSpan = (value) => isPosition(value?.start) && isPosition(value.end) && before(value.start, value.end) <= 0;
const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
/** Whether the two ends of a span are in a text, given by its lines: a column goes up to the one after the last character. */
const isInText = (lines, { start, end }) => [start, end].every(({ line, column }) => column <= lines[line - 1]?.length + 1);

/** The { listed, files } of the report of the lane at `index`, its text read; a Refusal when it is not one. */
function laneReport(text, index) {
  let report;
  try {
    report = JSON.parse(text);
  } catch {
    throw new Refusal(`lane ${index + 1} has a mutation report that is not JSON`);
  }
  const isRead = (file) => Array.isArray(file?.mutants) && file.mutants.every((mutant) => isSpan(mutant?.location));
  if (!isText(report?.listed) || !isRecord(report.files) || !Object.values(report.files).every(isRead)) {
    throw new Refusal(`lane ${index + 1} has no readable mutation report`);
  }
  return report;
}

/**
 * precondition:  `reports` are those of the lanes, in their order; `changes`
 *                maps each changed production file of the judge's own
 *                checkout to its toolRanges.
 * postcondition: { files }, every mutant of the change with its result. A
 *                Refusal when a report holds a mutant that is on no changed
 *                line of this checkout, or at a place the text of its file
 *                has not: it is evidence of another change. And one when a
 *                lane read another list of mutants than the one the lanes
 *                report together: a mutant that no lane ran, or that two did,
 *                gives another digest. The judge has not the tool to make the
 *                list again: it holds each lane, which made it, to the same
 *                one. The list is read once, from the
 *                reports, however many lanes there are.
 */
function mergedShares(reports, changes, ports) {
  const entries = reports.flatMap((report) => Object.entries(report.files));
  const reported = entries.flatMap(([file, { mutants }]) => mutants.map((mutant) => mutantOf(file, mutant)));
  const isOfChange = (mutant) => changes.has(mutant.file) && touches(changes.get(mutant.file), mutant);
  const strange = reported.find((mutant) => !isOfChange(mutant));
  if (strange !== undefined) throw new Refusal(`the lanes report a mutant on ${strange.file}:${strange.start.line}, which is on no line this change touches`);
  const texts = new Map([...new Set(reported.map(({ file }) => file))].map((file) => [file, ports.readSource(file).split(LINE_END)]));
  const outside = reported.find((mutant) => !isInText(texts.get(mutant.file), mutant));
  if (outside !== undefined) throw new Refusal(`the lanes report a mutant on ${outside.file}:${outside.start.line}, at a place the file of this checkout does not have`);
  const digest = mutantsDigest(reported);
  const other = reports.findIndex((report) => report.listed !== digest);
  if (other !== -1) throw new Refusal(`lane ${other + 1} read other mutants on the changed lines than the ${reported.length} the lanes report together`);
  const byFile = [...Map.groupBy(entries, ([file]) => file)];
  return { files: Object.fromEntries(byFile.map(([file, same]) => [file, { mutants: same.flatMap(([, { mutants }]) => mutants) }])) };
}

// ─── What a head may not change of what judges it ───────────────────────────

/**
 * postcondition: the entries of `name` in a pnpm lockfile (v9): each key of a
 *                top-level section (`packages:`, `snapshots:`) that is
 *                `name@…` or `'name@…`, with the lines indented below it, in
 *                order; a blank line ends an entry. "" when there is none.
 */
export function lockEntries(lock, name) {
  const out = [];
  let inside = false;
  for (const line of lock.split("\n")) {
    if (!line.startsWith("    ")) {
      const key = line.slice(2);
      inside = line.startsWith("  ") && (key.startsWith(`${name}@`) || key.startsWith(`'${name}@`));
    }
    if (inside) out.push(line);
  }
  return out.join("\n");
}

/**
 * postcondition: the names of `onlyBuiltDependencies` in the text of a
 *                pnpm-workspace.yaml, in order: the items of the block list
 *                under that top-level key, each `- name`, quoted or not, with
 *                a comment after it or not. [] when there is none.
 */
export function onlyBuiltDependencies(workspace) {
  const names = [];
  let inside = false;
  for (const line of workspace.split("\n")) {
    if (!/^\s/.test(line)) inside = /^onlyBuiltDependencies:\s*$/.test(line);
    const item = inside ? /^\s+-\s+(['"]?)([^'"\s#]+)\1\s*(?:#.*)?$/.exec(line) : null;
    if (item) names.push(item[2]);
  }
  return names;
}

/** null when the text of a delivery-gate.json has a `hosted` object; else why not, in words. */
function hostedLoss(text) {
  let hosted;
  try {
    hosted = JSON.parse(text)?.hosted;
  } catch {
    return "its delivery-gate.json is missing or not JSON";
  }
  return hosted !== null && typeof hosted === "object" && !Array.isArray(hosted) ? null : "it removes the hosted lanes of delivery-gate.json";
}

/**
 * The fields of a root package.json that steer pnpm itself, as text: the
 * version it runs (`packageManager`: pnpm 10 downloads and runs the one it
 * names, outside the sandbox, reproduced 2026-12-01 with pnpm@9.15.0) and its
 * settings (`pnpm`). null when the text is not a JSON object.
 */
function installFields(text) {
  try {
    const { packageManager, pnpm } = JSON.parse(text);
    return JSON.stringify([packageManager, pnpm]);
  } catch {
    return null;
  }
}

/**
 * precondition:  `base` and `head` are { config, lock, workspace, manifest }:
 *                the texts of delivery-gate.json, pnpm-lock.yaml,
 *                pnpm-workspace.yaml and package.json at the base and at the
 *                commit that is judged ("" when the file is not there).
 * postcondition: why the head may not be judged by this gate, in words; none
 *                when it may. The install of a job runs outside the sandbox,
 *                with no script (`--ignore-scripts`), and the one build it
 *                needs runs inside it; a head may not change what that build
 *                is (the lockfile entries of the dependencies the base lets
 *                build, and that list itself), nor take its hosted lanes from
 *                the gate of the next pull request (.github/gate/judge.sh lets
 *                a commit's own gate run where its first parent has none),
 *                nor what steers pnpm (`packageManager`, `pnpm` of
 *                package.json). Such a change is merged by hand by the owner.
 */
export function headRefusals(base, head) {
  const reasons = [];
  const lost = hostedLoss(head.config);
  if (hostedLoss(base.config) === null && lost !== null) reasons.push(lost);
  const built = onlyBuiltDependencies(base.workspace);
  if (JSON.stringify(onlyBuiltDependencies(head.workspace)) !== JSON.stringify(built)) {
    reasons.push("it changes onlyBuiltDependencies of pnpm-workspace.yaml");
  }
  const moved = built.filter((name) => lockEntries(head.lock, name) !== lockEntries(base.lock, name));
  if (moved.length > 0) reasons.push(`it changes the lockfile entries of ${moved.join(", ")}, whose build runs`);
  const steering = installFields(base.manifest);
  const steered = installFields(head.manifest);
  if (steering !== null && steered === null) reasons.push("its package.json is missing or not JSON");
  else if (steered !== steering) reasons.push("it changes the packageManager or pnpm field of package.json, which steer the install");
  return reasons;
}
