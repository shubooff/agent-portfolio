import { defineConfig, devices } from "@playwright/test";

const port = Number(process.env.E2E_PORT ?? 3100);

export default defineConfig({
  testDir: "tests/e2e",
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? "github" : "list",
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    trace: "on-first-retry",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  // The tests run against a local production build, which `pnpm test:e2e` makes first.
  webServer: {
    // The `next` binary rather than `pnpm start`, because the webServer inherits PATH: on a
    // machine where another pnpm major shadows Corepack's shim, `pnpm start` refuses to run.
    command: `node_modules/.bin/next start --port ${port}`,
    url: `http://127.0.0.1:${port}`,
    // Never a server that is already there: it could be serving an older build.
    reuseExistingServer: false,
    timeout: 120_000,
    // NEXT_PUBLIC_E2E is inlined when the app is built, so this only reaches the server process;
    // `pnpm test:e2e` sets it on its own build too.
    env: { NEXT_PUBLIC_E2E: "1" },
  },
});
