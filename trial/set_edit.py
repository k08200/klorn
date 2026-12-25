"""set_edit.py <api.env> <settings.txt> check|on : writes the listed switches into api.env (replaces the line, or adds it at the end).
Only names and values from the list below. Prints verdicts, never a value of api.env. Exit 1 = file untouched."""
import re, sys
F = "82e753f2-3e5e-4b73-8473-2a6e7c649a3f"; p, want, do = sys.argv[1:4]
OK = {k: "cohort" for k in ("WEB_FORWARD_ENABLED", "MAIL_SPAM_ACTIONS_ENABLED", "QUOTE_REQUEST_MODEL_READ_ENABLED", "CUSTOMER_REPLY_CLOSED_LOG_ENABLED")}
OK["JUDGE_V3_POLICY_VERSION"] = r"v3\.\d"
OFF = ("JUDGE_V3_POLICY", "SENDER_BLOCK_ENABLED", "JUDGE_ESCALATION_MODEL", "CODE_ENTER", "CODE_MAIL_RING_ENABLED", "CODE_ENTER_MAC")
stop = lambda m: sys.exit("STOP, nothing changed: " + m)
def read(t):
    r = {}
    for l in t.splitlines():
        k, e, v = l.partition("="); k = k.strip()
        if e and not k.startswith("#"): r.setdefault(k, []).append(v.strip().strip("\"'"))
    return r
W = {k: v[0] for k, v in read(open(want, encoding="utf-8").read()).items() if len(v) == 1 or stop(k + " is in the list twice")}
W or stop("the list is empty")
for k, v in W.items(): k in OK and re.fullmatch(OK[k], v) or stop(k + " is not allowed, or not with this value")
s = open(p, encoding="utf-8", newline="").read(); r = read(s)
s.endswith("\n") and "\r" not in s or stop("line ends of the file")
do in ("check", "on") or stop("check or on")
for k in OFF: r.get(k, [""])[-1].lower() in ("", "false", "off", "0", "no") or stop(k + " is on or set")
{i for i in re.split(r"[\s,]+", r.get("ROLLOUT_COHORT_USER_IDS", [""])[-1]) if i} == {F} or stop("the rollout list is not the founder alone")
for k in [*W, "ROLLOUT_COHORT_USER_IDS"]: len(r.get(k, [])) < 2 or stop(k + " is in the file twice")
for k, v in W.items():
    s, n = re.subn(rf"(?m)^[ \t]*{k}[ \t]*=.*$", f"{k}={v}", s)
    if not n: s += f"{k}={v}\n"
    print(("replaced " if n else "added ") + k + "=" + v)
if do == "on": open(p, "w", encoding="utf-8", newline="").write(s); print("ok: written")
else: print("ok: checked, nothing written")
