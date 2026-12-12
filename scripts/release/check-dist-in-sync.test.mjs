// The check that keeps the committed dist and the shipped bundle equal to the
// build of the source. Each case is a repository where a "build" has just been
// run on top of a commit, which is the state CI sees after `pnpm build && pnpm bundle`.
import { afterEach, expect, test, vi } from "vitest";
import { chmodSync, copyFileSync, lstatSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Each case runs the script as a user does, in child processes (git, node, the build it is given); its own work is
// those children, and each one is bounded by CHILD_TIMEOUT_MS, so a child that hangs fails its case by name. The case
// itself has no wall-clock bound: Vitest's default of 5 s, which no configuration declared, timed the host rather
// than the case (two cases ran over it under a load average of 22 and took 0.3 s alone). The former source of this
// constant, "30 s test timeout (PR #407, vitest.shared.mts)", named a configuration that never existed here.
// source: a hang guard, not a cost: one child measured 0.1 to 0.5 s on an idle macOS host (2026-12-10).
const CHILD_TIMEOUT_MS = 25_000;
vi.setConfig({ testTimeout: 0 });

const SOURCE = fileURLToPath(new URL("../check-dist-in-sync.mjs", import.meta.url));
const temporary = [];
afterEach(() => {
  for (const path of temporary.splice(0)) rmSync(path, { recursive: true, force: true });
});

const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
const git = (cwd, ...args) => {
  const run = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd, env, encoding: "utf8", timeout: CHILD_TIMEOUT_MS });
  expect(run.status, run.stderr).toBe(0);
};
const write = (root, path, text) => {
  mkdirSync(join(root, path, ".."), { recursive: true });
  writeFileSync(join(root, path), text);
};

/** A repository whose commit holds a source, its dist and its bundle, all consistent. */
function committed() {
  const root = mkdtempSync(join(tmpdir(), "dist-in-sync-"));
  temporary.push(root);
  git(root, "init", "-q");
  write(root, "packages/app/src/a.ts", "export const a = 1;\n");
  write(root, "packages/app/dist/a.js", "export const a = 1;\n");
  write(root, "mcp-server/index.js", "var a = 1;\n");
  write(root, "mcp-server/package.json", '{"version":"1.0.0"}\n');
  mkdirSync(join(root, "scripts"));
  copyFileSync(SOURCE, join(root, "scripts/check-dist-in-sync.mjs")); // the script finds the repository from its own location
  git(root, "add", "-A");
  git(root, "commit", "-qm", "base");
  return root;
}

function check(root, { cwd = root, env: extra = {} } = {}) {
  const run = spawnSync(process.execPath, [join(root, "scripts/check-dist-in-sync.mjs")], { cwd, encoding: "utf8", timeout: CHILD_TIMEOUT_MS, env: { ...process.env, ...extra } });
  expect(run.error).toBeUndefined();
  silentPass(run);
  return run;
}

/** An exit 0 must come with the count of the generated files it compared, and the count must not be zero. */
function silentPass(run) {
  if (run.status === 0) expect(run.stdout, "exit 0 without a count of compared files").toMatch(/^Compared [1-9]\d* generated file/);
}

test("passes when the build reproduces the committed files", () => {
  const root = committed();
  write(root, "packages/app/dist/a.js", "export const a = 1;\n"); // the build rewrites the same bytes
  const run = check(root);
  expect(run.status, run.stderr).toBe(0);
  expect(run.stdout).toBe("Compared 3 generated file(s): the committed dist and bundle match the build of the source.\n");
});

test("fails when the source changed and the dist was not rebuilt before the commit", () => {
  const root = committed();
  write(root, "packages/app/src/a.ts", "export const a = 2;\n");
  git(root, "commit", "-qam", "change the source only");
  write(root, "packages/app/dist/a.js", "export const a = 2;\n"); // what the CI build now produces
  const run = check(root);
  expect(run.status).toBe(1);
  expect(run.stderr).toContain(" M packages/app/dist/a.js");
  expect(run.stderr).toContain("Run 'pnpm clean && pnpm build && pnpm bundle' and commit");
});

test("fails when only the shipped bundle is stale", () => {
  const root = committed();
  write(root, "mcp-server/index.js", "var a = 2;\n");
  const run = check(root);
  expect(run.status).toBe(1);
  expect(run.stderr).toContain(" M mcp-server/index.js");
  expect(run.stderr).not.toContain("packages/app/dist");
});

