import { afterEach, describe, expect, it, vi } from "vitest";
import { isOrgAuditRetentionDisabled } from "../org/audit-retention.js";
import { isBackgroundAgentsDisabled } from "../scheduler-heartbeat.js";

// A brake is pulled in a hurry. It must hold however its "on" is written.
const readers: Record<string, () => boolean | Promise<boolean>> = {
  BACKGROUND_AGENTS_DISABLED: isBackgroundAgentsDisabled,
  ORG_AUDIT_RETENTION_DISABLED: isOrgAuditRetentionDisabled,
  LLM_USAGE_LOG_DISABLED: async () => {
    vi.resetModules();
    return (await import("../config.js")).LLM_USAGE_LOG_DISABLED;
  },
};

describe.each(Object.entries(readers))("%s", (name, disabled) => {
  afterEach(() => vi.unstubAllEnvs());

  it.each(["true", "1", "yes", "on", "On", " TRUE "])("holds when set to '%s'", async (word) => {
    vi.stubEnv(name, word);
    expect(await disabled()).toBe(true);
  });

  it.each(["", "false", "0", "off", "no"])("is open when set to '%s'", async (word) => {
    vi.stubEnv(name, word);
    expect(await disabled()).toBe(false);
  });
});
