import { describe, expect, it } from "vitest";
import { redactQuotaKey } from "../llm/openai.js";

describe("redactQuotaKey", () => {
  it("strips a user UUID after :user: so chat errors do not leak the inbox owner", () => {
    expect(redactQuotaKey("anthropic:user:00000000-0000-4000-8000-000000000001")).toBe(
      "anthropic:user",
    );
    expect(redactQuotaKey("gemini:user:abc123")).toBe("gemini:user");
  });

  it("leaves env-scoped quota keys alone — those name a shared key, not a user", () => {
    expect(redactQuotaKey("anthropic:env")).toBe("anthropic:env");
    expect(redactQuotaKey("gemini:env")).toBe("gemini:env");
  });

  it("only strips the immediate user-id segment, not anything that happens to follow", () => {
    expect(redactQuotaKey("anthropic:user:abc:extra")).toBe("anthropic:user:extra");
  });
});
