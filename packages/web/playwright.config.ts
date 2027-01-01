import { defineConfig } from "@playwright/test";

const baseURL = process.env.E2E_BASE_URL || "http://localhost:8001";
const { hostname } = new URL(baseURL);

export default defineConfig({
  testDir: "./e2e",
  timeout: 30_000,
  retries: 1,
  // Every test stands alone, so the tests of one file run beside each other and CI's
  // parts hold the same number of tests, however long a file is.
  fullyParallel: true,
  // Playwright takes half the processors by itself, but a page under test mostly waits.
  ...(process.env.CI ? { workers: 4 } : {}),
  use: {
    baseURL,
    screenshot: "only-on-failure",
    trace: "on-first-retry",
    // The browser resolves this machine and the site under test, nothing else.
    // A production build calls the production API by default (next.config.ts),
    // so a call or WebSocket a spec forgot to mock must fail, not reach it.
    launchOptions: {
      args: [
        `--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE localhost , EXCLUDE 127.0.0.1 , EXCLUDE ${hostname}`,
      ],
    },
  },
  projects: [
    {
      name: "chromium",
      use: { browserName: "chromium" },
    },
  ],
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : {
        // CI serves the build its workflow made. Over a full run `next dev`
        // restarts itself near its memory limit, refusing connections, and it
        // compiles each page on its first visit.
        command: process.env.CI ? "pnpm start --port 8001" : "pnpm dev",
        port: 8001,
        // In CI, a server already on the port is not that build.
        reuseExistingServer: !process.env.CI,
      },
});
