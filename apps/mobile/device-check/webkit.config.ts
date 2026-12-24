import { devices } from "@playwright/test";
import base from "../playwright.config";

export default {
  ...base,
  testDir: "../e2e",
  workers: 3,
  reporter: [["line"]],
  use: { ...base.use, browserName: "webkit", userAgent: devices["iPhone 15"].userAgent },
} as typeof base;
