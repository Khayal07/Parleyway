import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "jsdom",
    setupFiles: "src/__tests__/setup.ts",
    testTimeout: 20_000, // more than the waiting time in setup.ts, so that a failure names what is missing
  },
});
