/**
 * What a request written in Markdown opens with, as a person reads it: its
 * title and its first paragraph, as plain text. The document is read by
 * markdown-it with the CommonMark preset, the parser of this package's other
 * readers: headings, paragraphs, fenced and indented code, HTML and thematic
 * breaks are CommonMark's, never rules written for this reader. Reading a
 * request with rules written by hand made each pass a new regression (the
 * reviews of Spec #489).
 *
 * As in requirement-definitions.ts, the document is parsed for its blocks
 * only; the inline syntax is parsed in the headings and the paragraph read,
 * as in define-handoff.ts. Only the front matter is read before the parser,
 * because CommonMark has none: see withoutFrontMatter.
 */
import { load } from "js-yaml";
import MarkdownIt from "markdown-it";

const blocks = new MarkdownIt("commonmark").disable("inline");
const inline = new MarkdownIt("commonmark");

/** The line that opens a front matter. */
const FRONT_MATTER_OPEN = /^---\r?$/;
/** The line that closes a front matter. */
const FRONT_MATTER_CLOSE = /^(?:---|\.\.\.)\r?$/;
/** Whether a text carries a letter or a digit. */
const CARRIES_TEXT = /[\p{L}\p{N}]/u;

/** Whether a YAML value is a mapping: an object, neither null nor a list. */
function isMapping(value: unknown): boolean {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The text after the YAML front matter that opens `text`, or `text` itself.
 * A front matter is, as Jekyll defines it and GitHub renders it, the first
 * thing in the document: a line exactly "---", then valid YAML, then the
 * first line exactly "---" or "..." after it; here its YAML must also be a
 * mapping (keys and their values). Any other opening "---" is left to
 * CommonMark, which reads a thematic break or the underline of a title:
 * prose between two "---" lines ("Goal: add SSO.", a blank line, "More.")
 * is no YAML, so it is read as the request.
 */
export function withoutFrontMatter(text: string): string {
  const [opening, ...rest] = text.split("\n");
  const close = rest.findIndex((line) => FRONT_MATTER_CLOSE.test(line));
  if (!FRONT_MATTER_OPEN.test(opening!) || close === -1) return text;
  try {
    // js-yaml, the parser of the audit flags, reads one document and throws on any text that is not YAML.
    return isMapping(load(rest.slice(0, close).join("\n"))) ? rest.slice(close + 1).join("\n") : text;
  } catch {
    return text;
  }
}

/** The inline Markdown `content` as a person reads it: its text, a space for a line break, no code and no HTML. */
function plainText(content: string): string {
  // parseInline creates exactly one inline token, with children; its text_join rule merges escapes and entities into text.
  return inline.parseInline(content, {})[0]!.children!.map((child) => {
    if (child.type === "text") return child.content;
    return child.type === "softbreak" || child.type === "hardbreak" ? " " : "";
  }).join("").trim();
}

/** The opening of a request: its first title and its first paragraph that carry text, before that paragraph. */
export interface RequestLead {
  /** The first heading before the paragraph, as plain text; absent without one. */
  readonly title?: string;
  /** The first paragraph that carries text outside its code, as plain text, on one line; absent without one. */
  readonly paragraph?: string;
}

/**
 * The title and the first paragraph of a request in Markdown, outside its
 * front matter, code, HTML and thematic breaks. A paragraph of a list item
 * or a block quote is a paragraph. Inline code is left out of the text: a
 * name or an expression in code says nothing of what the request joins.
 */
export function requestLead(markdown: string): RequestLead {
  const tokens = blocks.parse(withoutFrontMatter(markdown), {});
  let title: string | undefined;
  for (const [index, token] of tokens.entries()) {
    if (token.type !== "heading_open" && token.type !== "paragraph_open") continue;
    // A heading or a paragraph opens with its inline token.
    const text = plainText(tokens[index + 1]!.content);
    if (!CARRIES_TEXT.test(text)) continue;
    if (token.type === "paragraph_open") return { ...(title !== undefined && { title }), paragraph: text };
    title ??= text;
  }
  return title === undefined ? {} : { title };
}
