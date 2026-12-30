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
 *
 * The page is read by markdown-it, the reader of packages/validation, not by a
 * pattern: a link is what that reader makes one, whatever its form, and a text
 * that only looks like a link, in a block of code, is left as it is. What
 * cannot be led is refused by name, with exit 2: a target that is written
 * otherwise than it is read (`<docs/a b.md>`), one outside the repository, one
 * that a link and a picture share, and a piece of HTML that names an address
 * and is not one whole comment.
 */

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { isEntry } from "../../bin/is-entry.mjs";

const MarkdownIt = createRequire(new URL("../../packages/validation/package.json", import.meta.url))("markdown-it");
const REPOSITORY = "https://github.com/cdeust/ai-architect-mcp-spec";
/** The token of a target, the attribute that holds it, and the kind of address GitHub gives it. */
const HOLDS = { link_open: ["href", "blob"], image: ["src", "raw"] };
/** A target that leads somewhere from any place: a scheme, or a heading of the page itself. */
const STANDS_ALONE = /^(?:[a-z][a-z0-9+.-]*:|#)/i;
/** The attributes by which an HTML tag names an address. */
const ADDRESS = /\b(?:href|src|srcset|poster|data|action|cite|background)\s*=/i;

/**
 * Whether a piece of HTML is one comment as a browser reads it, from its first
 * character to its last: `<!-->` and `<!--->` close at once, `--!>` closes too,
 * and what is not closed hides nothing for sure. source: WHATWG HTML, 13.2.5,
 * comment states.
 */
function isOneComment(html) {
  const text = html.trim();
  const inside = text.slice("<!--".length);
  return text.startsWith("<!--") && !/^-?>/.test(inside) && !inside.includes("--!>")
    && inside.endsWith("-->") && inside.indexOf("-->") === inside.length - "-->".length;
}

const flat = (tokens) => tokens.flatMap((token) => [token, ...flat(token.children ?? [])]);

/** The targets of a page in their order, the HTML it holds, and all the rest of what a reader makes of it, as one text. */
function read(page) {
  const [targets, html, words] = [[], [], []];
  for (const token of flat(new MarkdownIt({ html: true }).parse(page, {}))) {
    const [name, kind] = HOLDS[token.type] ?? [];
    if (name) targets.push({ kind, target: token.attrGet(name) });
    if (token.type.startsWith("html_")) html.push(token.content);
    // An inline token repeats the source of its children, targets included.
    words.push([token.type, token.type === "inline" ? "" : token.content, token.info, (token.attrs ?? []).filter(([key]) => key !== name)]);
  }
  return { targets, html, words: JSON.stringify(words) };
}

/** Where a target leads in the repository at the tag of `version`; undefined when that is not a place of it. */
function led({ kind, target }, version) {
  const base = `${REPOSITORY}/${kind}/v${version}/`;
  const href = target !== "" && URL.canParse(target, base) ? new URL(target, base).href : "";
  return href.startsWith(base) ? href : undefined;
}

/**
 * `page` with one target led wherever the source writes it as a link. A place
 * where the words would change is none, nor is one where no link changes, such
 * as a definition that nothing uses.
 */
function withTarget(page, given, version) {
  const to = led(given, version);
  if (to === undefined) return page;
  let [now, at] = [page, page.indexOf(given.target)];
  while (at !== -1) {
    const next = now.slice(0, at) + to + now.slice(at + given.target.length);
    const [before, after] = [read(now), read(next)];
    const only = after.targets.length === before.targets.length && after.targets.every(({ target }, i) => {
      const old = before.targets[i];
      return target === old.target || (old.target === given.target && target === led(old, version));
    });
    const taken = only && after.words === before.words
      && after.targets.some(({ target }, i) => target !== before.targets[i].target);
    if (taken) now = next;
    at = now.indexOf(given.target, at + (taken ? to.length : given.target.length));
  }
  return now;
}

/** `page`, a file of the root, with each relative target led to the repository at the tag of `version`, or the reasons it cannot be. */
export function shippedPage(page, version) {
  const relative = (text) => read(text).targets.filter(({ target }) => !STANDS_ALONE.test(target));
  const shipped = relative(page).reduce((text, given) => withTarget(text, given, version), page);
  const errors = [
    ...read(page).html.filter((tag) => ADDRESS.test(tag) && !isOneComment(tag)).map((tag) => `SHIPPED_PAGE_HTML_ADDRESS: ${tag.trim()}`),
    ...relative(shipped).map(({ target }) => `SHIPPED_PAGE_DEAD_TARGET: "${target}"`),
  ];
  return { page: shipped, errors: [...new Set(errors)] };
}

if (isEntry(import.meta.url)) {
  const { version } = JSON.parse(readFileSync("manifest.json", "utf8"));
  const { page, errors } = shippedPage(readFileSync(process.argv[2], "utf8"), version);
  if (errors.length === 0) process.stdout.write(page);
  else {
    for (const error of errors) console.error(error);
    process.exitCode = 2;
  }
}
