import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // The integration tests start a real server and database per file. On a busy machine or a synced folder they can take
    // longer than vitest's 5 second default without anything being wrong, so allow generous time before calling it a failure.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
