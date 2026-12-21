import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const CHECK = fileURLToPath(new URL("./check-doc-claims.mjs", import.meta.url));
const PASS = { success: true, numTotalTests: 17 };

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), "doc-claims-test-"));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  const files = {
    "README.md": "# No test count is claimed here\n",
    "package.json": '{"description":"17 tests."}\n',
    "manifest.json": '{"long_description":"17 tests."}\n',
    ".claude-plugin/marketplace.json": '{"plugins":[{"name":"ai-architect-mcp-spec","description":"17 tests."}]}\n',
    ".claude-plugin/plugin.json": '{"description":"17 tests."}\n',
    ".bestpractices.json": '{"test_justification":"17 tests","test_most_justification":"17 tests"}\n',
  };
  mkdirSync(join(cwd, ".claude-plugin"));
  for (const [file, value] of Object.entries(files)) writeFileSync(join(cwd, file), value);
  const report = join(cwd, "vitest report.json");
  writeFileSync(report, JSON.stringify(PASS));
  return {
    read: (file) => readFileSync(join(cwd, file), "utf8"),
    write: (file, value) => writeFileSync(join(cwd, file), value),
    writeReport: (value) => writeFileSync(report, value),
    run: (...args) => {
      const result = spawnSync(process.execPath, [CHECK, "--report", report, ...args], {
        cwd,
        encoding: "utf8",
      });
      assert.ifError(result.error);
      return result;
    },
  };
}

test("all published copies agree with the reported total", (t) => {
  const f = fixture(t);
  const result = f.run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /every quoted test count is 17/);
});

test("one stale published copy fails and only --fix rewrites it", (t) => {
  const f = fixture(t);
  const file = ".claude-plugin/plugin.json";
  const corrected = f.read(file);
  const stale = corrected.replace("17 tests", "16 tests");
  f.write(file, stale);

  const result = f.run();
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /\.claude-plugin\/plugin\.json: claims 16, suite has 17/);
  assert.equal(f.read(file), stale);

  assert.equal(f.run("--fix").status, 0);
  assert.equal(f.read(file), corrected);
  assert.equal(f.run().status, 0);
});

test("a removed OpenSSF count is not mistaken for agreement", (t) => {
  const f = fixture(t);
  const file = ".bestpractices.json";
  const missing = f.read(file).replace("17 tests", "our test suite");
  f.write(file, missing);
  const result = f.run("--fix");
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /\.bestpractices\.json: test_justification: expected a test count claim/);
  assert.equal(f.read(file), missing);
});

test("a repeated OpenSSF count cannot stand in for the other field", (t) => {
  const f = fixture(t);
  const file = ".bestpractices.json";
  const original = JSON.parse(f.read(file));
  const manifest = "manifest.json";
  const stale = f.read(manifest).replace("17 tests", "16 tests");
  f.write(manifest, stale);

  for (const [missing, repeated] of [
    ["test_justification", "test_most_justification"],
    ["test_most_justification", "test_justification"],
  ]) {
    const claims = { ...original, [missing]: "our test suite", [repeated]: "17 tests, all 17 tests" };
    const before = JSON.stringify(claims);
    f.write(file, before);

    const result = f.run("--fix");
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, new RegExp(`${missing}: expected a test count claim`));
    assert.equal(f.read(file), before);
    assert.equal(f.read(manifest), stale);
  }
});

test("a missing distribution count is diagnosed before --fix writes any file", (t) => {
  const f = fixture(t);
  const file = ".claude-plugin/marketplace.json";
  const missing = f.read(file).replace("17 tests.", "The test suite.");
  const manifest = "manifest.json";
  const stale = f.read(manifest).replace("17 tests", "16 tests");
  f.write(file, missing);
  f.write(manifest, stale);

  const result = f.run("--fix");
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /\.claude-plugin\/marketplace\.json: description: expected a test count claim/);
  assert.equal(f.read(file), missing);
  assert.equal(f.read(manifest), stale);
});

test("an OpenSSF count compares the decoded JSON wording", (t) => {
  const f = fixture(t);
  const file = ".bestpractices.json";
  const original = JSON.parse(f.read(file));
  for (const field of ["test_justification", "test_most_justification"]) {
    const render = (count) => JSON.stringify({ ...original, [field]: `${count} tests` })
      .replace(`"${field}":"${count} tests"`, `"${field}":"${count}\\u0020tests"`);
    f.write(file, render(17));
    assert.equal(f.run().status, 0);

    const stale = render(16);
    f.write(file, stale);
    const result = f.run();
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, new RegExp(`${field}: claims 16, suite has 17`));
    assert.equal(f.read(file), stale);

    const manifest = "manifest.json";
    const goodManifest = f.read(manifest);
    const staleManifest = goodManifest.replace("17 tests", "16 tests");
    f.write(manifest, staleManifest);
    const refused = f.run("--fix");
    assert.equal(refused.status, 1, refused.stderr);
    assert.match(refused.stderr, /requires a manual edit/);
    assert.equal(f.read(file), stale);
    assert.equal(f.read(manifest), staleManifest);
    f.write(manifest, goodManifest);
  }
});

test("--fix still updates a plain OpenSSF count without reformatting", (t) => {
  const f = fixture(t);
  const file = ".bestpractices.json";
  const expected = f.read(file);
  f.write(file, expected.replace("17 tests", "16 tests"));
  assert.equal(f.run("--fix").status, 0);
  assert.equal(f.read(file), expected);
});

test("failed, empty, missing-count and malformed reports cannot rewrite claims", (t) => {
  const f = fixture(t);
  const untouched = f.read("package.json");
  for (const report of [
    JSON.stringify({ success: false, numTotalTests: 18 }),
    JSON.stringify({ success: true, numTotalTests: 0 }),
    JSON.stringify({ success: true }),
    "{",
  ]) {
    f.writeReport(report);
    const result = f.run("--fix");
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /Cannot check documented test count:/);
    assert.equal(f.read("package.json"), untouched);
  }
});

test("other JSON fields cannot stand in for the published description", (t) => {
  const f = fixture(t);
  for (const [file, field] of [
    ["package.json", "description"],
    ["manifest.json", "long_description"],
    [".claude-plugin/plugin.json", "description"],
  ]) {
    const original = f.read(file);
    const stale = `{"${field}":"16\\u0020tests","notes":"17 tests"}`;
    f.write(file, stale);
    const result = f.run();
    assert.equal(result.status, 1, result.stderr);
    assert.ok(result.stderr.includes(`${file}: ${field}: claims 16, suite has 17`));
    assert.equal(f.run("--fix").status, 1);
    assert.equal(f.read(file), stale);
    f.write(file, original);
  }
});

test("only the Spec marketplace entry owns the claim, and --fix preserves unrelated values", (t) => {
  const f = fixture(t);
  const file = ".claude-plugin/marketplace.json";
  const spec = { name: "ai-architect-mcp-spec", description: "17 tests" };
  const other = { name: "other", description: "17 tests" };
  for (const plugins of [[other], [spec, spec], [other, { ...spec, description: "suite" }]]) {
    f.write(file, JSON.stringify({ plugins }));
    const result = f.run();
    assert.equal(result.status, 1);
    assert.match(result.stderr, /description: expected a test count claim/);
  }
  const original = JSON.stringify({ plugins: [spec, { ...other, description: "16 tests" }] });
  f.write(file, original);
  const result = f.run("--fix");
  assert.equal(result.status, 1);
  assert.match(result.stderr, /requires a manual edit/);
  assert.equal(f.read(file), original);
});
