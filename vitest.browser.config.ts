import { defineConfig } from "vitest/config";

// Opens the built app in Chrome. Run it with `npm run test:browser`, which builds first.
export default defineConfig({
  test: { include: ["test/browser/**/*.test.ts"], environment: "node", hookTimeout: 120_000, fileParallelism: false },
});
