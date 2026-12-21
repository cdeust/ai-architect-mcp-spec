/**
 * The opening of a request in Markdown, read by CommonMark (markdown-it):
 * the feasibility gate of a planning run reads its statement there
 * (packages/orchestration/src/handlers/feasibility-gate.ts). The cases of
 * the front matter are those of the second independent review of Spec
 * #489, where a reader written by hand took an ordinary YAML front matter
 * for the request.
 */
import { describe, expect, it } from "vitest";
import { requestLead, withoutFrontMatter } from "../request-lead.js";

describe("withoutFrontMatter: a front matter", () => {
  it.each([
    ["---\ntitle: x\n---\nBody", "Body"],
    ["---\ntitle: x\n...\nBody", "Body"],
    ["---\r\ntitle: x\r\n---\r\nBody\r\nMore", "Body\r\nMore"],
    ["---\n\n\"title\": x\n---\nBody", "Body"],
    ["---\n \t\n'title': x\n---\nBody", "Body"],
    ["---\napp.name: x\n---\nBody", "Body"],
    ["---\na: x\n---\nBody", "Body"],
    ["---\n1st-key_2: x\n---\nBody", "Body"],
    ["---\ntags:\n  - a\n  - b\n---\nBody", "Body"],
    ["---\ndescription: >\n  long text\n  more\n---\nBody", "Body"],
    ["---\ntitle: x\n---\nBody\n---\nMore", "Body\n---\nMore"],
    ["---\ntitle: x\n---", ""],
    // Valid YAML mappings that no hand-written key rule read: an indented mapping, a blank before the colon.
    ["---\n  title: x\n---\nBody", "Body"],
    ["---\ntitle : x\n---\nBody", "Body"],
    ["---\nGoal: add SSO.\nMore: x\n---\nBody", "Body"],
  ])("is left out of %j", (text, rest) => {
    expect(withoutFrontMatter(text)).toBe(rest);
  });
});

describe("withoutFrontMatter: no front matter", () => {
  it.each([
    ["no opening line", "title: x\n---\nBody"],
    ["an opening line with a blank before it", " ---\ntitle: x\n---\nBody"],
    ["an opening line with text before it", "x---\ntitle: x\n---\nBody"],
    ["an opening line with more after it", "--- x\ntitle: x\n---\nBody"],
    ["an opening line of dots", "...\ntitle: x\n...\nBody"],
    ["prose for its first line", "---\nThe prose and more.\n---\nBody"],
    // The review of b82966de: a first line that reads as a key, then prose, is no YAML.
    ["a key, a blank line, then prose", "---\nGoal: add SSO.\n\nMore.\n---\nBody"],
    ["a list", "---\n- item\n---\nBody"],
    ["a null", "---\n~\n---\nBody"],
    ["nothing between its lines", "---\n\n---\nBody"],
    ["a word with no blank after its colon", "---\ntitle:x\n---\nBody"],
    ["a quoted key with no closing quote", "---\n\"title: x\n---\nBody"],
    ["no closing line", "---\ntitle: x\nBody"],
    ["a closing line with more after it", "---\ntitle: x\n--- \nBody"],
    ["a closing line with text before it", "---\ntitle: x\nx---\nBody"],
    ["nothing after its opening line", "---\n\n"],
    ["only its opening line", "---"],
    ["no text", ""],
  ])("leaves the text whole when it has %s", (_, text) => {
    expect(withoutFrontMatter(text)).toBe(text);
  });
});

describe("requestLead: the text of a title and a paragraph", () => {
  it.each([
    ["", {}],
    ["Add SSO login\nIt needs Google and GitHub, plus SAML.", { paragraph: "Add SSO login It needs Google and GitHub, plus SAML." }],
    ["<!-- form v2 -->Add SSO login.\n\nBody.", { paragraph: "Body." }],
    ["<details>Scope</details>\n\nBody.", { paragraph: "Body." }],
    ["| A | B |\n|---|---|\n| C | D |", { paragraph: "| A | B | |---|---| | C | D |" }],
    ["---\nNote: keep this brief\n---\nBody.", { paragraph: "Body." }],
    ["Build X.", { paragraph: "Build X." }],
    ["42", { paragraph: "42" }],
    ["Build X\nand also Y", { paragraph: "Build X and also Y" }],
    ["Build X  \nand Y", { paragraph: "Build X and Y" }],
    ["`code` only\n", { paragraph: "only" }],
    ["Text <b>bold</b> end.", { paragraph: "Text bold end." }],
    ["Fish &amp; chips \\* now.", { paragraph: "Fish & chips * now." }],
    ["See [the docs](https://example.com) now.", { paragraph: "See the docs now." }],
    ["![an image and also](x.png) Body.", { paragraph: "Body." }],
  ])("of %j is %j", (text, lead) => {
    expect(requestLead(text)).toStrictEqual(lead);
  });
});

describe("requestLead: which title and which paragraph", () => {
  it.each([
    ["# Title\n\nBody one.\n\nBody two.", { title: "Title", paragraph: "Body one." }],
    ["# Title", { title: "Title" }],
    ["# One\n## Two\n\nBody.", { title: "One", paragraph: "Body." }],
    ["Body.\n\n# Later title", { paragraph: "Body." }],
    ["#\n\n# !!\n\n# Title\n\nBody.", { title: "Title", paragraph: "Body." }],
    ["Title\n=====\n\nBody.", { title: "Title", paragraph: "Body." }],
    ["!!!\n\nBody.", { paragraph: "Body." }],
    ["- item one\n- item two", { paragraph: "item one" }],
    ["> quoted\n\nBody.", { paragraph: "quoted" }],
    ["***\n\nBody.", { paragraph: "Body." }],
    ["---\ntitle: x\n---\n# T\n\nBody.", { title: "T", paragraph: "Body." }],
  ])("of %j is %j", (text, lead) => {
    expect(requestLead(text)).toStrictEqual(lead);
  });
});

describe("requestLead: never code or HTML", () => {
  it.each([
    ["```\ncode and also\n```\nBody.", { paragraph: "Body." }],
    ["````\n```\ncode and also\n````\nBody.", { paragraph: "Body." }],
    ["    indented code\n\nBody.", { paragraph: "Body." }],
    ["`code`\n\nBody.", { paragraph: "Body." }],
    ["<div>\nhtml and also\n</div>\n\nBody.", { paragraph: "Body." }],
    ["<!-- a comment -->\n# Title", { title: "Title" }],
  ])("of %j is %j", (text, lead) => {
    expect(requestLead(text)).toStrictEqual(lead);
  });
});
