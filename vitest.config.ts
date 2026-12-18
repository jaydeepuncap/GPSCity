import { defineConfig } from "vitest/config";

// Automated tests (npm test). Separate from vite.config.ts, whose root is the
// admin app folder: tests live next to the back-end code and the rules engine.
//
// Tests that need RAM's real feed file read it from a path on the developer's
// own computer (never from this public repo) and are skipped when it's absent,
// e.g. on GitHub CI.
export default defineConfig({
  test: {
    root: ".",
    include: ["worker/**/*.test.ts", "engine/**/*.test.ts", "scripts/**/*.test.ts", "app/**/*.test.ts"],
    environment: "node",
  },
});
