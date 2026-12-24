(() => {
  const R = ["/today","/mail","/mail/subscriptions","/calendar","/calendar/evt-investor","/files","/files/drv-budget","/assistant/chat","/assistant/approvals","/assistant/activity","/accounts","/settings","/settings/notifications","/settings/plans","/settings/delete-account"];
  const i = Number(sessionStorage.getItem("drv") ?? "0");
  if (i < R.length) setTimeout(() => { sessionStorage.setItem("drv", String(i + 1)); location.href = R[i]; }, i === 0 ? 9000 : 6000);
})();
