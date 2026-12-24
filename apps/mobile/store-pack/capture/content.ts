/** The language of the sample mail in a capture, and the check that English shots are English. */
import { expect, type Page } from "@playwright/test";

/** `path`, with the mock answering in the shot's language (src/api/mock/english.ts). */
export function inLanguage(path: string, language: "ko" | "en"): string {
  if (language === "ko") return path;
  return `${path}${path.includes("?") ? "&" : "?"}content=en`;
}

/**
 * No Korean on the page: text, field values, and the labels a screen reader
 * gets, in every frame (the reader shows HTML mail in one).
 */
export async function expectNoKorean(page: Page): Promise<void> {
  const found: string[] = [];
  for (const frame of page.frames()) {
    found.push(
      ...(await frame.evaluate(() => {
        const texts: string[] = [];
        const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_ALL);
        for (let node: Node | null = walk.currentNode; node; node = walk.nextNode()) {
          if (node instanceof Text) texts.push(node.data);
          if (!(node instanceof Element)) continue;
          for (const name of ["aria-label", "alt", "title", "placeholder"]) {
            texts.push(node.getAttribute(name) ?? "");
          }
          if (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement) {
            texts.push(node.value);
          }
        }
        return texts.filter((t) => /\p{Script=Hangul}/u.test(t));
      })),
    );
  }
  expect(found, "Korean text on an English store shot").toEqual([]);
}
