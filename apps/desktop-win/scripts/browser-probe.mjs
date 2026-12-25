import { execFileSync, spawn } from "node:child_process";
import { createServer } from "node:http";
import { existsSync } from "node:fs";
let asked = [];
createServer((q, r) => { asked.push(`${q.headers.host}${q.url}`); r.setHeader("content-type", "text/html"); r.end("<title>CODEPAGE-p1-</title>ok"); }).listen(8090);
const EXES = ["C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"];
const RULES = "--host-resolver-rules=MAP *:80 127.0.0.1:8090, MAP *:443 127.0.0.1:8443";
const BASE = ["--no-first-run", "--no-default-browser-check", "--new-window"];
let n = 0;
for (const exe of EXES) for (const [name, args, url] of [
  ["plain", BASE, "http://localhost:8090/?n=p1"],
  ["rules", [...BASE, RULES], "http://localhost/?n=p1"],
  ["rules, other host", [...BASE, RULES], "http://login.shop.test/?n=p1"],
  ["all", [...BASE, "--ignore-certificate-errors", "--window-size=900,700", RULES], "http://localhost/?n=p1"],
]) {
  asked = [];
  if (!existsSync(exe)) { console.log(`note ${exe} is not here`); continue; }
  spawn(exe, [`--user-data-dir=${process.env.RUNNER_TEMP}\\probe-${++n}`, ...args, url], { detached: true, stdio: ["ignore", "pipe", "pipe"] }).on("exit", (c) => console.log(`note ended ${c}`)).stderr.on("data", (d) => console.log(`note says ${String(d).slice(0, 300).replace(/\s+/g, " ")}`));
  await new Promise((d) => setTimeout(d, 9000));
  const said = execFileSync("pwsh", ["-NoProfile", "-Command", "Get-Process chrome,msedge -ErrorAction SilentlyContinue | ForEach-Object { \"$($_.Name) '$($_.MainWindowTitle)'\" } | Select-Object -Unique; exit 0"], { encoding: "utf8" });
  console.log(`note ${exe.split("/").pop()} ${name}: asked [${asked.join(" ")}] windows [${said.trim().replace(/\s+/g, " ")}]`);
  try { execFileSync("taskkill", ["/F", "/T", "/IM", exe.split("/").pop()], { stdio: "ignore" }); } catch {}
  await new Promise((d) => setTimeout(d, 1500));
}
process.exit(0);
