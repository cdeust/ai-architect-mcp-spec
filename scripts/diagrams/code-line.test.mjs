/**
 * A line of the code answers for a picture only as code: once, outside a
 * comment, in the job the source names.
 */

import { describe, expect, it } from "vitest";
import { checkCode, checkNames, codeOf } from "./code-line.mjs";

const refusals = (entry, files) => {
  const errors = [];
  checkCode(entry, { read: (path) => files[path] }, errors);
  return errors.map(({ code, where }) => `${code} ${where}`);
};

describe("the code of a file, without its comments", () => {
  it("of a script, where a comment and a text can look alike", () => {
    expect(codeOf("a.ts", 'const url = "https://x"; // go()\n/* go() */ stop();')).toBe('const url = "https://x"; \n stop();');
    expect(codeOf("a.mjs", "const pattern = /\\/\\/ go()/; // go()")).toBe("const pattern = /\\/\\/ go()/; ");
  });

  it("is empty for a script that cannot be read", () => {
    expect(codeOf("a.ts", "const = go();")).toBe("");
  });

  it("of a program in Python, whose texts are kept and whose documentation is not", () => {
    expect(codeOf("a.py", '"""It calls go()."""\nSIGN = "# go()"  # go()\nrun(\'#\')\n')).toBe('\nSIGN = "# go()"  \nrun(\'#\')\n');
  });

  it("of a workflow and of a script of the shell, where a # inside a word is no comment", () => {
    expect(codeOf("a.yml", "run: a#b  # go()\n  # go()\nend:")).toBe("run: a#b  \n  \nend:");
    expect(codeOf("a.sh", "echo ${#list}\n# go()")).toBe("echo ${#list}\n");
  });

  it("of any other file, is its text", () => {
    expect(codeOf("a.json", '{ "a": "# b" }')).toBe('{ "a": "# b" }');
  });
});

describe("the line a source names", () => {
  const files = {
    "a.ts": "go();\nstop();\nstop();\n// rest();", "a.sh": "# go\nexit 0",
    "a.yml": "jobs:\n  one:\n    os: [linux]\n  two:\n    os: [linux]\n",
  };

  it("is there once", () => {
    expect(refusals({ path: "a.ts", symbol: "go();" }, files)).toEqual([]);
    expect(refusals({ path: "a.yml", job: "two", symbol: "os: [linux]" }, files)).toEqual([]);
  });

  it("is refused when the file is gone, when nothing or only a comment holds it, and when it stands in several places", () => {
    expect(refusals({ path: "b.ts", symbol: "go();" }, files)).toEqual(["STRUCTURE_PATH_MISSING b.ts"]);
    expect(refusals({ path: "a.ts", symbol: "rest();" }, files)).toEqual(["STRUCTURE_SYMBOL_ABSENT a.ts:rest();"]);
    expect(refusals({ path: "a.sh", symbol: "go" }, files)).toEqual(["STRUCTURE_SYMBOL_ABSENT a.sh:go"]);
    expect(refusals({ path: "a.ts" }, files)).toEqual(["STRUCTURE_SYMBOL_ABSENT a.ts:undefined"]);
    expect(refusals({ path: "a.ts", symbol: "stop();" }, files)).toEqual(["STRUCTURE_SYMBOL_TWICE a.ts:stop();"]);
    expect(refusals({ path: "a.yml", symbol: "os: [linux]" }, files)).toEqual(["STRUCTURE_SYMBOL_TWICE a.yml:os: [linux]"]);
    expect(refusals({ path: "a.yml", job: "three", symbol: "os: [linux]" }, files)).toEqual(["STRUCTURE_SYMBOL_ABSENT a.yml, job three:os: [linux]"]);
  });
});

describe("a list the picture draws", () => {
  const differ = (drawn, held) => {
    const errors = [];
    checkNames(drawn, held, { code: "DIFFER", where: "list" }, errors);
    return errors.map(({ where }) => where);
  };

  it("holds the names of the code in any order, each once, and is refused when the code gives none", () => {
    expect(differ(["b", "a"], ["a", "b"])).toEqual([]);
    expect(differ(["a"], ["a", "b"])).toEqual(["list: a is not a, b"]);
    expect(differ(["a", "a"], ["a"])).toEqual(["list: a, a is not a"]);
    expect(differ([], [])).toEqual(["list:  is not "]);
  });
});
