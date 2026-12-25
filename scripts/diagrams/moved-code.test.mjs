/**
 * The code moves and a sentence of a picture is no longer true: the picture is
 * refused. One row per fact, with the change of one file that makes it false;
 * each of these copies once passed, when a line had only to stand somewhere.
 */

import { describe, expect, it } from "vitest";
import { validateChange } from "./change-model.mjs";
import { validateStructure } from "./structure-model.mjs";
import { CHANGE, REPO, STRUCTURE, overlay, replaced } from "./test-support.mjs";

const WORKFLOWS = ".github/workflows";
const RESOLVER = ".github/claude-review/resolver.py";
const POST_MERGE = `${WORKFLOWS}/pipeline-post-merge.yml`;
const HANDLERS = "packages/orchestration/src/handlers";
const SYSTEMS = "os: [ubuntu-latest, macos-latest, windows-latest]";
const TAG_NEEDS = "needs: [contract, proof-stands, unit, regression, e2e, environment, install]";

const refused = (repo) => [...validateChange(CHANGE, repo), ...validateStructure(STRUCTURE, repo)].map(({ code }) => code);
/** The post-merge workflow with the job `id` changed, and it alone. */
function jobChanged(id, from, to) {
  const text = REPO.read(POST_MERGE);
  const start = text.indexOf(`\n  ${id}:\n`);
  const place = text.indexOf(from, start);
  expect(start).toBeGreaterThan(0);
  expect(place).toBeGreaterThan(start);
  return overlay({ [POST_MERGE]: text.slice(0, place) + to + text.slice(place + from.length) });
}

describe("a change of the code that makes a sentence of the pictures false refuses them", () => {
  it("and the code as it is does not", () => {
    expect(refused(REPO)).toEqual([]);
  });

  it.each([
    ["the session that reads a change gets tools that write", `${WORKFLOWS}/claude-review.yml`, '--allowedTools "Read,Grep,Glob"', '--allowedTools "Read,Grep,Glob,Bash,Write"', ["STRUCTURE_SYMBOL_ABSENT"]],
    ["the Mac stops at the checks no more", `${WORKFLOWS}/gate.yml`, 'scripts/gate/gate.mjs" checks\n', 'scripts/gate/gate.mjs" all\n', ["STRUCTURE_SYMBOL_ABSENT"]],
    ["the older tests sum up in another job", `${WORKFLOWS}/pipeline.yml`, "\n  merge:\n", "\n  sum:\n", ["STRUCTURE_SYMBOL_ABSENT"]],
    ["the older tests sum up fewer jobs", `${WORKFLOWS}/pipeline.yml`, "needs: [contract, unit, regression, e2e, environment, install]", "needs: [contract, unit]", ["STRUCTURE_SYMBOL_ABSENT"]],
    ["the robot looks at a run that failed too", `${WORKFLOWS}/pipeline-after-merge.yml`, "      && github.event.workflow_run.conclusion == 'success'\n", "", ["STRUCTURE_SYMBOL_ABSENT"]],
    ["a larger update of a dependency needs no review", ".github/claude-review/low_risk.py", '"version-update:semver-patch"}', '"version-update:semver-patch", "version-update:semver-major"}', ["STRUCTURE_SYMBOL_ABSENT"]],
    ["the robot holds a merge for a reason more", RESOLVER, '    "hold_closed": ', '    "hold_weather": lambda it: "rain",\n    "hold_closed": ', ["CHANGE_HOLDS_DIFFER"]],
    ["a hold gets another name, the old one left in a comment", RESOLVER, '    "hold_draft": ', '    # "hold_draft": it waited\n    "hold_unready": ', ["CHANGE_HOLDS_DIFFER"]],
    ["the drafter of a Plan may be its reviewer", "packages/orchestration/src/types/plan-review.ts", "  drafter.model !== reviewer.model &&\n", "  // drafter.model !== reviewer.model &&\n", ["STRUCTURE_SYMBOL_ABSENT"]],
    ["the files are judged no more", `${HANDLERS}/file-export.ts`, 'current_step: "self_check"', 'current_step: "implementation_gate"', ["STRUCTURE_ORDER_DIFFERS"]],
    ["the runner calls a service", "packages/orchestration/src/runner.ts", "const HANDLERS", 'export const ask = () => fetch("https://example.org");\nconst HANDLERS', ["STRUCTURE_REACH_DIFFERS"]],
    ["the server starts a program", "packages/orchestration/src/runner.ts", 'import { withContentDigest } from', 'import { spawn } from "child_process";\nimport { withContentDigest } from', ["STRUCTURE_REACH_DIFFERS"]],
    ["the server takes the client of another", "packages/mcp-server/src/tools/submit-action-result.ts", "import type { McpServer, ", 'import "@prd-gen/ecosystem-adapters";\nimport type { McpServer, ', ["STRUCTURE_DRAFT_PASSES", "STRUCTURE_REACH_DIFFERS"]],
    ["the server offers a set of tools more", "packages/mcp-server/src/tool-profiles.ts", '"agent", "verifier"]', '"agent", "verifier", "reader"]', ["STRUCTURE_STARTS_DIFFER"]],
    ["a host asks for another set", "gemini-extension.json", '"verifier"', '"agent"', ["STRUCTURE_START_DIFFERS"]],
  ])("%s", (_what, path, from, to, codes) => {
    expect(refused(replaced(path, from, to))).toEqual(codes);
  });

  it.each([
    ["the server is started on Linux alone", "environment", SYSTEMS, "os: [ubuntu-latest]", ["STRUCTURE_SYMBOL_ABSENT"]],
    ["the plugin is installed on Linux and macOS alone", "install", SYSTEMS, "os: [ubuntu-latest, macos-latest]", ["STRUCTURE_SYMBOL_ABSENT"]],
    ["a version is tagged without the end of some tests", "tag", TAG_NEEDS, "needs: [contract, unit, regression, e2e]", ["CHANGE_LAST_DIFFERS"]],
    ["a version is tagged when a test failed", "tag", "\n      && needs.install.result == 'success'", "", ["CHANGE_LAST_DIFFERS"]],
    ["a version is tagged when nothing proved the decisions", "proof-stands", 'test "$PROOFS_RESULT" = success\n', "true\n", ["STRUCTURE_SYMBOL_ABSENT"]],
  ])("%s", (_what, job, from, to, codes) => {
    expect(refused(jobChanged(job, from, to))).toEqual(codes);
  });

  it.each([
    ["the script of the proofs", "scripts/ci-rattle.sh", 2], ["the script that takes the rules of main", ".github/gate/judge.sh", 2],
  ])("%s, emptied into a comment", (_what, path, held) => {
    const commented = `${REPO.read(path).replace(/^/gm, "# ")}\nexit 0\n`;
    expect(refused(overlay({ [path]: commented }))).toEqual(Array(held).fill("STRUCTURE_SYMBOL_ABSENT"));
  });
});
