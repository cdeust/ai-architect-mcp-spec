import { describe, expect, it } from "vitest";
import { fenceReader } from "../index.js";

/** One letter per line: o(pens), i(nside), - (outside). */
const read = (...lines: string[]) => {
  const place = fenceReader();
  return lines.map((line) => ({ opens: "o", inside: "i", outside: "-" })[place(line)]).join("");
};

describe("fenceReader", () => {
  it.each([
    ["a block and what stands around it", ["a", "```sh", "# b", "```", "c"], "-oii-"],
    ["a tilde block, whose info may hold a backtick", ["~~~ `x`", "a", "~~~~", "b"], "oii-"],
    ["a longer closing fence, indented, with blanks after it", ["```", "a", "\t  ````  ", "b"], "oii-"],
    ["a shorter, another or a named fence inside the block", ["````", "```", "~~~~", "````sh", "````", "a"], "oiiii-"],
    ["a code span on a line of its own", ["```npm i``` installs", "a"], "--"],
    ["two marks, and marks after a word", ["``", "a ```", "b"], "---"],
    ["a block never closed", ["a", "```", "b", "c"], "-oii"],
    ["two blocks in a row", ["```", "```", "```", "```", "a"], "oioi-"],
  ])("reads %s", (_, lines, places) => {
    expect(read(...lines)).toBe(places);
  });

  it("keeps the state of each text apart", () => {
    expect([read("```", "a"), read("a")]).toEqual(["oi", "-"]);
  });
});