test("fails when the stamped version beside the bundle is stale", () => {
  const root = committed();
  write(root, "mcp-server/package.json", '{"version":"1.1.0"}\n'); // what `pnpm bundle` stamps from the root version
  const run = check(root);
  expect(run.status).toBe(1);
  expect(run.stderr).toContain(" M mcp-server/package.json");
});

test("fails when the build produces a file that was never committed", () => {
  const root = committed();
  write(root, "packages/app/dist/b.js", "export const b = 1;\n");
  const run = check(root);
  expect(run.status).toBe(1);
  expect(run.stderr).toContain("?? packages/app/dist/b.js");
});

test("ignores a change outside the generated files", () => {
  const root = committed();
  write(root, "packages/app/src/a.ts", "export const a = 3;\n");
  write(root, "README.md", "notes\n");
  expect(check(root).status).toBe(0);
});

// What a developer's own git configuration, or the directory they start from, must not change.

test("looks at the whole repository when started from a sub directory", () => {
  const root = committed();
  write(root, "mcp-server/index.js", "var a = 2;\n");
  const run = check(root, { cwd: join(root, "packages/app/src") });
  expect(run.status).toBe(1);
  expect(run.stderr).toContain(" M mcp-server/index.js");
});

test("sees a new generated file even when git is told to hide untracked files", () => {
  const root = committed();
  git(root, "config", "status.showUntrackedFiles", "no");
  const home = mkdtempSync(join(tmpdir(), "dist-in-sync-home-"));
  temporary.push(home);
  writeFileSync(join(home, "gitconfig"), "[status]\n\tshowUntrackedFiles = no\n");
  write(root, "packages/app/dist/b.js", "export const b = 1;\n");
  // the user's global configuration says the same; the script must use neither
  const run = check(root, { env: { GIT_CONFIG_GLOBAL: join(home, "gitconfig") } });
  expect(run.status).toBe(1);
  expect(run.stderr).toContain("?? packages/app/dist/b.js");
});

test("reports a path that git would quote", () => {
  const root = committed();
  write(root, "packages/app/dist/é à.js", "x\n");
  git(root, "config", "core.quotePath", "true");
  const run = check(root);
  expect(run.status).toBe(1);
  expect(run.stderr).toContain("?? packages/app/dist/é à.js");
});

test.skipIf(process.platform === "win32")("sees a mode change even when git is told to ignore modes", () => {
  const root = committed();
  git(root, "config", "core.fileMode", "false");
  chmodSync(join(root, "mcp-server/index.js"), 0o755);
  const run = check(root);
  expect(run.status).toBe(1);
  expect(run.stderr).toContain(" M mcp-server/index.js");
});

test("refuses a generated file that git has been told not to look at", () => {
  for (const flag of ["--assume-unchanged", "--skip-worktree"]) {
    const root = committed();
    git(root, "update-index", flag, "packages/app/dist/a.js");
    write(root, "packages/app/dist/a.js", "export const a = 9;\n");
    const run = check(root);
    expect(run.status, flag).toBe(1);
    expect(run.stderr, flag).toContain("hidden from git status");
    expect(run.stderr, flag).toContain("packages/app/dist/a.js");
  }
});

test("refuses a sparse checkout that leaves generated files out", () => {
  const root = committed();
  git(root, "sparse-checkout", "set", "--no-cone", "/scripts/", "/packages/app/src/");
  const run = check(root);
  expect(run.status).toBe(1);
  expect(run.stderr).toContain("hidden from git status");
});

test("fails when there is no generated file to compare", () => {
  const root = mkdtempSync(join(tmpdir(), "dist-in-sync-empty-"));
  temporary.push(root);
  git(root, "init", "-q");
  mkdirSync(join(root, "scripts"));
  copyFileSync(SOURCE, join(root, "scripts/check-dist-in-sync.mjs"));
  write(root, "README.md", "notes\n");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "base");
  const run = check(root);
  expect(run.status).toBe(1);
  expect(run.stderr).toContain("no generated file");
});

test("refuses to run in a directory that is not the root of its repository", () => {
  const outer = mkdtempSync(join(tmpdir(), "dist-in-sync-outer-"));
  temporary.push(outer);
  git(outer, "init", "-q");
  const inner = join(outer, "nested");
  mkdirSync(join(inner, "scripts"), { recursive: true });
  copyFileSync(SOURCE, join(inner, "scripts/check-dist-in-sync.mjs"));
  const run = check(inner);
  expect(run.status).toBe(1);
  expect(run.stderr).toContain("not the root of its git repository");
});

