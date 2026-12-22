import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // tsconfig's "@/*" paths are a bundler feature; Vitest needs its own alias for the modules under
  // src/ that use them.
  resolve: {
    alias: [
      // The tests run against their own copy of the sample site.
      {
        find: "@/lib/content/site",
        replacement: path.resolve(import.meta.dirname, "tests/sample-site/site.ts"),
      },
      { find: /^@\//, replacement: `${path.resolve(import.meta.dirname, "src")}/` },
      // `src/env.ts` imports `server-only`, which Next.js resolves itself (no package is installed).
      // The unit tests run on the server's side of that line, so they get Next's own empty module.
      {
        find: /^server-only$/,
        replacement: path.resolve(
          import.meta.dirname,
          "node_modules/next/dist/compiled/server-only/empty.js",
        ),
      },
    ],
  },
  test: {
    include: ["tests/unit/**/*.test.ts"],
    environment: "node",
    // src/env.ts parses the whole environment on the first read of a key, so a test that reads one
    // needs the site origin, which is required, and the contact recipient. These are test values,
    // not configuration.
    env: {
      CONTACT_TO: "tests@example.com",
      NEXT_PUBLIC_SITE_ORIGIN: "https://tests.example.com",
    },
  },
});
