// The child of regexp-steps.ts: reads { module, fn, args } as JSON on stdin, imports the module (a file URL of a
// built dist) and calls the function once. The engine flags of the child make every regular expression it runs
// print one line per bytecode it executes; regexp-steps.ts counts them.
import { readFileSync } from "node:fs";

const { module, fn, args } = JSON.parse(readFileSync(0, "utf8"));
const loaded = await import(module);
loaded[fn](...args);