// The form for the delivery gate: a copy of the committed tree, no .git, and a build to run.

function copyOfCommit(files) {
  const root = mkdtempSync(join(tmpdir(), "dist-in-sync-copy-"));
  temporary.push(root);
  mkdirSync(join(root, "scripts"));
  copyFileSync(SOURCE, join(root, "scripts/check-dist-in-sync.mjs"));
  for (const [path, text] of Object.entries(files)) write(root, path, text);
  return root;
}

/** Runs the rebuild form with `build.cjs` (a script of the copy) as the build. */
function rebuild(root, buildSource) {
  write(root, "build.cjs", write_("packages/app/dist/a.js", COMMITTED["packages/app/dist/a.js"]) + write_("mcp-server/index.js", COMMITTED["mcp-server/index.js"]) + buildSource);
  const run = spawnSync(process.execPath, [join(root, "scripts/check-dist-in-sync.mjs"), "--rebuild", "--", process.execPath, "build.cjs"], { cwd: root, encoding: "utf8", timeout: CHILD_TIMEOUT_MS });
  expect(run.error).toBeUndefined();
  silentPass(run);
  return run;
}

const COMMITTED = { "packages/app/dist/a.js": "export const a = 1;\n", "mcp-server/index.js": "var a = 1;\n", "mcp-server/package.json": '{"version":"1.0.0"}\n' };
const write_ = (path, text) => `require("node:fs").mkdirSync(require("node:path").dirname(${JSON.stringify(path)}), { recursive: true }); require("node:fs").writeFileSync(${JSON.stringify(path)}, ${JSON.stringify(text)});\n`;

test("rebuild form: passes when the build reproduces every generated file, in a tree with no git", () => {
  const root = copyOfCommit(COMMITTED);
  const run = rebuild(root, write_("packages/app/dist/a.js", COMMITTED["packages/app/dist/a.js"]));
  expect(run.status, run.stderr).toBe(0);
});

test("rebuild form: fails with the file a build changed, added or deleted", () => {
  const root = copyOfCommit(COMMITTED);
  const run = rebuild(root, write_("packages/app/dist/a.js", "export const a = 2;\n") + write_("packages/app/dist/new.js", "x\n") + `require("node:fs").rmSync("mcp-server/index.js");\n`);
  expect(run.status).toBe(1);
  expect(run.stderr).toContain("M packages/app/dist/a.js");
  expect(run.stderr).toContain("A packages/app/dist/new.js");
  expect(run.stderr).toContain("D mcp-server/index.js");
});

test("rebuild form: fails with a name when the build itself fails", () => {
  const root = copyOfCommit(COMMITTED);
  const run = rebuild(root, "process.exit(3);\n");
  expect(run.status).toBe(1);
  expect(run.stderr).toContain("failed (status 3): the generated files cannot be compared");
});

test("rebuild form: fails when the tree has no generated file", () => {
  const root = copyOfCommit({ "README.md": "notes\n" });
  const run = rebuild(root, "\n");
  expect(run.status).toBe(1);
  expect(run.stderr).toContain("no generated file");
});

test("the delivery gate builds through this check, so a worker sees a stale dist before CI does", () => {
  const config = JSON.parse(readFileSync(fileURLToPath(new URL("../../delivery-gate.json", import.meta.url)), "utf8"));
  const build = config.checks.find(check => check.name === "build");
  expect(build.command).toEqual(["node", "scripts/check-dist-in-sync.mjs", "--rebuild"]);
  // Before the tests that run on what it built; only `native` (the build of better-sqlite3's binding, in the
  // sandbox, since the install runs no script) comes first.
  expect(config.checks.map(check => check.name).slice(0, 2)).toEqual(["native", "build"]);
});

test("rebuild form: honors the declared ignore rule for local distribution output", () => {
  const root = copyOfCommit({ ...COMMITTED, ".gitignore": "/packages/other/dist/\n" });
  const run = rebuild(root, write_("packages/app/dist/a.js", COMMITTED["packages/app/dist/a.js"]) + write_("packages/other/dist/x.js", "built, never committed\n"));
  expect(run.status, run.stderr).toBe(0);
});

