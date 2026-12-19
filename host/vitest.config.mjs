import { defineConfig } from "vitest/config";

// These start PowerShell many times, which is enough to make the timed tests of other files fail.
const HEAVY_TESTS = ["test/takeOver.test.ts"];
// The host gives a session that is still starting up to 10 seconds to end.
const shared = { setupFiles: ["test/fixtures/refuseTailscale.js"], testTimeout: 30_000, hookTimeout: 30_000 };

export default defineConfig({
  test: {
    projects: [
      { test: { ...shared, name: "host", include: ["test/**/*.test.ts"], exclude: HEAVY_TESTS, sequence: { groupOrder: 0 } } },
      { test: { ...shared, name: "take over", include: HEAVY_TESTS, sequence: { groupOrder: 1 } } },
    ],
  },
});
