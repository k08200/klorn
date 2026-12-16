import { describe, expect, it } from "vitest";
import { AI_INTENT_MAX, newMailIntent, TONES } from "./compose";

describe("new-mail AI draft helpers", () => {
  it("rewords every reply tone for a new mail", () => {
    for (const tone of TONES) {
      const intent = newMailIntent(tone.intent);
      expect(intent).not.toMatch(/\breply\b/);
      expect(intent).toMatch(/\bemail\b/);
    }
  });

  it("caps the request at the server's limit", () => {
    expect(AI_INTENT_MAX).toBe(1000);
  });
});
