import en from "./locales/en";
import ko from "./locales/ko";
import zh from "./locales/zh";
import type { UiLocale } from "./ui-locale";

/**
 * When a script or style of Klorn itself cannot be loaded.
 *
 * For some seconds of a release the page is already the new one while one of
 * its files still answers 404, and what needs that file stays empty. So the
 * window waits a moment, asks for the file again and, once it is there, loads
 * itself: once for each build and tab, and never while that would lose or
 * interrupt something. Otherwise a quiet line offers the reload.
 *
 * The file is asked for past the browser's own cache, and the answer replaces
 * what is kept there. Files under /_next/static/ are served as immutable: were
 * a 404 ever kept that way, a reload alone would only bring it back.
 *
 * A window that was open before a release may ask for a file only the old build
 * had: that one never comes back. So once a file is not there, the build the
 * site serves now is asked for, and another one than this page's is reason
 * enough to load again.
 *
 * It is plain inline code in the root layout and needs neither React nor the
 * stylesheets: the missing file may be one of theirs. The running app says
 * what a reload would cost (components/use-app-update.ts), with the one rule
 * for all refreshes in app-update.ts.
 */

export interface PageGuard {
  /** Loading the page again now would lose or interrupt something. */
  keep: () => boolean;
  /** Somebody's words are on the page, not sent yet. */
  unsent: () => boolean;
  /** A change is on its way to the server, without an answer yet. */
  writing: () => boolean;
}

declare global {
  interface Window {
    klornPageGuard?: PageGuard;
  }
}

const WAIT_MS = 3_000;
/** How long one look for the lost files may take. */
const LOOK_MS = 10_000;
/** The same after a press on the button: somebody is waiting. */
const PRESS_MS = 3_000;
/** How long the site may take to say which build it serves. */
const BUILD_MS = 3_000;
/** Until when a page whose failed files cannot be told must have started. */
const START_MS = 10_000;
/** One entry for each build: two builds served in turn cannot make a loop. */
const RELOADED_KEY = "klorn.filesReloadedFor:";

const WORDS: Record<UiLocale, [missing: string, unsent: string, reload: string, writing: string]> =
  {
    en: [
      en["missingFiles.line"],
      en["appUpdate.typed"],
      en["missingFiles.reload"],
      en["write.waiting"],
    ],
    ko: [
      ko["missingFiles.line"],
      ko["appUpdate.typed"],
      ko["missingFiles.reload"],
      ko["write.waiting"],
    ],
    zh: [
      zh["missingFiles.line"],
      zh["appUpdate.typed"],
      zh["missingFiles.reload"],
      zh["write.waiting"],
    ],
  };

