import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const json = (path) => JSON.parse(readFileSync(join(ROOT, path), "utf8"));
const text = (path) => readFileSync(join(ROOT, path), "utf8");

const EXPECTED_ARGS = ["--profile", "verifier"];
const SKILLS = ["audit-prd", "validate-spec"];

const assertOptionalReleasedChecksum = (checksum) => {
  if (checksum === undefined) return;
  assert.match(checksum, /^[a-f0-9]{64}$/);
  assert.notEqual(checksum, "0".repeat(64));
};

test("Codex and Gemini launch the same verifier profile", () => {
  const pkg = json("package.json");
  const codex = json(".codex-plugin/plugin.json");
  const gemini = json("gemini-extension.json");
  const marketplace = json(".agents/plugins/marketplace.json");
  const codexServer = codex.mcpServers["prd-spec-verifier"];
  const geminiServer = gemini.mcpServers["prd-spec-verifier"];
  const marketplaceEntry = marketplace.plugins.find(
    (entry) => entry.name === "ai-architect-mcp-spec",
  );

  assert.equal(codex.version, pkg.version);
  assert.equal(gemini.version, pkg.version);
  assert.equal(codex.skills, "./skills/");
  assert.equal(codex.name, "ai-architect-mcp-spec");
  assert.equal(gemini.name, "ai-architect-mcp-spec");
  assert.equal(marketplace.name, "ai-architect-mcp-spec-marketplace");
  assert.deepEqual(marketplaceEntry.source, { source: "local", path: "./" });
  assert.equal(codexServer.command, "node");
  assert.equal(geminiServer.command, "node");
  assert.deepEqual(codexServer.args.slice(-2), EXPECTED_ARGS);
  assert.deepEqual(geminiServer.args.slice(-2), EXPECTED_ARGS);
  // Measured with the installed Codex CLI 0.146.0: `codex mcp list` reports
  // this plugin's cwd as the absolute immutable cache root ending in
  // `ai-architect-mcp-spec/0.7.0/.`, with these unchanged relative args.
  // Upstream implements that observation in normalize_plugin_mcp_server_value
  // by replacing a relative cwd with root.join(cwd):
  // https://github.com/openai/codex/blob/1bbfb5cfada8e56280adcd397b23d0c301423894/codex-rs/codex-mcp/src/plugin_config.rs#L283-L290
  assert.equal(codexServer.cwd, ".");
  assert.equal(codexServer.args[0], "mcp-server/index.js");
  assert.equal(geminiServer.args[0], "${extensionPath}/mcp-server/index.js");
});

test("portable skill manifests contain only supported frontmatter", () => {
  for (const name of SKILLS) {
    const skill = text(`skills/${name}/SKILL.md`);
    const match = /^---\n([\s\S]*?)\n---\n/.exec(skill);
    assert.ok(match, `${name}: missing YAML frontmatter`);
    const keys = match[1]
      .split("\n")
      .filter((line) => /^[a-z]/.test(line))
      .map((line) => line.slice(0, line.indexOf(":")))
      .sort();
    assert.deepEqual(keys, ["description", "name"], `${name}: unsupported frontmatter`);
    assert.match(skill, /does not (establish|prove)/i);
  }
});

