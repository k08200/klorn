// Regression test for prefers-reduced-motion handling in the web UI (#1558).
// Run from the api suite because the web package has no unit-test runner.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const WEB_SRC = join(import.meta.dirname, "../../../web/src");

function readWebSource(relPath: string): string {
  return readFileSync(join(WEB_SRC, relPath), "utf8");
}

describe("prefers-reduced-motion in chat auto-scroll and 3D graph", () => {
  it("reads prefers-reduced-motion at point of use in chat-view and assistant-dock", () => {
    for (const file of [
      "app/chat/chat-view.tsx",
      "components/assistant-dock.tsx",
      "app/email/use-list-triage.ts",
    ]) {
      const src = readWebSource(file);
      expect(src).toContain('window.matchMedia("(prefers-reduced-motion: reduce)").matches');
      expect(src).toContain('behavior: reduce ? "auto" : "smooth"');
      expect(src).not.toMatch(/scrollIntoView\([^)]*behavior:\s*"smooth"/);
    }
  });

  it("disables 3D graph auto-rotate and link particles when reduced motion is preferred", () => {
    const src = readWebSource("components/force-graph-3d.tsx");
    expect(src).toContain('window.matchMedia("(prefers-reduced-motion: reduce)").matches');
    expect(src).toContain(".linkDirectionalParticles(reduce ? 0 : 2)");
    expect(src).toContain("controls.autoRotate = !reduce");
  });
});
