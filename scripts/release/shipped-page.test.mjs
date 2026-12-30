/** The .mcpb ships the README without docs/: no link of it, nor its picture, may lead nowhere there. */

import { expect, test, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { shippedPage } from "./shipped-page.mjs";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const { version } = JSON.parse(readFileSync(join(ROOT, "manifest.json"), "utf8"));
const AT_TAG = `https://github.com/cdeust/ai-architect-mcp-spec/(?:blob|raw)/v${version.replaceAll(".", "\\.")}/`;
const targetsOf = (page) => [...page.matchAll(/\]\(([^)\s]+)\)/g)].map(([, target]) => target);

/** The targets of a page staged in `folder` that lead nowhere: no file beside the page, or no file of the repository. */
function deadLinks(page, folder) {
  return targetsOf(page).filter((target) => {
    const [path] = target.split("#");
    if (path === "") return false;
    const [, held] = new RegExp(`^${AT_TAG}(.+)$`).exec(path) ?? [];
    if (held !== undefined) return !existsSync(join(ROOT, held));
    return !/^https:/.test(path) && !existsSync(join(folder, path));
  });
}

// Each process is bounded by this guard; a case has no clock of its own.
// source: a hang guard, not a cost, as in smoke-mcpb.test.mjs.
const PROCESS = { encoding: "utf8", timeout: 30_000 };
vi.setConfig({ testTimeout: 0 });

test("a relative link goes to the repository at the tag, a picture to its raw file, and the rest stays", () => {
  const page = [
    "[a](docs/a.md#part) [b](LICENSE)", '![In "words" (x)](docs/p.svg)', "[![badge](icon.png)](docs/b.md)",
    "[c](https://example.org/x) [d](#install) [e](mailto:a@b.c)",
  ].join("\n");
  const at = (kind) => `https://github.com/cdeust/ai-architect-mcp-spec/${kind}/v1.2.3`;
  expect(shippedPage(page, "1.2.3")).toBe([
    `[a](${at("blob")}/docs/a.md#part) [b](${at("blob")}/LICENSE)`, `![In "words" (x)](${at("raw")}/docs/p.svg)`,
    `[![badge](${at("raw")}/icon.png)](${at("blob")}/docs/b.md)`,
    "[c](https://example.org/x) [d](#install) [e](mailto:a@b.c)",
  ].join("\n"));
});

// The staging script is a shell script of the release job, on Linux.
test.skipIf(process.platform === "win32")("no link of a page in the staged bundle is dead, and the README keeps its words", () => {
  const scratch = mkdtempSync(join(tmpdir(), "spec-mcpb-pages-"));
  try {
    // npm is a stub: what it installs is not what this reads, and smoke-mcpb.sh starts the real tree.
    const [bin, stage] = [join(scratch, "bin"), join(scratch, "stage")];
    mkdirSync(bin);
    writeFileSync(join(bin, "npm"), "#!/bin/sh\nmkdir -p node_modules\n", { mode: 0o755 });
    const run = spawnSync("bash", ["scripts/release/stage-mcpb.sh", stage], {
      ...PROCESS, cwd: ROOT, env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}` },
    });
    expect(run.status, run.stderr).toBe(0);
    const pages = readdirSync(stage).filter((name) => name.endsWith(".md"));
    expect(pages.sort()).toEqual(["PRIVACY.md", "README.md"]);
    for (const name of pages) expect(deadLinks(readFileSync(join(stage, name), "utf8"), stage), name).toEqual([]);

    const [source, staged] = [ROOT, stage].map((folder) => readFileSync(join(folder, "README.md"), "utf8"));
    expect(staged).toContain(`](https://github.com/cdeust/ai-architect-mcp-spec/raw/v${version}/docs/diagrams/spec-hero.svg)`);
    const words = (page) => page.replace(/\]\([^)\s]+\)/g, "]");
    expect(words(staged)).toBe(words(source));
    // The page as it is written has links that would be dead there: the check sees them.
    expect(deadLinks(source, stage)).toContain("docs/diagrams/spec-hero.svg");
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
