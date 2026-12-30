import { expect, it } from "vitest";
import { agentCap, agentModeOf } from "./agent-mode";

it("reads an unknown mode as SUGGEST, like the server: never as AUTO", () => {
  expect(agentModeOf("AUTO")).toBe("AUTO");
  expect(agentModeOf("SHADOW")).toBe("SHADOW");
  for (const value of [undefined, null, "auto", "CALL", 3]) {
    expect(agentModeOf(value)).toBe("SUGGEST");
  }
});

it("knows a team's limits", () => {
  expect(agentCap("OFF")).toBe("OFF");
  expect(agentCap("SUGGEST")).toBe("SUGGEST");
  expect(agentCap(null)).toBeNull();
  expect(agentCap("AUTO")).toBeNull();
});
