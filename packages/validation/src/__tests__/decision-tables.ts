/**
 * What is checked of a table that a proved program prints, and of the module
 * that reads it. That the program prints its decisions is proved in
 * `rattle/`; what is checked here is the TypeScript around it: that the
 * constant is the printed text, that each fact goes in the right cell, that
 * the module holds no rule of its own, and that a missing line is an error.
 * Each rule is written a second time for that.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { provedTable } from "@prd-gen/core";

type Facts = readonly boolean[];

/** Every combination of `count` facts, in the order of the lines of a table. */
export const combinations = (count: number): Facts[] =>
  Array.from({ length: 2 ** count }, (_, line) => Array.from({ length: count }, (_, at) => Math.floor(line / 2 ** (count - 1 - at)) % 2 === 1));

export interface PrintedTable {
  /** The file of the constant. */
  readonly file: URL;
  readonly text: string;
  /** Each decision by the name of its section: its columns, and its rule. */
  readonly decisions: Readonly<Record<string, { readonly columns: string; readonly rule: (...facts: boolean[]) => string }>>;
  /** Whether the table holds the section `held` of `rattle/row_search`. */
  readonly held?: true;
}

/** `text` with each fact turned to its contrary: the line that answered for some facts answers for the contrary ones. */
export const mirrored = (text: string): string =>
  text.replace(/\t[01](?=\t)/g, (cell) => (cell === "\t0" ? "\t1" : "\t0"));

export function describeTable(name: string, { file, text, decisions, held }: PrintedTable): void {
  describe(`the table of ${name}`, () => {
    it("is the text between the quotes, with no escape in it", () => {
      expect(readFileSync(file, "utf8").split("`")).toContain(text);
    });

    it("has a title and one line for each combination of each decision, and nothing else", () => {
      const lines = text.split("\n");
      const sections = Object.entries(decisions).map(([section, { columns }]) => [section, ...columns.split(" "), section]);
      const titles = [...(held ? [["held", "before", "counts", "held"]] : []), ...sections];
      expect(lines.filter((line) => /^\w+\t[a-z]/.test(line))).toEqual(titles.map((title) => title.join("\t")));
      expect(lines).toHaveLength(titles.reduce((sum, title) => sum + 1 + 2 ** (title.length - 2), 0) + 1);
      expect(lines.at(-1)).toBe("");
      expect(new Set(lines).size).toBe(lines.length);
    });

    it.each(Object.entries(decisions))("answers %s as the rule does", (section, { columns, rule }) => {
      const { decide } = provedTable(name, text);
      const every = combinations(columns.split(" ").length);
      expect(every.map((facts) => decide(section, facts))).toEqual(every.map((facts) => rule(...facts)));
    });
  });
}

/** The answers of a module, by decision: what it returns for these facts. */
export type Readers = Readonly<Record<string, { readonly facts: number; readonly read: (facts: Facts) => unknown; readonly expected: (...facts: boolean[]) => unknown }>>;

/**
 * `load` imports the module with `text` in place of its table. Each reader is
 * compared with its rule on every combination, then on the contrary facts
 * under the mirrored table, and refuses every combination of an empty one.
 */
export function describeReaders(name: string, text: string, load: (text: string) => Promise<Readers>): void {
  describe(`what reads the table of ${name}`, () => {
    it("gives each fact in its cell, and holds no rule of its own", async () => {
      const readers = Object.entries(await load(text));
      const contrary = await load(mirrored(text));
      for (const [section, { facts: count, read, expected }] of readers) {
        for (const facts of combinations(count)) {
          expect([section, facts, read(facts)]).toEqual([section, facts, expected(...facts)]);
          expect([section, facts, contrary[section]!.read(facts)]).toEqual([section, facts, expected(...facts.map((fact) => !fact))]);
        }
      }
    });

    it("has no answer of its own for a line that is missing", async () => {
      for (const [section, { facts: count, read }] of Object.entries(await load(""))) {
        for (const facts of combinations(count)) {
          expect(() => read(facts), `${section} ${facts.join(" ")}`).toThrow(`the table of ${name} has no line that begins with`);
        }
      }
    });
  });
}
