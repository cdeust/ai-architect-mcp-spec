// The child of regexp-steps.ts: reads { module, fn, args } as JSON on stdin, imports the module (a file URL of a
// built dist) and calls the function once; or reads { probe: n } and runs the probe of regexp-steps.ts. The engine flags of the child make every regular expression it runs
// print one line per bytecode it executes; regexp-steps.ts counts them.
import { readFileSync } from "node:fs";

const request = JSON.parse(readFileSync(0, "utf8"));
if (request.probe !== undefined) {
  // The probe of regexp-steps.ts: a pattern whose steps grow with the square of its subject.
  /a*a*b/.exec("a".repeat(request.probe));
} else {
  const loaded = await import(request.module);
  loaded[request.fn](...request.args);
}
