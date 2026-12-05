import { expect, test } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const smoke = fileURLToPath(new URL("./smoke-mcpb.sh", import.meta.url));

// The shim models the Windows process launch limit without relying on a host's
// ability to start Git Bash. The real bundle also runs on Windows in Pipeline.
// Source: Win32 CreateProcessW lpCommandLine (32,767 UTF-16 code units).
const windowsArgumentLimit = 32_767;

test.skipIf(process.platform === "win32")("the staged MCPB smoke checks a catalog larger than Windows can pass in argv", () => {
  const root = mkdtempSync(join(tmpdir(), "spec-mcpb-smoke-"));
  try {
    mkdirSync(join(root, "scripts", "release"), { recursive: true });
    writeFileSync(join(root, "scripts", "release", "stage-mcpb.sh"), 'mkdir -p "$1"; cp server.cjs "$1/server.cjs"\n');
    writeFileSync(join(root, "manifest.json"), JSON.stringify({
      version: "0.9.0",
      server: { mcp_config: { command: "node", args: ["${__dirname}/server.cjs"] } },
    }));
    writeFileSync(join(root, "node"), `#!/bin/sh
for arg do
  if [ "${'${#arg}'}" -gt ${windowsArgumentLimit} ]; then
    echo 'Argument list too long' >&2
    exit 7
  fi
done
exec "$SMOKE_REAL_NODE" "$@"
`, { mode: 0o755 });
    const output = [
      { id: 1, result: { serverInfo: { name: "fixture", version: "0.9.0" } } },
      { id: 2, result: { tools: [{ name: "fixture", description: "x".repeat(windowsArgumentLimit + 1) }] } },
      { id: 3, result: { content: [{ text: JSON.stringify({ status: "degraded", degraded: ["skillAvailable", "evidenceDbHealthy"] }) }] } },
    ].map((entry) => JSON.stringify(entry)).join("\n");
    writeFileSync(join(root, "server.cjs"), `process.stdout.write(${JSON.stringify(output + "\n")});\n`);
    const result = spawnSync("/bin/bash", [smoke], {
      cwd: root,
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: root + delimiter + process.env.PATH,
        SMOKE_REAL_NODE: process.execPath,
        EXPECTED_TOOLS: "1",
        EXPECTED_DEGRADED: "skillAvailable evidenceDbHealthy",
      },
    });
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("SMOKE OK: fixture 0.9.0, 1 tools, health degraded");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
