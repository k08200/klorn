(() => {
  const R = ["/today","/mail","MAIL","/mail/subscriptions","/calendar","/calendar/evt-investor","NEWEVENT","/files","/files/drv-budget","/assistant/chat","/assistant/approvals","/assistant/activity","/accounts","/settings","/settings/notifications","/settings/plans","/settings/delete-account","COMPOSE"];
  const P = () => window.Capacitor.Plugins.Preferences;
  const go = (u) => { history.pushState({}, "", u); dispatchEvent(new PopStateEvent("popstate", { state: {} })); };
  const note = (t) => { let e = document.getElementById("drv"); if (!e) { e = document.createElement("div"); e.id = "drv"; e.style.cssText = "position:fixed;left:0;top:0;z-index:99999;font:9px monospace;background:#ff0;color:#000;pointer-events:none"; document.documentElement.append(e); } e.textContent = t; };
  addEventListener("error", (e) => note("ERR " + e.message));
  setTimeout(async () => {
    const { value } = await P().get({ key: "klorn.appLock" });
    if (value !== "off") { await P().set({ key: "klorn.appLock", value: "off" }); note("lock off"); return; }
    let i = 0;
    const step = () => {
      const u = R[i++]; if (!u) return;
      if (u === "MAIL") document.querySelector("a.mail-row")?.click();
      else if (u === "NEWEVENT") { go("/calendar"); setTimeout(() => [...document.querySelectorAll("button")].find((b) => /새 일정|New event/.test(b.getAttribute("aria-label") || b.textContent))?.click(), 900); }
      else if (u === "COMPOSE") { go("/mail"); setTimeout(() => { document.querySelector(".compose-fab")?.click(); setTimeout(() => document.querySelector("textarea")?.focus(), 900); }, 900); }
      else go(u);
      setTimeout(() => note(i + " " + u + " ov" + (document.scrollingElement.scrollWidth - innerWidth) + " " + innerWidth + "x" + innerHeight), 1200);
      setTimeout(step, 5000);
    };
    step();
  }, 5000);
})();
