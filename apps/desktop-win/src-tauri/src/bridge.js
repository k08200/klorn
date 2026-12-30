(function (C) {
  // Klorn for Windows — the shell ↔ web bridge (src/bridge.rs explains it).
  // Injected before the page's own scripts into every Klorn window and called
  // with that window's config. Self-contained: it runs before any bundle.
  // The pure helpers are exposed as `__klornShell.pure` so the api vitest
  // suite pins this exact file (packages/api/src/__tests__/win-shell-bridge.test.ts).
  "use strict";
  if (!C || typeof window === "undefined" || window.__klornShell) return;

  var TOKEN_KEYS = ["klorn-token", "eve-token"];
  var TRAY_POLL_MS = 60000;
  /** A meeting toast's Join picks a meeting under way or starting within this. */
  var JOIN_WINDOW_MS = 15 * 60 * 1000;
  /** A toast waits this long for the hosts its Enter button needs. */
  var ENTER_SITES_MS = 1500;
  /** The same question after a click on it. */
  var ENTER_CLICK_MS = 5000;
  var MAIL_PATH = /^\/email\/([A-Za-z0-9_-]{1,64})$/;
  /** The web app's Quick Ask preference (settings/_sections/v3/app-prefs.ts). */
  var QUICK_ASK_KEY = "klorn.quickAsk.enabled";
  var QUICK_ASK_EVENT = "klorn:quick-ask-pref";

  // ---- pure helpers ------------------------------------------------------

  /** The tray's state from the two API answers (either may be null). */
  function trayPayload(needsYou, next, formatTime) {
    var n = needsYou && needsYou.needsYouCount;
    var count = typeof n === "number" && n >= 0 && Math.floor(n) === n ? n : null;
    var raw = next && Array.isArray(next.events) ? next.events : [];
    var events = [];
    for (var i = 0; i < raw.length && events.length < 2; i++) {
      var e = raw[i];
      if (!e || typeof e.title !== "string" || typeof e.startTime !== "string") continue;
      events.push({
        title: e.title,
        when: e.inProgress ? "" : formatTime(e.startTime),
        inProgress: e.inProgress === true,
        joinUrl: typeof e.joinUrl === "string" ? e.joinUrl : null,
      });
    }
    return { count: count, events: events };
  }

  /** The meeting a toast's Join opens: one with a checked join link that is
   *  under way, or starts within JOIN_WINDOW_MS. */
  function pickJoin(next, nowMs) {
    var raw = next && Array.isArray(next.events) ? next.events : [];
    for (var i = 0; i < raw.length; i++) {
      var e = raw[i];
      if (!e || typeof e.joinUrl !== "string") continue;
      var start = Date.parse(e.startTime);
      var end = Date.parse(e.endTime);
      if (e.inProgress === true && !(end <= nowMs)) return e;
      if (start - nowMs <= JOIN_WINDOW_MS && !(end <= nowMs)) return e;
    }
    return null;
  }

  /** The mail id of a reader path, or null. */
  function popoutTarget(pathname) {
    var m = MAIL_PATH.exec(pathname || "");
    return m ? m[1] : null;
  }

  /** Ctrl+O and nothing else (platform-design-system.md §6.1 reader.popout). */
  function isPopoutKey(e) {
    return (
      !!e &&
      (e.key === "o" || e.key === "O") &&
      e.ctrlKey === true &&
      !e.altKey &&
      !e.shiftKey &&
      !e.metaKey
    );
  }

  /** The custom title bar's CSS. Surfaces are the Mica fallbacks (#F3F3F3 /
   *  #202020); every text and focus colour on them is WCAG AA. */
  function titlebarCss(t) {
    var h = t.height + "px";
    var w = t.captionWidth + "px";
    var root = ":root[data-win-chrome=custom]";
    return [
      root + "{--klorn-titlebar-h:" + h + "}",
      // The page scrolls inside the body, not the window: a window scrollbar
      // would run beside the bar and push its buttons out from under the
      // native overlay (chrome.rs).
      root + "{overflow:hidden!important}",
      root + " body{margin-top:var(--klorn-titlebar-h)!important;height:calc(100dvh - var(--klorn-titlebar-h));overflow-y:auto}",
      root + " .h-dvh," + root + " .h-screen{height:calc(100dvh - var(--klorn-titlebar-h))!important}",
      root + " .min-h-dvh," + root + " .min-h-screen{min-height:calc(100dvh - var(--klorn-titlebar-h))!important}",
      "#klorn-titlebar{position:fixed;top:0;left:0;right:0;height:" + h +
        ";z-index:2147483000;display:flex;align-items:center;gap:8px;padding-left:12px;box-sizing:border-box;" +
        "background:" + t.light + ";color:#1A1A1A;font:400 12px/16px 'Segoe UI Variable Text','Segoe UI',system-ui,sans-serif;" +
        "user-select:none;-webkit-user-select:none}",
      ":root.dark #klorn-titlebar{background:" + t.dark + ";color:#FFFFFF}",
      "#klorn-titlebar[data-active=false]{color:#616161}",
      ":root.dark #klorn-titlebar[data-active=false]{color:#ABABAB}",
      "#klorn-titlebar .kt-mark{width:16px;height:16px;flex:none}",
      "#klorn-titlebar .kt-name{flex:none}",
      "#klorn-titlebar .kt-drag{flex:1;align-self:stretch}",
      "#klorn-titlebar .kt-search,#klorn-titlebar .kt-cap{font:inherit;color:inherit;background:transparent;border:0;margin:0;padding:0;cursor:default}",
      "#klorn-titlebar .kt-search{height:44px;flex:0 1 min(360px,40vw);min-width:0;display:flex;align-items:center;padding:0 4px}",
      "#klorn-titlebar .kt-pill{flex:1;min-width:0;white-space:nowrap;overflow:hidden;display:flex;align-items:center;justify-content:space-between;gap:12px;height:32px;padding:0 10px;border-radius:4px;" +
        "background:rgba(0,0,0,.05);border:1px solid rgba(0,0,0,.14);color:#5D5D5D}",
      ":root.dark #klorn-titlebar .kt-pill{background:rgba(255,255,255,.06);border-color:rgba(255,255,255,.16);color:#C5C5C5}",
      "#klorn-titlebar kbd{font:inherit}",
      "#klorn-titlebar .kt-slot{display:flex;align-items:center;flex:none;padding:0 8px}",
      "#klorn-titlebar .kt-caps{display:flex;align-self:stretch;flex:none}",
      "#klorn-titlebar .kt-cap{width:" + w + ";height:" + h + ";display:flex;align-items:center;justify-content:center}",
      "#klorn-titlebar .kt-cap:hover,#klorn-titlebar .kt-cap.kt-hover{background:rgba(0,0,0,.06)}",
      ":root.dark #klorn-titlebar .kt-cap:hover,:root.dark #klorn-titlebar .kt-cap.kt-hover{background:rgba(255,255,255,.08)}",
      "#klorn-titlebar .kt-close:hover{background:#C42B1C!important;color:#FFFFFF}",
      "#klorn-titlebar button:focus-visible{outline:2px solid #005FB8;outline-offset:-2px}",
      ":root.dark #klorn-titlebar button:focus-visible{outline-color:#60CDFF}",
      "@media (prefers-reduced-motion:no-preference){#klorn-titlebar .kt-cap{transition:background-color .1s}}",
      "@media (forced-colors:active){#klorn-titlebar{background:Canvas;color:CanvasText;border-bottom:1px solid CanvasText}" +
        "#klorn-titlebar .kt-pill{border-color:ButtonText;color:ButtonText}" +
        "#klorn-titlebar .kt-cap:hover,#klorn-titlebar .kt-cap.kt-hover,#klorn-titlebar .kt-close:hover{background:Highlight!important;color:HighlightText;forced-color-adjust:none}" +
        "#klorn-titlebar button:focus-visible{outline-color:Highlight}}",
    ].join("\n");
  }

  // ---- plumbing ----------------------------------------------------------

  function onApp() {
    try {
      return window.location.origin === C.appOrigin;
    } catch (_) {
      return false;
    }
  }

  // Only on the web app: on any other page (an error page, another site) the
  // shell refuses the bar's buttons, and the window has Windows' bar (bar.rs).
  function ownBarHere() {
    return C.role === "main" && C.chrome === "custom" && onApp();
  }

  function ipc(cmd, args) {
    var internals = window.__TAURI_INTERNALS__;
    if (!internals || typeof internals.invoke !== "function") {
      return Promise.reject(new Error("no shell IPC"));
    }
    return internals.invoke(cmd, args || {});
  }

  function token() {
    try {
      for (var i = 0; i < TOKEN_KEYS.length; i++) {
        var t = window.localStorage.getItem(TOKEN_KEYS[i]);
        if (t) return t;
      }
    } catch (_) {
      // Storage blocked: no session for the bridge.
    }
    return null;
  }

  function api(path, method, body) {
    var t = token();
    if (!onApp() || !t) return Promise.reject(new Error("signed out"));
    return fetch(C.apiOrigin + path, {
      method: method || "GET",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + t },
      body: body === undefined ? undefined : JSON.stringify(body),
    }).then(function (res) {
      if (!res.ok) throw new Error("API " + res.status);
      return res.status === 204 ? null : res.json();
    });
  }

  function dispatch(name, detail) {
    window.dispatchEvent(new CustomEvent("klorn-shell:" + name, { detail: detail }));
  }

  function on(name, fn) {
    var handler = function (event) {
      fn(event.detail);
    };
    window.addEventListener("klorn-shell:" + name, handler);
    return function () {
      window.removeEventListener("klorn-shell:" + name, handler);
    };
  }

  function stamp() {
    var el = document.documentElement;
    if (!el) return false;
    el.setAttribute("data-shell", "tauri");
    el.setAttribute("data-os", "win");
    el.setAttribute("data-win-role", C.role);
    if (ownBarHere()) el.setAttribute("data-win-chrome", "custom");
    return true;
  }

  function whenDocument(fn) {
    if (document.documentElement) return fn();
    var mo = new MutationObserver(function () {
      if (document.documentElement) {
        mo.disconnect();
        fn();
      }
    });
    mo.observe(document, { childList: true });
  }

  function whenBody(fn) {
    if (document.body) return fn();
    document.addEventListener("DOMContentLoaded", fn, { once: true });
  }

  // ---- tray feed (main window) ---------------------------------------------

  var lastTray = null;

  function formatTime(timeZone) {
    return function (iso) {
      var d = new Date(iso);
      if (Number.isNaN(d.getTime())) return "";
      try {
        return new Intl.DateTimeFormat(undefined, {
          hour: "numeric",
          minute: "2-digit",
          timeZone: timeZone || undefined,
        }).format(d);
      } catch (_) {
        return new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(d);
      }
    };
  }

  function sendTray(payload) {
    var key = JSON.stringify(payload);
    if (key === lastTray) return;
    lastTray = key;
    ipc("set_tray_state", { state: payload }).catch(function () {
      lastTray = null;
    });
  }

  function refreshTray() {
    if (C.role !== "main" || !onApp()) return;
    if (!token()) {
      sendTray({ count: null, events: [] });
      return;
    }
    var none = function () {
      return null;
    };
    Promise.all([
      api("/api/today/needs-you").catch(none),
      C.trayUpNext ? api("/api/calendar/next").catch(none) : Promise.resolve(null),
    ]).then(function (r) {
      sendTray(trayPayload(r[0], r[1], formatTime(r[1] && r[1].timeZone)));
    });
  }

  // ---- toast actions (W-4) -------------------------------------------------

  function report(act, ok, receipt, open) {
    return ipc("toast_action_result", { act: act, ok: ok, receipt: receipt, open: open || null }).catch(
      function () {},
    );
  }

  function toastAction(act, receipt, open) {
    if (act === "done" || act === "later") {
      var id = encodeURIComponent(receipt);
      return api("/api/notification-actions/token", "POST", { notificationId: receipt })
        .then(function (grant) {
          return api("/api/notification-actions/" + id + "/" + act, "POST", { token: grant.token });
        })
        .then(
          function () {
            refreshTray();
            return report(act, true, receipt, open);
          },
          function () {
            return report(act, false, receipt, open);
          },
        );
    }
    if (act === "copy") {
      var mail = MAIL_PATH.exec(open || "");
      if (!mail) return report("copy", false, receipt, open);
      // Which button was used, for the delivery record; losing it costs nothing.
      api("/api/notifications/desktop/receipts", "POST", {
        app: "windows",
        event: "actioned",
        kind: "notification",
        id: receipt,
        action: "copy",
      }).catch(function () {});
      return api("/api/notifications/desktop-verification-codes/" + mail[1], "POST", {})
        .then(function (reply) {
          return ipc("copy_code", { code: reply.code });
        })
        .then(
          function () {
            return report("copy", true, receipt, open);
          },
          function () {
            // Gone (404), offline or a busy clipboard: the notice opens the mail.
            return report("copy", false, receipt, open);
          },
        );
    }
    if (act === "enter") {
      // Asked again on every click: closing CODE_ENTER, a newer code or no
      // connection stops a toast already shown. null: the shell types nothing.
      var where = MAIL_PATH.exec(open || "");
      if (!where) return report("enter", false, receipt, open);
      return enterSites(where[1], ENTER_CLICK_MS)
        .then(function (sites) {
          return ipc("enter_code", { receipt: receipt, sites: sites });
        })
        .catch(function () {
          return report("enter", false, receipt, open);
        });
    }
    if (act === "enter-code") {
      // The shell asked for it after its own checks (enter.rs) and says itself
      // where the code went; only a code that cannot be read is reported here.
      var from = MAIL_PATH.exec(open || "");
      if (!from) return report("enter", false, receipt, open);
      return api("/api/notifications/desktop-verification-codes/" + from[1], "POST", {})
        .then(function (reply) {
          return ipc("enter_code", { receipt: receipt, code: reply.code });
        })
        .catch(function () {
          return report("enter", false, receipt, open);
        });
    }
    if (act === "mismatch") {
      // Enter refused another site: a count, with no name in it.
      return api("/api/notifications/desktop-verification-codes/enter-mismatch", "POST", {}).catch(
        function () {},
      );
    }
    if (act === "join") {
      return api("/api/calendar/next")
        .then(function (next) {
          var meeting = pickJoin(next, Date.now());
          if (!meeting) throw new Error("no meeting to join");
          return ipc("plugin:opener|open_url", { url: meeting.joinUrl });
        })
        .then(
          function () {
            return report("join", true, receipt, null);
          },
          function () {
            return report("join", false, receipt, null);
          },
        );
    }
    return Promise.resolve();
  }

  /** Where a mail's sign-in code may be typed, `{ sender, hosts }` (contract
   *  CodeEnterResponse), or null: the toast then offers Copy code alone. */
  function enterSites(mailId, limit) {
    var late = new Promise(function (resolve) {
      setTimeout(resolve, limit || ENTER_SITES_MS, null);
    });
    var asked = api(
      "/api/notifications/desktop-verification-codes/" + encodeURIComponent(mailId) + "/enter",
    ).then(
      function (reply) {
        return reply && Array.isArray(reply.hosts)
          ? { sender: reply.sender || null, hosts: reply.hosts }
          : null;
      },
      function () {
        return null;
      },
    );
    return Promise.race([asked, late]);
  }

  // ---- custom title bar (W-2, main window, windowChrome = custom) ----------

  var SVG_NS = "http://www.w3.org/2000/svg";
  var ICONS = {
    minimize: "M1 5.5h9",
    maximize: "M1.5 1.5h8v8h-8z",
    restore: "M3.5 1.5h6v6M1.5 3.5h6v6h-6z",
    close: "M1.5 1.5l8 8M9.5 1.5l-8 8",
  };

  function icon(name) {
    var svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("width", "11");
    svg.setAttribute("height", "11");
    svg.setAttribute("viewBox", "0 0 11 11");
    svg.setAttribute("aria-hidden", "true");
    var path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", ICONS[name]);
    path.setAttribute("fill", "none");
    path.setAttribute("stroke", "currentColor");
    path.setAttribute("stroke-width", "1");
    svg.appendChild(path);
    return svg;
  }

  function el(tag, cls, attrs) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    for (var k in attrs || {}) node.setAttribute(k, attrs[k]);
    return node;
  }

  function openPalette() {
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "k", code: "KeyK", ctrlKey: true, bubbles: true, cancelable: true }),
    );
  }

  function mountTitlebar() {
    var t = C.titlebar;
    var style = el("style", "", { id: "klorn-titlebar-style" });
    style.textContent = titlebarCss(t);
    (document.head || document.documentElement).appendChild(style);

    whenBody(function () {
      if (document.getElementById("klorn-titlebar")) return;
      var bar = el("div", "", {
        id: "klorn-titlebar",
        role: "group",
        "aria-label": t.label,
        "data-tauri-drag-region": "",
        "data-active": "true",
      });
      var mark = el("img", "kt-mark", { src: "/brand/mark.svg?v=matte2", alt: "", "data-tauri-drag-region": "" });
      var name = el("span", "kt-name", { "data-tauri-drag-region": "" });
      name.textContent = "Klorn";
      var dragL = el("div", "kt-drag", { "data-tauri-drag-region": "" });
      var search = el("button", "kt-search", { type: "button", "aria-keyshortcuts": "Control+K" });
      var pill = el("span", "kt-pill");
      var label = el("span");
      label.textContent = t.search;
      var kbd = el("kbd");
      kbd.textContent = "Ctrl+K";
      pill.appendChild(label);
      pill.appendChild(kbd);
      search.appendChild(pill);
      search.addEventListener("click", openPalette);
      var dragR = el("div", "kt-drag", { "data-tauri-drag-region": "" });
      // The web app puts its notification bell here (sidebar-v3.tsx).
      var slot = el("div", "kt-slot", { id: "klorn-titlebar-slot" });
      var caps = el("div", "kt-caps");
      var min = el("button", "kt-cap kt-min", { type: "button", "aria-label": t.minimize });
      min.appendChild(icon("minimize"));
      var max = el("button", "kt-cap kt-max", { type: "button", "aria-label": t.maximize });
      max.appendChild(icon("maximize"));
      var close = el("button", "kt-cap kt-close", { type: "button", "aria-label": t.close });
      close.appendChild(icon("close"));
      // Mouse clicks on maximize land on the shell's native overlay
      // (chrome.rs); a keyboard press still reaches this button.
      min.addEventListener("click", function () {
        ipc("chrome_control", { action: "minimize" }).catch(function () {});
      });
      max.addEventListener("click", function () {
        ipc("chrome_control", { action: "toggleMaximize" }).catch(function () {});
      });
      close.addEventListener("click", function () {
        ipc("chrome_control", { action: "close" }).catch(function () {});
      });
      caps.appendChild(min);
      caps.appendChild(max);
      caps.appendChild(close);
      [mark, name, dragL, search, dragR, slot, caps].forEach(function (n) {
        bar.appendChild(n);
      });
      document.body.appendChild(bar);

      on("caption-max-hover", function (hover) {
        max.classList.toggle("kt-hover", hover === true);
      });
      function showMaximized(maximized) {
        max.setAttribute("aria-label", maximized ? t.restore : t.maximize);
        max.replaceChildren(icon(maximized ? "restore" : "maximize"));
      }
      on("window-state", function (state) {
        showMaximized(!!(state && state.maximized));
      });
      // The shell takes Windows' title bar away only now, and says how the
      // window stands: a page loaded into a maximized one gets no event.
      ipc("chrome_control", { action: "barShown" })
        .then(function (maximized) {
          showMaximized(maximized === true);
        })
        .catch(function () {});
      window.addEventListener("focus", function () {
        bar.setAttribute("data-active", "true");
      });
      window.addEventListener("blur", function () {
        bar.setAttribute("data-active", "false");
      });
    });
  }

  // ---- the public object -----------------------------------------------------

  var shell = Object.freeze({
    version: C.version,
    os: "win",
    role: C.role,
    /** Settings may offer Klorn's own title bar (Windows 11). */
    ownBar: C.ownBar === true,
    /** True once the page has a session the bridge can act with. */
    ready: function () {
      return onApp() && !!token();
    },
    dispatch: dispatch,
    on: on,
    getSettings: function () {
      return ipc("get_shell_settings");
    },
    setSettings: function (patch) {
      return ipc("set_shell_settings", { patch: patch });
    },
    openPopout: function (id) {
      return ipc("open_popout", { kind: "mail", id: id });
    },
    quickHide: function () {
      return ipc("quick_hide");
    },
    quickHandoff: function (conversationId) {
      return ipc("quick_handoff", { conversation: conversationId || null });
    },
    toastAction: toastAction,
    enterSites: enterSites,
    toastActionFailed: function (act, receipt, open) {
      return report(act === "enter-code" ? "enter" : act, false, receipt, open);
    },
    refreshTray: refreshTray,
    pure: Object.freeze({
      trayPayload: trayPayload,
      pickJoin: pickJoin,
      popoutTarget: popoutTarget,
      isPopoutKey: isPopoutKey,
      titlebarCss: titlebarCss,
    }),
  });
  Object.defineProperty(window, "__klornShell", {
    value: shell,
    writable: false,
    configurable: false,
    enumerable: false,
  });

  whenDocument(function () {
    stamp();
    if (ownBarHere()) mountTitlebar();
  });

  if (C.role === "main") {
    // Ctrl+O opens the mail on screen in its own window (W-5).
    window.addEventListener(
      "keydown",
      function (e) {
        if (e.defaultPrevented || !isPopoutKey(e)) return;
        var id = popoutTarget(window.location.pathname);
        if (!id) return;
        e.preventDefault();
        ipc("open_popout", { kind: "mail", id: id }).catch(function () {});
      },
      true,
    );
    // Settings → Desktop's Quick Ask switch (web app-prefs.ts) keeps the
    // choice in localStorage and announces it; the shell owns the shortcut.
    // The stored choice is applied once per load, so a choice made while the
    // shell was not listening still wins; the tray's check item writes the
    // same key back (settings.rs), so the two never disagree for long.
    var quickAskPref = function (enabled) {
      ipc("set_shell_settings", { patch: { quickAskEnabled: enabled } }).catch(function () {});
    };
    window.addEventListener(QUICK_ASK_EVENT, function (e) {
      var d = e && e.detail;
      if (d && typeof d.enabled === "boolean") quickAskPref(d.enabled);
    });
    whenDocument(function () {
      if (!onApp()) return;
      var stored = null;
      try {
        stored = window.localStorage.getItem(QUICK_ASK_KEY);
      } catch (err) {
        stored = null;
      }
      if (stored === "0" || stored === "1") quickAskPref(stored === "1");
    });
    window.addEventListener("focus", refreshTray);
    window.addEventListener("online", refreshTray);
    window.addEventListener("load", function () {
      setTimeout(refreshTray, 3000);
    });
    setInterval(refreshTray, TRAY_POLL_MS);
  }
})
