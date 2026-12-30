/**
 * Copy what pdf.js loads at run time (its worker, character maps, standard fonts
 * and image decoders) from node_modules to public/pdfjs/<version>/, so that the
 * PDF viewer reads them from our own site and never from a CDN. next.config.ts
 * calls this on every build and dev start. The version is in the path: a new one
 * is a new address, so no old worker is served from a cache.
 *
 * The decoders are the plain JavaScript ones: the CSP allows no WebAssembly.
 */

import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
const PUBLIC_DIR = path.join(import.meta.dirname, "..", "public", "pdfjs");

/** From, to: `.js`, not `.mjs`, because not every server knows `.mjs` as a script. */
const FILES = [
  ["legacy/build/pdf.worker.min.mjs", "pdf.worker.min.js"],
  ["cmaps", "cmaps"],
  ["standard_fonts", "standard_fonts"],
  ["wasm/jbig2_nowasm_fallback.js", "decoders/jbig2_nowasm_fallback.js"],
  ["wasm/openjpeg_nowasm_fallback.js", "decoders/openjpeg_nowasm_fallback.js"],
  ["wasm/LICENSE_JBIG2", "decoders/LICENSE_JBIG2"],
  ["wasm/LICENSE_OPENJPEG", "decoders/LICENSE_OPENJPEG"],
  ["wasm/LICENSE_PDFJS_JBIG2", "decoders/LICENSE_PDFJS_JBIG2"],
  ["wasm/LICENSE_PDFJS_OPENJPEG", "decoders/LICENSE_PDFJS_OPENJPEG"],
  ["LICENSE", "LICENSE"],
];

export function copyPdfAssets() {
  const manifest = require.resolve("pdfjs-dist/package.json");
  const { version } = JSON.parse(readFileSync(manifest, "utf8"));
  const target = path.join(PUBLIC_DIR, version);
  // Written last: a copy that was cut short is done again.
  const done = path.join(target, ".complete");
  if (existsSync(done)) return;
  rmSync(PUBLIC_DIR, { recursive: true, force: true });
  mkdirSync(target, { recursive: true });
  for (const [from, to] of FILES) {
    cpSync(path.join(path.dirname(manifest), from), path.join(target, to), { recursive: true });
  }
  writeFileSync(done, "");
}
