import { devices } from "@playwright/test";
import base from "../playwright.config";

export default {
  ...base,
  testDir: "../e2e",
  workers: 3,
  webServer: { ...(base.webServer as object), cwd: ".." },
  reporter: [["dot"]],
  use: { ...base.use, browserName: "webkit", userAgent: devices["iPhone 15"].userAgent },
} as typeof base;
