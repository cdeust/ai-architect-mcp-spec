/**
 * The ignorer of a lane (stryker.lane.mjs): leaves out every node that holds
 * no mutant of the share. The tool ignores a node with all that is nested in
 * it, so a node is left out only when nothing in it is asked: a mutant of the
 * share is never ignored, whatever this file is told.
 *
 * Declared as the tool's `declareValuePlugin` writes a plugin, without
 * importing it: this file lies beside the gate that judges, where the tool is
 * not installed. The share is read at the first question, in the process that
 * instruments; the test runners load this file too, from another directory.
 */
import { readFileSync } from "node:fs";
import { SHARE, laneIgnorer } from "./gate-lib.mjs";

let ignorer;
const shouldIgnore = (path) => (ignorer ??= laneIgnorer(JSON.parse(readFileSync(SHARE, "utf8"))))(path.node);

export const strykerPlugins = [{ kind: "Ignore", name: "lane", value: { shouldIgnore } }];