test("rebuild form: ignores a file the build writes into a committed dist when .gitignore ignores it", () => {
  const root = copyOfCommit({ ...COMMITTED, ".gitignore": "packages/app/dist/__tests__/\n" });
  const run = rebuild(root, write_("packages/app/dist/a.js", COMMITTED["packages/app/dist/a.js"]) + write_("packages/app/dist/__tests__/t.js", "test output\n"));
  expect(run.status, run.stderr).toBe(0);
  const unlisted = rebuild(root, write_("packages/app/dist/b.js", "new module\n"));
  expect(unlisted.status).toBe(1);
  expect(unlisted.stderr).toContain("A packages/app/dist/b.js");
});

test.skipIf(process.platform === "win32")("checks the repository when started through a symbolic link to it", () => {
  // macOS reaches its temporary directory as /var/folders, a link to /private/var/folders. A script that
  // compared the two spellings of its own path took itself for an import and exited 0 without checking.
  const root = committed();
  write(root, "mcp-server/index.js", "var a = 2;\n");
  const holder = mkdtempSync(join(tmpdir(), "dist-in-sync-link-"));
  temporary.push(holder);
  const link = join(holder, "repo");
  symlinkSync(root, link);
  const run = spawnSync(process.execPath, [join(link, "scripts/check-dist-in-sync.mjs")], { cwd: link, encoding: "utf8", timeout: CHILD_TIMEOUT_MS });
  expect(run.status, run.stdout).toBe(1);
  expect(run.stderr).toContain(" M mcp-server/index.js");
});

test("a run that exits 0 always states how many files it compared, on every path it can be started by", () => {
  const root = committed();
  const holder = mkdtempSync(join(tmpdir(), "dist-in-sync-paths-"));
  temporary.push(holder);
  const link = join(holder, "repo");
  if (process.platform !== "win32") symlinkSync(root, link);
  const starts = [[root, join(root, "scripts/check-dist-in-sync.mjs")], [join(root, "packages"), join(root, "scripts/check-dist-in-sync.mjs")]];
  if (process.platform !== "win32") starts.push([link, join(link, "scripts/check-dist-in-sync.mjs")]);
  for (const [cwd, script] of starts) {
    const run = spawnSync(process.execPath, [script], { cwd, encoding: "utf8", timeout: CHILD_TIMEOUT_MS });
    expect(run.status, `${script} from ${cwd}: ${run.stderr}`).toBe(0);
    expect(run.stdout, `${script} from ${cwd}`).toMatch(/^Compared 3 generated file/);
  }
});

test.each([
  ["packages/new/dist/a.js", 1],
  ["packages/local-only/dist/a.js", 0],
])("Git and an archive agree on a new distribution %s", (path, expected) => {
  const ignore = "/packages/local-only/dist/\n";
  const gitTree = committed();
  write(gitTree, ".gitignore", ignore);
  git(gitTree, "add", ".gitignore");
  git(gitTree, "commit", "-qm", "Declare local-only output");
  write(gitTree, path, "export const a = 1;\n");
  const gitVerdict = check(gitTree);

  const archive = copyOfCommit({ ...COMMITTED, ".gitignore": ignore });
  const archiveVerdict = rebuild(archive, write_(path, "export const a = 1;\n"));

  expect(gitVerdict.status, gitVerdict.stderr).toBe(expected);
  expect(archiveVerdict.status, archiveVerdict.stderr).toBe(expected);
  if (expected) {
    expect(gitVerdict.stderr).toContain(path);
    expect(archiveVerdict.stderr).toContain(path);
  }
});

test.skipIf(process.platform === "win32")("rebuild form: reports an executable-bit change with identical bytes", () => {
  const gitTree = committed();
  chmodSync(join(gitTree, "packages/app/dist/a.js"), 0o755);
  expect(check(gitTree).status).toBe(1);

  const root = copyOfCommit(COMMITTED);
  const run = rebuild(root, 'require("node:fs").chmodSync("packages/app/dist/a.js", 0o755);');
  expect(run.status, run.stderr).toBe(1);
  expect(run.stderr).toContain("M packages/app/dist/a.js");
});

test.skipIf(process.platform === "win32")("rebuild form: distinguishes a regular artifact from a symbolic link", () => {
  const gitTree = committed();
  rmSync(join(gitTree, "packages/app/dist/a.js"));
  symlinkSync("../src/a.ts", join(gitTree, "packages/app/dist/a.js"));
  expect(check(gitTree).status).toBe(1);

  const root = copyOfCommit({ ...COMMITTED, "packages/app/src/a.ts": COMMITTED["packages/app/dist/a.js"] });
  const run = rebuild(root, 'const fs = require("node:fs"); fs.unlinkSync("packages/app/dist/a.js"); fs.symlinkSync("../src/a.ts", "packages/app/dist/a.js");');
  expect(run.status, run.stderr).toBe(1);
  expect(run.stderr).toContain("M packages/app/dist/a.js");
});

