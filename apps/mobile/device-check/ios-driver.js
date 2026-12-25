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
  if (S.show) at(9000, () => document.querySelector(".creplies")?.scrollIntoView({ block: S.show }));
})();
