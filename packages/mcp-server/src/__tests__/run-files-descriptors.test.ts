/** The sweep looks at the head of each old file, and leaves none of them open: a server lives for weeks. */
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { RunFiles } from "../run-files.js";

vi.mock("node:fs", async (original) => {
  const real = await original<typeof fs>();
  return { ...real, openSync: vi.fn(real.openSync), closeSync: vi.fn(real.closeSync) };
});

it("closes what it opened, whether the file was read or not, and goes on past one that does not open", () => {
  const dir = mkdtempSync(join(tmpdir(), "prd-gen-descriptors-"));
  try {
    const now = Date.now();
    const at = new Date(now - 60_000);
    // A finished run, one that is not, and a directory under the name of a run file, which opens and does not read.
    writeFileSync(join(dir, "run_a_finished.json"), `{"version":2,"finished":true,"state":{}}`);
    writeFileSync(join(dir, "run_b_inflight.json"), `{"version":2,"finished":false,"state":{}}`);
    mkdirSync(join(dir, "run_c_directory.json"));
    writeFileSync(join(dir, "run_d_refused.json"), "{}");
    for (const name of fs.readdirSync(dir)) utimesSync(join(dir, name), at, at);
    const open = vi.mocked(fs.openSync);
    const opens = open.getMockImplementation()!;
    open.mockClear().mockImplementation((path, ...rest) => {
      if (String(path).endsWith("run_d_refused.json")) throw new Error("EACCES");
      return opens(path, ...rest);
    });
    const close = vi.mocked(fs.closeSync).mockClear();
    expect(new RunFiles(dir).sweep({ finishedMs: 1_000, abandonedMs: 86_400_000, now, held: () => false })).toEqual(["run_a_finished"]);
    expect(open).toHaveBeenCalledTimes(4);
    const opened = open.mock.results.filter(({ type }) => type === "return").map(({ value }) => value as number);
    expect(opened).toHaveLength(3);
    expect(close.mock.calls.map(([file]) => file)).toEqual(opened);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
