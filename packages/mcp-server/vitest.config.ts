import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";

const PKG_ROOT = dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  test: {
    name: "@prd-gen/mcp-server",
    root: PKG_ROOT,
    include: ["src/**/*.test.ts"],
    exclude: ["dist/**", "node_modules/**", "**/.claude/**"],

    // A home directory per test file: the server writes under `~/.prd-gen/`
    // (see the file).
    setupFiles: ["src/__tests__/home-of-its-own.setup.ts"],
  },
});