test("Claude remains on its existing full-profile launch path", () => {
  const pkg = json("package.json");
  const claude = json(".mcp.json");
  const claudePlugin = json(".claude-plugin/plugin.json");
  const manifest = json("manifest.json");
  const server = claude.mcpServers["prd-gen"];
  const launcher = text("bin/ensure-deps.mjs");
  assert.equal(claudePlugin.name, "ai-architect-mcp-spec");
  assert.equal(claudePlugin.version, pkg.version);
  assert.equal(manifest.name, "ai-architect-mcp-spec");
  assert.equal(manifest.version, pkg.version);
  assert.equal(server.args.includes("--profile"), false);
  assert.match(server.args[0], /\$\{CLAUDE_PLUGIN_ROOT\}/);
  // The launcher forwards its extra arguments and names no profile itself
  // (its doc comment cites `--profile verifier` as what a host may pass).
  assert.match(launcher, /serverArgv: \[argv\[0\], entry, \.\.\.argv\.slice\(3\)\]/);
  assert.doesNotMatch(launcher.replace(/\/\*[\s\S]*?\*\//g, ""), /PROFILE|--profile|omit=optional/);
});

test("canonical distribution identity is shared by every host plugin", () => {
  const pkg = json("package.json");
  const server = json("server.json");
  const fullSkill = text("packages/skill/SKILL.md");
  const fullSkillPackage = json("packages/skill/package.json");
  assert.equal(server.name, "io.github.cdeust/ai-architect-mcp-spec");
  assert.equal(server.version, pkg.version);
  assert.equal(server.packages[0].version, pkg.version);
  assert.match(server.packages[0].identifier, /\/ai-architect-mcp-spec\.mcpb$/);
  assertOptionalReleasedChecksum(server.packages[0].fileSha256);
  assert.match(
    fullSkill,
    new RegExp(`^---\\nname: ai-architect-mcp-spec\\nversion: ${pkg.version.replaceAll(".", "\\.")}\\n`),
  );
  assert.doesNotMatch(fullSkill, /name: prd-spec-generator/);
  assert.equal(fullSkillPackage.name, "@ai-architect-mcp-spec/skill");
  for (const path of [
    ".codex-plugin/plugin.json",
    ".agents/plugins/marketplace.json",
    ".claude-plugin/plugin.json",
    ".claude-plugin/marketplace.json",
    "manifest.json",
    "gemini-extension.json",
  ]) {
    assert.doesNotMatch(text(path), /prd-spec-generator/);
  }
});

test("portable identity accepts pre-release and real post-release checksums", () => {
  assert.doesNotThrow(() => assertOptionalReleasedChecksum(undefined));
  assert.doesNotThrow(() => assertOptionalReleasedChecksum("a".repeat(64)));
  assert.throws(() => assertOptionalReleasedChecksum("0".repeat(64)));
});

// Issue #126: manifest.json declared win32 while no document said what CI
// proves per platform. The table of docs/install.md is now the claim; this test
// ties it to both pipeline workflows so it cannot drift from the evidence.
const RUNNER_FOR_PLATFORM = {
  linux: "ubuntu-latest",
  darwin: "macos-latest",
  win32: "windows-latest",
};
const RUNNER_FOR_LABEL = {
  Linux: "ubuntu-latest",
  macOS: "macos-latest",
  Windows: "windows-latest",
};
// The pull-request pipeline and the merge-commit pipeline run the same tests.
const PIPELINES = [".github/workflows/pipeline.yml", ".github/workflows/pipeline-post-merge.yml"];
const TEST_JOBS = ["unit", "regression", "e2e", "environment", "install"];

// Since Cortex ADR-1133 the pull-request pipeline takes the `os` matrix of
// `environment` and `install` from its `contract` job, which selects from the
// one `RUNNERS = [...]` list of the selector embedded in the workflow.
const SELECTED_MATRIX = "os: ${{ fromJSON(needs.contract.outputs.platforms) }}";

/** The systems the `contract` job of a workflow selects from, sorted. */
const selectableRunners = (workflow) => {
  const lists = [...workflow.matchAll(/\n\s+RUNNERS = \[([^\]]+)\]\n/g)];
  assert.equal(lists.length, 1, "the workflow does not hold exactly one RUNNERS list");
  return lists[0][1].split(",").map((os) => os.trim().replace(/"/g, "")).sort();
};

/** The `os` matrix, or the `runs-on` value, of one job of a workflow, sorted. */
const jobRunners = (workflow, job) => {
  const start = workflow.indexOf(`\n  ${job}:\n`);
  assert.notEqual(start, -1, `job ${job} missing from the workflow`);
  const next = workflow.slice(start + 1).search(/\n  [a-z0-9_-]+:\n/);
  const body = next === -1 ? workflow.slice(start) : workflow.slice(start, start + 1 + next);
  if (body.includes(SELECTED_MATRIX)) return selectableRunners(workflow);
  const matrix = /\n\s+matrix:\n(?:\s+[a-z-]+: \S+\n)*\s+os: \[([^\]]+)\]/.exec(body);
  if (matrix) return matrix[1].split(",").map((os) => os.trim()).sort();
  const runsOn = /\n\s+runs-on: (\S+)/.exec(body);
  assert.ok(runsOn, `job ${job} has no runs-on`);
  return [runsOn[1]];
};

const INSTALL = "docs/install.md";
/** The section of docs/install.md on the supported platforms. */
const platformSection = () => {
  const section = /### Supported platforms\n([\s\S]*?)\n### /.exec(text(INSTALL));
  assert.ok(section, `${INSTALL}: missing the Supported platforms section`);
  return section[1];
};

/** Rows of its table: runner and the job names it lists (notes in parentheses dropped). */
const platformRows = (section) => {
  return [...section.matchAll(/^\| (\w+) \| `([^`]+)` \| (.+) \|$/gm)].map(
    ([, label, runner, jobs]) => {
      assert.equal(runner, RUNNER_FOR_LABEL[label], `${INSTALL} row ${label} names runner ${runner}`);
      const names = jobs.replace(/\s*\([^)]*\)/g, "").split(",").map((job) => job.trim());
      return { runner, jobs: names };
    },
  );
};

test("the supported-platforms table matches the CI matrix of both pipelines", () => {
  const rows = platformRows(platformSection());
  const claimedRunners = rows.map((row) => row.runner);
  for (const platform of json("manifest.json").compatibility.platforms) {
    const runner = RUNNER_FOR_PLATFORM[platform];
    assert.ok(runner, `manifest declares ${platform}, which has no known CI runner`);
    assert.ok(claimedRunners.includes(runner), `manifest declares ${platform}; ${INSTALL} has no ${runner} row`);
  }
  for (const path of PIPELINES) {
    const workflow = text(path);
    for (const job of TEST_JOBS) {
      const actual = jobRunners(workflow, job);
      const claimed = rows.filter((row) => row.jobs.includes(job)).map((row) => row.runner).sort();
      assert.deepEqual(claimed, actual, `${path}: ${INSTALL} runners for ${job}`);
    }
    for (const { jobs } of rows) {
      for (const job of jobs) assert.ok(TEST_JOBS.includes(job), `${INSTALL} lists unknown job ${job}`);
    }
  }
});

// The unit and e2e jobs run on Linux only (the workflow files are shared by
// every repository). docs/install.md says the same steps run on macOS and Windows
// inside the environment command: that sentence is true only while ci.json
// holds them, after the launch check and outside the Linux leg.
test("what the install page says of the environment command matches ci.json", () => {
  const environment = json("ci.json").environment;
  const section = platformSection();
  const claimed = [...section.matchAll(/`(pnpm [^`]+|scripts\/release\/smoke-mcpb\.sh)`/g)].map((m) => m[1]);
  assert.deepEqual(claimed, [
    "pnpm install --frozen-lockfile",
    "pnpm build",
    "pnpm test",
    "pnpm bundle",
    "scripts/release/smoke-mcpb.sh",
  ]);
  const offLinux = environment.split('[ "$CI_OS" = linux ] || {')[1];
  assert.ok(offLinux, "the environment command has no off-Linux part");
  let position = 0;
  for (const step of claimed) {
    const found = offLinux.indexOf(step, position);
    assert.notEqual(found, -1, `${INSTALL} names ${step}; the environment command does not run it in that order`);
    position = found + step.length;
  }
  assert.match(offLinux, /pnpm run test:portable && pnpm run test:portable:runtime/);
  assert.ok(environment.startsWith('node scripts/check-health-stdio.mjs "$PWD" && '));
  assert.match(section, /`node bin\/ensure-deps\.mjs`/);
  assert.equal(json(".mcp.json").mcpServers["prd-gen"].command, "node");
  for (const row of ["macOS", "Windows"]) {
    assert.match(section, new RegExp(`\\| ${row} \\|[^\\n]*environment \\(plugin launch[^)]*the test suite[^)]*\\.mcpb\` smoke\\), install \\|`));
  }
});

// Issue #124: the .mcpb lacks components by design, and the audit found that
// neither its description nor its health check said so. The smoke test holds
// the state of the built archive; this ties the two descriptions to the smoke
// test, so that a component added to or removed from its expected set must
// be named in what users read.
test("the .mcpb descriptions name every component its smoke test expects to be missing", () => {
  const smoke = text("scripts/release/smoke-mcpb.sh");
  const declared = /^EXPECTED_DEGRADED="\$\{EXPECTED_DEGRADED:-([^}]*)\}"$/m.exec(smoke);
  assert.ok(declared, "smoke-mcpb.sh declares no default EXPECTED_DEGRADED");
  const components = declared[1].split(" ").filter(Boolean);
  assert.deepEqual(components.sort(), ["evidenceDbHealthy", "skillAvailable"]);
  // The section of the page alone (review of #238): the word "degraded" is also
  // in the requirements, so the whole file could not fail the last assertion.
  const section = /### What the `\.mcpb` carries\n([\s\S]*?)\n#{2,4} /.exec(text(INSTALL));
  assert.ok(section, `${INSTALL}: missing the section on what the .mcpb carries`);
  for (const [name, description] of [
    ["manifest.json long_description", json("manifest.json").long_description],
    [`${INSTALL}, What the .mcpb carries`, section[1]],
  ]) {
    for (const component of components) {
      assert.ok(description.includes(component), `${name} does not name ${component}`);
    }
    assert.match(description, /degraded/, `${name} does not say the health status is degraded`);
  }
});

// The README shows one flawed specification and what the verifier says of it.
// Both are held here to the messages a reader replays (docs/install.md) and to
// the answer of the packaged server, so neither can be written by hand.
test("the example of the README is what the packaged verifier answers", () => {
  const readme = text("README.md");
  const [shown, said] = [...readme.matchAll(/\n```text\n([\s\S]*?)\n```\n/g)].map(([, block]) => block);
  const messages = text("docs/examples/password-reset.jsonl");
  const { params } = messages.trim().split("\n").map((line) => JSON.parse(line)).find(({ method }) => method === "tools/call");
  assert.equal(params.arguments.sections.map(({ content }) => content).join("\n"), shown);

  const answer = execFileSync(process.execPath, [join(ROOT, "mcp-server/index.js"), ...EXPECTED_ARGS], { input: messages, encoding: "utf8", stdio: "pipe" });
  const { result } = JSON.parse(answer.trim().split("\n").at(-1));
  const { violations } = JSON.parse(result.content[0].text);
  assert.equal(violations.map(({ message }) => message).join("\n"), said);

  assert.ok(text(INSTALL).includes(`\nnode ai-architect-mcp-spec/mcp-server/index.js --profile verifier < ai-architect-mcp-spec/docs/examples/password-reset.jsonl\n`));
});

const installBlock = /## Install\n[^]*?```bash\n([^]*?)\n```/.exec(text("README.md"))?.[1];

function checkRegistration(block, platform, spawn) {
  const clone = "git clone https://github.com/cdeust/ai-architect-mcp-spec.git";
  const add = 'claude mcp add --scope user spec-verifier -- node "$PWD/ai-architect-mcp-spec/mcp-server/index.js" --profile verifier';
  // Check the exact connector everywhere, before deciding whether to run the Bash witness.
  assert.equal(block, [clone + " && \\", "  " + add].join("\n"));
  // A native Windows installation need not have Bash. System32's bash.exe can start WSL.
  if (platform === "win32") return;

  const folder = "/parent with spaces";
  const script = [
    "PATH=",
    'PWD="$1"',
    'clone_status="$2"',
    'git() { printf "%s\\0" git "$@"; return "$clone_status"; }',
    'claude() { printf "%s\\0" claude "$@"; }',
    block,
  ].join("\n");
  for (const status of [1, 0]) {
    const run = spawn("bash", ["--noprofile", "--norc", "-c", script, "install", folder, String(status)], {
      encoding: "utf8", env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot },
    });
    if (run.error) throw run.error;
    const calls = clone.split(" ");
    if (status === 0) calls.push("claude", "mcp", "add", "--scope", "user", "spec-verifier", "--", "node",
      `${folder}/ai-architect-mcp-spec/mcp-server/index.js`, ...EXPECTED_ARGS);
    assert.deepEqual(run.stdout.split("\0"), [...calls, ""]);
    assert.equal(run.status, status, run.stderr);
  }
}

test("the README registers the verifier once and only after cloning succeeds", () => {
  checkRegistration(installBlock, process.platform, spawnSync);
});

test("Windows checks the literal install chain without starting Bash or WSL", () => {
  const noShell = () => { throw new Error("unexpected shell on Windows"); };
  checkRegistration(installBlock, "win32", noShell);
  const unguarded = installBlock.replace(" && \\", "");
  assert.throws(() => checkRegistration(unguarded, "win32", noShell), { code: "ERR_ASSERTION" });
});
