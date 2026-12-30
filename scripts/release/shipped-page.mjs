#!/usr/bin/env node
/**
 * shipped-page.mjs — a Markdown page of this repository as the .mcpb ships it.
 *
 *   node scripts/release/shipped-page.mjs README.md   # from the root; the page on stdout
 *
 * The .mcpb holds the server and a few pages, not docs/: a relative link of the
 * README, or its picture, would lead nowhere there. Each is made absolute, to
 * the repository at the tag of the version that manifest.json states, so that
 * the page shows what this release documents. The words stay those of the one
 * README; no second one is kept by hand.
 *
 * The links hold once the tag of that version is on this commit, as a release
 * puts it. Staged before, a page leads to the tag of the last release, which
 * may not hold a file added since, such as a new picture. Its test reads the
 * files of the current tree, never those of a tag.
 */

import { readFileSync } from "node:fs";
import { isEntry } from "../../bin/is-entry.mjs";

const REPOSITORY = "https://github.com/cdeust/ai-architect-mcp-spec";
/** The target of a link, and before it the opening of a picture when it is one. */
const TARGET = /(!\[[^\]]*)?\]\(([^)\s]+)\)/g;
/** A target that leads somewhere from any place: a scheme, or a heading of the page itself. */
const STANDS_ALONE = /^(?:[a-z][a-z0-9+.-]*:|#)/i;

/** `page`, a file of the root, with each relative target led to the repository at the tag of `version`. */
export function shippedPage(page, version) {
  return page.replace(TARGET, (whole, picture, target) =>
    STANDS_ALONE.test(target) ? whole : `${picture ?? ""}](${REPOSITORY}/${picture === undefined ? "blob" : "raw"}/v${version}/${target})`);
}

if (isEntry(import.meta.url)) {
  const { version } = JSON.parse(readFileSync("manifest.json", "utf8"));
  process.stdout.write(shippedPage(readFileSync(process.argv[2], "utf8"), version));
}