test.skipIf(process.platform === "win32")("rebuild form: compares a stable relative symbolic link as an artifact", () => {
  const root = copyOfCommit(COMMITTED);
  symlinkSync("a.js", join(root, "packages/app/dist/b.js"));
  expect(rebuild(root, 'require("node:fs").symlinkSync("a.js", "packages/app/dist/b.js");').status).toBe(0);
});

test.skipIf(process.platform === "win32")("rebuild form: accounts for a changed link target as a changed artifact", () => {
  const root = copyOfCommit({ ...COMMITTED, "packages/app/dist/b.js": COMMITTED["packages/app/dist/a.js"] });
  symlinkSync("a.js", join(root, "packages/app/dist/c.js"));
  const run = rebuild(root, write_("packages/app/dist/b.js", COMMITTED["packages/app/dist/a.js"]) + 'require("node:fs").symlinkSync("b.js", "packages/app/dist/c.js");');
  expect(run.status, run.stderr).toBe(1);
  expect(run.stderr).toContain("M packages/app/dist/c.js");
});

test("rebuild form: reports committed output that a clean build no longer emits", () => {
  const root = copyOfCommit({
    ...COMMITTED,
    "packages/app/dist/retired.js": "old module\n",
    "packages/retired/dist/index.js": "removed package\n",
  });
  write(root, "packages/app/tsconfig.tsbuildinfo", "previous compilation");
  const run = rebuild(root, 'if (require("node:fs").existsSync("packages/app/tsconfig.tsbuildinfo")) throw Error("Incremental state survived clean");');
  expect(run.status, run.stderr).toBe(1);
  expect(run.stderr).toContain("D packages/app/dist/retired.js");
  expect(run.stderr).toContain("D packages/retired/dist/index.js");
});

test.skipIf(process.platform === "win32")("rebuild form: names a non-regular artifact and stops before the build", () => {
  const root = copyOfCommit(COMMITTED);
  const path = "packages/app/dist/output.pipe";
  const pipe = spawnSync("mkfifo", [join(root, path)], { encoding: "utf8", timeout: CHILD_TIMEOUT_MS });
  expect(pipe.status, pipe.stderr).toBe(0);
  const run = rebuild(root, 'throw new Error("build unexpectedly ran");');
  expect(run.status, run.stderr).toBe(1);
  expect(run.stderr).toContain(`Generated artifact is not a regular file or link: ${path}`);
  expect(run.stderr).not.toContain("build unexpectedly ran");
});

test.skipIf(process.platform === "win32")("rebuild form: refuses a linked bundle directory before cleaning its files", () => {
  const bundle = copyOfCommit({ "mcp-server/index.js": "bundle contents" });
  const root = copyOfCommit({ "packages/app/dist/a.js": "package output" });
  symlinkSync(join(bundle, "mcp-server"), join(root, "mcp-server"), "dir");
  const run = rebuild(root, "");
  expect(run.status, run.stderr).toBe(1);
  expect(run.stderr).toContain("Cannot clean a linked bundle directory: mcp-server");
  expect(readFileSync(join(bundle, "mcp-server/index.js"), "utf8")).toBe("bundle contents");
});

test.each(["file", ...(process.platform === "win32" ? [] : ["link"])])("rebuild form: preserves a %s at the dist root before cleaning anything", kind => {
  const root = copyOfCommit(COMMITTED);
  const dist = "packages/retired/dist";
  if (kind === "file") write(root, dist, "old package entry");
  else {
    mkdirSync(join(root, "packages/retired"));
    symlinkSync("../app/dist", join(root, dist), "dir");
  }
  const run = rebuild(root, 'throw new Error("build unexpectedly ran");');
  expect(run.status, run.stderr).toBe(1);
  expect(run.stderr).toContain("Generated distribution root is not a directory: " + dist);
  expect(run.stderr).not.toContain("build unexpectedly ran");
  expect(lstatSync(join(root, dist)).isSymbolicLink()).toBe(kind === "link");
  if (kind === "file") expect(readFileSync(join(root, dist), "utf8")).toBe("old package entry");
  for (const [path, bytes] of Object.entries(COMMITTED)) expect(readFileSync(join(root, path), "utf8")).toBe(bytes);
});
