(() => {
  const S = window.__STATE; if (!S) return;
  sessionStorage.setItem("klorn-mock-scenario", S.scenario);
  if (S.lang === "en") sessionStorage.setItem("klorn-mock-content", "en");
  if (S.act === "lockoff") { const t = setInterval(() => { const P = window.Capacitor?.Plugins?.Preferences; if (!P) return; clearInterval(t); P.set({ key: "klorn.appLock", value: "off" }); P.set({ key: "klorn-push-primed", value: "1" }); }, 300); return; }
  const click = (q) => document.querySelector(q)?.click();
  const at = (t, f) => setTimeout(f, t);
  if (S.act === "done" || S.act === "undone") at(8000, () => click(".creply__done button"));
  if (S.act === "undone") at(10500, () => click(".creplies__notice button"));
  if (S.act === "goOffline") at(7000, () => { sessionStorage.setItem("klorn-mock-scenario", "offline"); click(".creply__done button"); });
  const wait = (q, f, n = 60) => { const e = typeof q === "string" ? document.querySelector(q) : q(); if (e) f(e); else if (n) setTimeout(() => wait(q, f, n - 1), 200); };
  const put = (e, v) => { Object.getOwnPropertyDescriptor(e.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, "value").set.call(e, v); e.dispatchEvent(new Event("input", { bubbles: true })); };
  if (S.act?.startsWith("held")) at(3000, () => wait('.tabbar a[href="/mail"]', (a) => { a.click();
    wait(".compose-fab", (fab) => { fab.click(); wait(() => document.querySelector(".composer__body"), (body) => {
      const inputs = [...body.closest("[role=dialog]").querySelectorAll("input:not([type=file])")];
      put(inputs[0], "haeun@hanbit.example"); put(inputs[1], S.lang === "en" ? "Meeting notes" : "회의록"); put(body, S.lang === "en" ? "Here they are." : "공유드려요.");
      at(600, () => { click(".sheet-head-btn--primary"); wait(() => document.querySelector(".send-review") && document.querySelector(".sheet-cta"), (b) => at(700, () => { b.click();
        if (S.act !== "held") wait(".send-review__ok--held", () => at(700, () => click(".sheet-cta--quiet"))); })); });
    }); }); }));
  if (S.act === "scroll") at(8000, () => { for (const e of document.querySelectorAll(".shell__content *")) if (/auto|scroll/.test(getComputedStyle(e).overflowY)) e.scrollTop = 130; });
  if (S.act === "settings") at(3000, () => { history.pushState(null, "", "/settings"); dispatchEvent(new PopStateEvent("popstate")); at(3500, () => { for (const e of document.querySelectorAll(".shell__content *")) if (/auto|scroll/.test(getComputedStyle(e).overflowY)) e.scrollTop = 130; }); });
  if (S.show) at(9000, () => document.querySelector(".creplies")?.scrollIntoView({ block: S.show }));
})();
