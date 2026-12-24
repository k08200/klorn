/**
 * Copying a sign-in code: the phone's own clipboard, told that the text is a
 * secret (ios KlornClipboardPlugin.swift, android clipboard/KlornClipboardPlugin.java).
 * iOS drops it after SECRET_CLIP_SECONDS by itself; Android marks it sensitive
 * and clears it when Klorn next may (best effort, so nothing on screen promises
 * a time). In a browser (dev, e2e) it is the plain clipboard.
 */
import { registerPlugin } from "@capacitor/core";
import { isNative } from "./native";

export const SECRET_CLIP_SECONDS = 60;

const KlornClipboard = registerPlugin<{
  copySecret(options: { text: string; seconds: number }): Promise<void>;
}>("KlornClipboard");

/** Rejects when the phone did not take it. */
export async function copySecret(text: string): Promise<void> {
  if (isNative()) await KlornClipboard.copySecret({ text, seconds: SECRET_CLIP_SECONDS });
  else await navigator.clipboard.writeText(text);
}
