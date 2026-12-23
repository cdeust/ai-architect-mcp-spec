/**
 * The configuration of the mutation tool for one share of the mutants of a
 * change: stryker.config.json beside the gate that judges, with the share the
 * gate wrote in the copy (SHARE, gate-lib.mjs) as what to mutate. The tool
 * mutates a node when a range holds it whole, so a range that is a mutant's
 * own span selects that mutant and those nested in it; lane-ignorer.mjs
 * leaves out the nested ones that are not of the share.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { SHARE, strykerRanges } from "./gate-lib.mjs";

const read = (path) => JSON.parse(readFileSync(path, "utf8"));
const base = read(new URL("../../stryker.config.json", import.meta.url));

export default {
  ...base,
  mutate: strykerRanges(read(SHARE)),
  plugins: [...base.plugins, fileURLToPath(new URL("./lane-ignorer.mjs", import.meta.url))],
  ignorers: ["lane"],
};
