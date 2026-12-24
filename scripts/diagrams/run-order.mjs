/**
 * run-order.mjs — the order in which a run goes through its stages, read from
 * the code: the runner names the handler of each stage, and a handler names the
 * stage it hands the run to (`current_step: "…"`). A picture that tells a run
 * in order, or puts a capability in a stage, is held to it.
 */

import { codeOf } from "./code-line.mjs";

const SRC = "packages/orchestration/src";
export const RUNNER_PATH = `${SRC}/runner.ts`;
/** The stage at which a run is over; every stage can end one, so it says nothing of the order. */
const OVER = "complete";

/** The file of the handler of each stage, for the stages the runner gives one of its own. */
function handlerFiles(repo) {
  const runner = codeOf(RUNNER_PATH, repo.read(RUNNER_PATH) ?? "");
  const files = new Map([...runner.matchAll(/^import \{ (\w+) \} from "\.\/(handlers\/[\w-]+)\.js";/gm)].map(([, name, file]) => [name, `${SRC}/${file}`]));
  const table = /^const HANDLERS\b[^{]*\{\n([\s\S]*?)^\}/m.exec(runner)?.[1] ?? "";
  return new Map([...table.matchAll(/^ {2}(\w+): (\w+),/gm)].filter(([, , name]) => files.has(name)).map(([, stage, name]) => [stage, files.get(name)]));
}

/** The files of a handler: its own, and those of the folder of its name. */
export const handlerSources = (repo, file) => [`${file}.ts`, ...repo.list(file).filter((path) => path.endsWith(".ts"))];

/** The stages a handler hands a run to. */
function followers(repo, file) {
  const code = handlerSources(repo, file).map((path) => codeOf(path, repo.read(path) ?? "")).join("\n");
  return [...new Set([...code.matchAll(/\bcurrent_step: "(\w+)"/g)].map(([, stage]) => stage))].filter((stage) => stage !== OVER);
}

/** The stages from the one nothing leads to, each the only one the handler before it names; it stops where that cannot be said. */
export function stageOrder(repo) {
  const after = new Map([...handlerFiles(repo)].map(([stage, file]) => [stage, followers(repo, file)]));
  const reached = new Set([...after.values()].flat());
  const starts = [...after.keys()].filter((stage) => !reached.has(stage));
  const order = [];
  for (let next = starts; next.length === 1 && !order.includes(next[0]); next = after.get(next[0]) ?? []) order.push(next[0]);
  return order;
}

/** The stage whose handler a file belongs to, by its name (`self-check-replies.ts` is of `self-check.ts`); undefined for any other file. */
export function stageOfFile(repo, path) {
  return [...handlerFiles(repo)].find(([, file]) => [".", "-", "/"].some((next) => path.startsWith(file + next)))?.[0];
}

/** The stages a picture draws, in its order, are those of the run in the order of the code. */
export function checkOrder(drawn, repo, { code, where }, errors) {
  const order = stageOrder(repo);
  if (drawn.join() !== order.join()) errors.push({ code, where: `${where}: ${drawn.join(", ")} is not ${order.join(", ")}` });
}
