import { defineConfig } from "vitest/config";

// The generator of the diagrams (scripts/diagrams) and its checks: the views of
// docs/diagrams/spec-slice.json equal what it gives, and the file states no
// status the repository does not show. Outside packages/, like the gate and the
// release tooling: no shipped package carries it. Listed in the root
// vitest.config.mts so `pnpm test` runs it.
export default defineConfig({
  test: {
    name: "diagrams",
    include: ["**/*.test.mjs"],
  },
});
