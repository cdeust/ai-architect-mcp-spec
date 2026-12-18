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
import MarkdownIt from "markdown-it";

const blocks = new MarkdownIt("commonmark").disable("inline");
const inline = new MarkdownIt("commonmark");

/** The line that opens a front matter. */
const FRONT_MATTER_OPEN = /^---\r?$/;
/** The line that closes a front matter. */
const FRONT_MATTER_CLOSE = /^(?:---|\.\.\.)\r?$/;
/** A YAML key, plain ("title"), dotted ("app.name") or quoted, then a colon and a blank or the end. */
const YAML_KEY = /^(?:[\w.-]+|"[^"]*"|'[^']*'):(?:\s|$)/;
/** Whether a text carries a letter or a digit. */
const CARRIES_TEXT = /[\p{L}\p{N}]/u;

/**
 * The text after the YAML front matter that opens `text`, or `text` itself.
 * A front matter is one only when the document's first line is exactly
 * "---", its first line that is not blank is a YAML key (YAML_KEY), and a
 * later line is exactly "---" or "...". Everything between the two is the
 * front matter, whatever it holds (lists, indented lines, multiline
 * scalars). Any other opening "---" is left to CommonMark, which reads a
 * thematic break or the underline of a title.
 */
export function withoutFrontMatter(text: string): string {
  const [opening, ...rest] = text.split("\n");
  const key = rest.find((line) => line.trim() !== "");
  // The lines before the key are blank and a key is no closing line: the first closing line follows the key.
  const close = rest.findIndex((line) => FRONT_MATTER_CLOSE.test(line));
  // With no key, `key` is undefined, which RegExp.test reads as "undefined": no YAML key.
  if (!FRONT_MATTER_OPEN.test(opening!) || !YAML_KEY.test(key!) || close === -1) return text;
  return rest.slice(close + 1).join("\n");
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
