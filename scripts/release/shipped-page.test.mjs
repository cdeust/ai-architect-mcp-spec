/** The .mcpb ships the README without docs/: no link of it, nor its picture, may lead nowhere there. */

import { expect, test, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { shippedPage } from "./shipped-page.mjs";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const REPOSITORY = "https://github.com/cdeust/ai-architect-mcp-spec";
const { version } = JSON.parse(readFileSync(join(ROOT, "manifest.json"), "utf8"));
const MarkdownIt = createRequire(join(ROOT, "packages/validation/package.json"))("markdown-it");
const htmlOf = (page) => new MarkdownIt({ html: true }).render(page);
/** Each address of the page a browser would show, whatever wrote it there: Markdown or an HTML tag. */
const addressesOf = (page) => [...htmlOf(page).matchAll(/<[^>]*?\s(?:href|src)="([^"]*)"/g)].map(([, address]) => address.replaceAll("&amp;", "&"));

/** The addresses of a page staged in `folder` that lead nowhere: no file beside the page, or no file of the repository. */
function deadAddresses(page, folder) {
  return addressesOf(page).filter((address) => {
    const [path] = address.split("#");
    if (path === "") return false;
    for (const kind of ["blob", "raw"]) {
      const tag = `${REPOSITORY}/${kind}/v${version}/`;
      if (path.startsWith(tag)) return !existsSync(join(ROOT, path.slice(tag.length)));
    }
    return !path.startsWith("https:") && !existsSync(join(folder, path));
  });
}

// A case has no clock of its own.
vi.setConfig({ testTimeout: 0 });

const [BLOB, RAW] = ["blob", "raw"].map((kind) => `${REPOSITORY}/${kind}/v1.2.3`);

test.each([
  ["a link", "[a](docs/a.md#part)", `[a](${BLOB}/docs/a.md#part)`],
  ["a picture", '![In "words" (x)](docs/p.svg)', `![In "words" (x)](${RAW}/docs/p.svg)`],
  ["a picture whose text holds a bracket", "![a \\] b](docs/p.svg)", `![a \\] b](${RAW}/docs/p.svg)`],
  ["a picture in a link", "[![badge](icon.png)](docs/b.md)", `[![badge](${RAW}/icon.png)](${BLOB}/docs/b.md)`],
  ["a link with a title", '[a](docs/a.md "docs/a.md")', `[a](${BLOB}/docs/a.md "docs/a.md")`],
  ["a link by reference", "[a][r]\n\n[r]: docs/a.md", `[a][r]\n\n[r]: ${BLOB}/docs/a.md`],
  ["a target in angle brackets", "[a](<docs/a.md>)", `[a](<${BLOB}/docs/a.md>)`],
  ["a link whose words are its target", "docs/a.md: [docs/a.md](docs/a.md)", `docs/a.md: [docs/a.md](${BLOB}/docs/a.md)`],
  ["a target that starts another", "[a](docs/a.md) [b](docs/a.md.txt)", `[a](${BLOB}/docs/a.md) [b](${BLOB}/docs/a.md.txt)`],
  ["the same target twice", "[a](LICENSE) [b](LICENSE)", `[a](${BLOB}/LICENSE) [b](${BLOB}/LICENSE)`],
  ["a link in a table", "| a |\n| --- |\n| [b](LICENSE) |", `| a |\n| --- |\n| [b](${BLOB}/LICENSE) |`],
])("%s is led to the repository at the tag", (_form, page, shipped) => {
  expect(shippedPage(page, "1.2.3")).toEqual({ page: shipped, errors: [] });
});

test.each([
  ["an address, a heading, a mail", "[c](https://example.org/x) [d](#install) [e](mailto:a@b.c)"],
  ["a link in a block of code", "```md\n[a](docs/a.md)\n```\n\n    [a](docs/a.md)"],
  ["a link in a span of code", "`[a](docs/a.md)`"],
  ["a tag without an address", '<p align="center">A word</p>'],
  ["a definition that nothing uses", "[r]: docs/a.md\n[s]: https://example.org/docs/a.md"],
])("%s stays as it is, beside a link that is led", (_form, text) => {
  expect(shippedPage(`${text}\n\n[a](docs/a.md)`, "1.2.3")).toEqual({ page: `${text}\n\n[a](${BLOB}/docs/a.md)`, errors: [] });
});

test.each([
  ["an HTML link", 'See <a href="docs/a.md">a</a>.', ['SHIPPED_PAGE_HTML_ADDRESS: <a href="docs/a.md">']],
  ["an HTML picture", '<img alt="a > b" src="docs/p.svg">', ['SHIPPED_PAGE_HTML_ADDRESS: <img alt="a > b" src="docs/p.svg">']],
  ["a comment in a sentence that quotes a tag", 'A word <!-- <a href="docs/a.md"> --> and another.', ['SHIPPED_PAGE_HTML_ADDRESS: <!-- <a href="docs/a.md"> -->']],
  ...[
    ["a comment that quotes a tag", '<!-- <a href="docs/a.md"> -->'],
    ["a comment of several lines that quotes a tag", '<!--\n<a href="docs/a.md">\n\n--->'],
    ["a comment that closes at once", '<!--><img src="x">-->'],
    ["a comment that closes at its first dash", '<!---><img src="x">-->'],
    ["a comment that --!> closes", '<!-- a --!><img src="x">-->'],
    ["a comment that nothing closes", '<!-- <img src="x">'],
    ["a comment too short to close", '<!--\n<img src="x">\n--'],
    ["a tag before a comment, in the same block", '<p><img src="x"> <!-- a -->'],
    ["a tag after a comment, in the same block", '<!-- a --><img src="x">'],
    ["a tag between two comments", '<!-- a --><img src="x"><!-- b -->'],
    ["a tag whose attributes hold the marks of a comment", '<img alt="<!--" src="docs/p.svg" title="-->">'],
    ["a link between a comment that closes at once and a second end", '<!--> <a href="docs/a.md">x</a> -->'],
  ].map(([form, page]) => [form, page, [`SHIPPED_PAGE_HTML_ADDRESS: ${page}`]]),
  ["a target with a space", "[a](<docs/a b.md>)", ['SHIPPED_PAGE_DEAD_TARGET: "docs/a%20b.md"']],
  ["a target of the site", "[a](/docs/a.md)", ['SHIPPED_PAGE_DEAD_TARGET: "/docs/a.md"']],
  ["another host without its scheme", "[a](//example.org/a)", ['SHIPPED_PAGE_DEAD_TARGET: "//example.org/a"']],
  ["a host that is none", "[a](//[/a)", ['SHIPPED_PAGE_DEAD_TARGET: "//%5B/a"']],
  ["a place above the root", "[a](../a.md)", ['SHIPPED_PAGE_DEAD_TARGET: "../a.md"']],
  ["no target", "[a]()", ['SHIPPED_PAGE_DEAD_TARGET: ""']],
  ["a target that a link and a picture share", "[a][r] ![b][r]\n\n[r]: docs/p.svg", ['SHIPPED_PAGE_DEAD_TARGET: "docs/p.svg"']],
])("%s is refused by name", (_form, page, errors) => {
  expect(shippedPage(page, "1.2.3").errors).toEqual(errors);
});

test("the command writes no page and exits 2 when it is refused", () => {
  const scratch = mkdtempSync(join(tmpdir(), "spec-mcpb-page-"));
  try {
    const page = join(scratch, "page.md");
    writeFileSync(page, "[a](LICENSE)\n\n[b](../b.md)\n");
    const { status, stdout, stderr } = spawnSync(process.execPath, ["scripts/release/shipped-page.mjs", page], { cwd: ROOT, encoding: "utf8" });
    expect({ status, stdout, stderr }).toEqual({ status: 2, stdout: "", stderr: 'SHIPPED_PAGE_DEAD_TARGET: "../b.md"\n' });
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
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
      encoding: "utf8", cwd: ROOT, env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}` },
    });
    expect(run.status, run.stderr).toBe(0);
    const pages = readdirSync(stage).filter((name) => name.endsWith(".md"));
    expect(pages.sort()).toEqual(["PRIVACY.md", "README.md"]);
    for (const name of pages) expect(deadAddresses(readFileSync(join(stage, name), "utf8"), stage), name).toEqual([]);

    const [source, staged] = [ROOT, stage].map((folder) => readFileSync(join(folder, "README.md"), "utf8"));
    expect(staged).toContain(`](https://github.com/cdeust/ai-architect-mcp-spec/raw/v${version}/docs/diagrams/spec-hero.svg)`);
    // What a reader sees is the same, addresses apart.
    const seen = (page) => htmlOf(page).replace(/\s(?:href|src)="[^"]*"/g, "");
    expect(seen(staged)).toBe(seen(source));
    // The page as it is written has links that would be dead there: the check sees them.
    expect(deadAddresses(source, stage)).toContain("docs/diagrams/spec-hero.svg");
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