const SCRIPT = `(function () {
  var words = __WORDS__, build = __BUILD__, key = __KEY__, busy = false, line = null, lost = {};
  function ours(address) {
    try {
      var url = new URL(address, location.href);
      return url.origin === location.origin && /^\\/_next\\/static\\/.+\\.(js|css)$/.test(url.pathname);
    } catch (e) { return false; }
  }
  // Before the app runs, only what the page's own fields hold can be lost.
  function filled() {
    return [].some.call(document.querySelectorAll("input, textarea"), function (field) {
      return field.value !== field.defaultValue;
    });
  }
  function ask(what) {
    var guard = window.klornPageGuard;
    if (what === "writing") return guard ? guard.writing() : false;
    return guard ? guard[what]() : filled();
  }
  function reloadedBefore() {
    try { return sessionStorage.getItem(key) !== null; } catch (e) { return true; }
  }
  // Without storage nothing would stop a loop: then it never reloads alone.
  function remember() {
    try { sessionStorage.setItem(key, "1"); } catch (e) {}
    try { return sessionStorage.getItem(key) === "1"; } catch (e) { return false; }
  }
  // Asks for every lost file again; true once all of them are there.
  function look(limit) {
    var stop = new AbortController(), end = setTimeout(function () { stop.abort(); }, limit);
    return Promise.all(Object.keys(lost).map(function (address) {
      return fetch(address, { cache: "reload", signal: stop.signal })
        // To its end: only a whole answer replaces the kept one.
        .then(function (answer) { return answer.blob().then(function () { return answer.ok; }); })
        .catch(function () { return false; });
    })).then(function (there) {
      clearTimeout(end);
      return there.every(Boolean);
    });
  }
  // True once the site is known to serve another build than this page's.
  function released() {
    var stop = new AbortController(), end = setTimeout(function () { stop.abort(); }, __ASK__);
    return fetch("/build-mark.json", { cache: "no-store", signal: stop.signal })
      .then(function (answer) { return answer.ok ? answer.json() : {}; })
      .then(function (mark) {
        return build !== "" && typeof mark.build === "string" && mark.build !== "" && mark.build !== build;
      })
      .catch(function () { return false; })
      .finally(function () { clearTimeout(end); });
  }
  function again() {
    // Asked once more: somebody may have begun to write meanwhile.
    if (!ask("keep") && remember()) location.reload();
    else show();
  }
  function later(looks) {
    setTimeout(function () {
      if (navigator.onLine === false || ask("keep")) return show();
      look(__LOOK__).then(function (there) {
        if (there) return again();
        if (looks < 2) return show();
        return released().then(function (other) {
          if (other) again();
          else later(looks - 1);
        });
      });
    }, __WAIT__);
  }
  function missing(addresses) {
    addresses.forEach(function (address) { lost[address] = true; });
    if (busy) return;
    busy = true;
    if (reloadedBefore()) show();
    else later(2);
  }
  function show() {
    if (!document.body) return document.addEventListener("DOMContentLoaded", show, { once: true });
    if (line) return;
    var text = words.en, warned = false, pressed = false, waits = false;
    try { text = words[JSON.parse(localStorage.getItem("klorn-profile")).language] || text; } catch (e) {}
    var dark = document.documentElement.classList.contains("dark");
    var phone = matchMedia("(max-width: 599px)").matches;
    // Nothing runs, so most likely nothing is drawn: the line is all there is to see.
    var alone = !window.klornPageGuard;
    // With the other notices once the app runs (notice-stack.tsx), else on its own.
    function place() {
      var stack = alone ? null : document.getElementById("klorn-notices");
      if (stack ? line.parentNode === stack : line.isConnected) return;
      if (stack) line.style.position = "static";
      if (stack) line.style.maxWidth = "none";
      (stack || document.body).append(line);
    }
    line = document.createElement("div");
    line.id = "klorn-missing-files";
    line.style.cssText =
      "position:fixed;z-index:2147483000;display:flex;align-items:center;gap:12px;box-sizing:border-box;" +
      "padding:6px 6px 6px 16px;border-radius:12px;font:500 14px/20px var(--font-sans,system-ui,sans-serif);" +
      // Clear of a mail's Send button, which stands at the bottom right.
      (alone
        ? "left:50%;top:40%;width:max-content;max-width:calc(100vw - 32px);transform:translate(-50%,-50%);"
        : phone
        ? "left:8px;right:8px;top:calc(env(safe-area-inset-top) + 8px);"
        : "left:24px;bottom:24px;max-width:min(440px,calc(100vw - 48px));") +
      (dark
        ? "color:#f4f4f5;background:#1c1c1f;box-shadow:0 0 0 1px #3f3f46,0 8px 24px rgb(0 0 0/.5);"
        : "color:#18181b;background:#fff;box-shadow:0 0 0 1px #d4d4d8,0 8px 24px rgb(0 0 0/.16);");
    var says = document.createElement("p");
    says.setAttribute("role", "status");
    says.style.cssText = "flex:1 1 auto;margin:0;word-break:keep-all;overflow-wrap:anywhere";
    var button = document.createElement("button");
    button.type = "button";
    button.className = "focus-ring";
    button.textContent = text[2];
    button.style.cssText =
      "flex:none;min-height:44px;padding:0 16px;border:0;border-radius:8px;font:inherit;font-weight:600;" +
      "cursor:pointer;" +
      // The page's own main button stays the only blue one.
      (alone ? "color:#fff;background:#1d4fd7"
        : dark ? "color:#f4f4f5;background:#3f3f46" : "color:#18181b;background:#ececf0");
    button.onclick = function () {
      // A request without an answer is never cut off, and words that would be
      // lost are named first, as the update card does.
      if (!pressed && ask("writing")) {
        waits = true;
        says.textContent = text[3];
      } else if (!warned && ask("unsent")) {
        warned = true;
        says.textContent = text[1];
      } else if (!pressed) {
        pressed = true;
        button.setAttribute("aria-busy", "true");
        look(__PRESS__).then(function () {
          if (!ask("writing")) return location.reload();
          pressed = false;
          button.removeAttribute("aria-busy");
          button.click();
        });
      }
    };
    line.append(says, button);
    place();
    // Said once it is there, or a screen reader does not hear it.
    setTimeout(function () { says.textContent = text[0]; }, 50);
    // React may draw the whole body anew.
    setInterval(function () {
      place();
      if (waits && !ask("writing")) {
        waits = false;
        says.textContent = text[warned ? 1 : 0];
      }
    }, 1000);
  }
  // A file's own error does not bubble: it is only seen on its way down.
  addEventListener("error", function (event) {
    var file = event.target;
    var address = file instanceof HTMLScriptElement ? file.src
      : file instanceof HTMLLinkElement && file.relList.contains("stylesheet") ? file.href : "";
    if (address && ours(address)) missing([address]);
  }, true);
  // A style that failed before this ran and is not told of either, as in Safari,
  // leaves its link without a single rule. What cannot be read is not judged.
  function bare(link) {
    try { return ours(link.href) && !link.disabled && !(link.sheet && link.sheet.cssRules.length); }
    catch (e) { return false; }
  }
  addEventListener("load", function () {
    var styles = [].filter.call(document.querySelectorAll("link[rel~=stylesheet]"), bare);
    if (styles.length) missing(styles.map(function (link) { return link.href; }));
  });
  // The page's first files are asked for before this runs: some may have failed by now.
  var tells = window.PerformanceResourceTiming && "responseStatus" in PerformanceResourceTiming.prototype;
  if (tells) {
    var failed = performance.getEntriesByType("resource").filter(function (entry) {
      return entry.responseStatus >= 400 && ours(entry.name);
    });
    if (failed.length) missing(failed.map(function (entry) { return entry.name; }));
  } else addEventListener("load", function () {
    setTimeout(function () {
      if (window.klornPageGuard) return;
      // Which one failed is not told: all the page asked for.
      missing([].map.call(document.scripts, function (file) { return file.src; }).filter(ours));
    }, __START__);
  });
})()`;

/** The inline script for one build. "<" is escaped: no text can close the tag. */
export function missingFilesScript(
  build: string = process.env.NEXT_PUBLIC_WEB_BUILD ?? "",
): string {
  const literal = (value: unknown) => JSON.stringify(value).replace(/</g, "\\u003c");
  return SCRIPT.replace("__WORDS__", () => literal(WORDS))
    .replace("__BUILD__", () => literal(build))
    .replace("__KEY__", () => literal(RELOADED_KEY + build))
    .replace("__ASK__", String(BUILD_MS))
    .replace("__WAIT__", String(WAIT_MS))
    .replace("__LOOK__", String(LOOK_MS))
    .replace("__PRESS__", String(PRESS_MS))
    .replace("__START__", String(START_MS));
}
