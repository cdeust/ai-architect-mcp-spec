#!/usr/bin/env node
/**
 * Lists the mutants a change is judged on, in the copy of the judged tree and
 * in its sandbox: `node mutants.mjs`, started from the root of the copy.
 *
 * Reads CHANGES (gate-lib.mjs), the changed lines of each production file as
 * the gate read them from git, and writes LISTED: every mutant the mutation
 * tool makes of those files whose span overlaps a changed line, and the end
 * of each file. The mutants are those of the tool itself: its instrumenter,
 * the one installed in the copy, makes them of the whole file, as a run of
 * the tool on the whole file does. Nothing is run here.
 */
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { CHANGES, LISTED, inOrder, mutantKey, touches } from "./gate-lib.mjs";

// The tool's own packages, as the tool resolves them: the instrumenter is a dependency of its core, not of the repository.
const core = createRequire(realpathSync(resolve("node_modules/@stryker-mutator/core/package.json")));
const load = (name) => import(pathToFileURL(core.resolve(name)).href);
const { createInstrumenter } = await load("@stryker-mutator/instrumenter");
const { commonTokens } = await load("@stryker-mutator/api/plugin");
const { createInjector } = await load("typed-inject");

/** A logger that says nothing: every method of the tool's logger answers undefined, `is…Enabled` included. */
const silent = new Proxy({}, { get: () => () => undefined });
const instrumenter = createInjector().provideValue(commonTokens.logger, silent).injectFunction(createInstrumenter);

/** A position of the tool (both from 0) as its report writes it (both from 1). */
const reported = ({ line, column }) => ({ line: line + 1, column: column + 1 });

const changes = JSON.parse(readFileSync(CHANGES, "utf8"));
const listed = { mutants: [], ends: {} };
for (const [file, ranges] of Object.entries(changes)) {
  const content = readFileSync(join(process.cwd(), file), "utf8");
  let end;
  // Ignores nothing: it is asked first about the program, the one node whose end tells the file (lane-ignorer.mjs).
  const look = { shouldIgnore: (path) => void (end ??= path.node.loc.end) };
  const { mutants } = await instrumenter.instrument([{ name: file, mutate: true, content }], { excludedMutations: [], ignorers: [look], plugins: null });
  const seen = new Map();
  for (const { location, mutatorName, replacement } of mutants) {
    const mutant = { file, start: reported(location.start), end: reported(location.end), mutator: mutatorName, replacement };
    if (touches(ranges, mutant)) seen.set(mutantKey(mutant), mutant);
  }
  for (const mutant of seen.values()) listed.mutants.push(mutant);
  if (end !== undefined) listed.ends[file] = { line: end.line, column: end.column };
}
writeFileSync(LISTED, JSON.stringify({ mutants: inOrder(listed.mutants), ends: listed.ends }));
