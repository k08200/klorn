"""Runs the real step scripts of both backup workflows against a stand-in bucket.

The stand-in stores, lists and returns files, refuses a wrong checksum and never
overwrites. No network, no secret. It does not prove how Oracle itself answers.

    python deploy/backup/test_workflows.py     (needs bash, curl and openssl)
"""

import base64
import hashlib
import http.server
import json
import os
import subprocess
import sys
import tempfile
import threading
import urllib.parse
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
BACKUP = ROOT / ".github/workflows/db-backup.yml"
COPY = ROOT / "deploy/backup/second-copy.yml"

bucket = {}
damage_downloads = False


def md5(data):
    return base64.b64encode(hashlib.md5(data).digest()).decode()


class Bucket(http.server.BaseHTTPRequestHandler):
    """/p/write/.../o/<name> can only store, /p/read/.../o/ can only list and read."""

    def log_message(self, *args):
        pass

    def answer(self, code, body=b""):
        self.send_response(code)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_PUT(self):
        body = self.rfile.read(int(self.headers["Content-Length"]))
        name = self.path.rsplit("/o/", 1)[1]
        if not self.path.startswith("/p/write/"):
            return self.answer(404)
        if self.headers["Content-MD5"] != md5(body):
            return self.answer(400)
        if name in bucket and self.headers["If-None-Match"] == "*":
            return self.answer(412)
        bucket[name] = body
        self.answer(200)

    def do_GET(self):
        if not self.path.startswith("/p/read/"):
            return self.answer(404)
        url = urllib.parse.urlsplit(self.path)
        name = url.path.rsplit("/o/", 1)[1]
        if name:
            if name not in bucket:
                return self.answer(404)
            return self.answer(200, bucket[name][:-1] if damage_downloads else bucket[name])
        query = dict(urllib.parse.parse_qsl(url.query))
        names = sorted(n for n in bucket if n.startswith(query["prefix"]) and n >= query["start"])
        rows = [{"name": n, "size": len(bucket[n]), "md5": md5(bucket[n])} for n in names]
        self.answer(200, json.dumps({"objects": rows}).encode())


def step_script(workflow, step):
    text = workflow.read_text(encoding="utf-8")
    text = text[text.index("- name: " + step) :]
    text = "\n".join(text.split("\n      - ")[:1])
    lines = []
    for line in text[text.index("run: |") :].split("\n")[1:]:
        if line.strip() and not line.startswith(" " * 10):
            break
        lines.append(line[10:])
    # The stand-in has no TLS; everything else runs as written.
    return "\n".join(lines).replace("https://*/o/)", "http://*/o/)")


def run(workflow, step, cwd, **env):
    script = step_script(workflow, step)
    if os.name == "nt":  # Windows' Python ends printed lines with \r\n
        script = "python3() { python \"$@\" | tr -d '\\r'; }\n" + script
    (Path(cwd) / "env").touch()
    done = subprocess.run(
        ["bash", "-eo", "pipefail", "-c", script],
        cwd=cwd,
        env={**os.environ, "GITHUB_ENV": "env", **env},
        capture_output=True,
        encoding="utf-8",
        errors="replace",
    )
    return done.returncode, (done.stdout + done.stderr).strip()


failures = 0


def check(label, result, passes, text):
    global failures
    code, output = result
    good = (code == 0) == passes and text in output
    failures += not good
    print("ok  " if good else "FAIL", label, "->", code, output[-110:].replace("\n", " | "))


server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Bucket)
threading.Thread(target=server.serve_forever, daemon=True).start()
BASE = f"http://127.0.0.1:{server.server_port}"
WRITE, READ = BASE + "/p/write/n/x/b/y/o/", BASE + "/p/read/n/x/b/y/o/"
now = datetime.now(timezone.utc)
work = tempfile.mkdtemp()


def backup_name(hours_ago):
    return (now - timedelta(hours=hours_ago)).strftime("klorn-db-%Y-%m-%dT%H%MZ.dump.age")


def require(url=WRITE, day="2030-01-31"):
    secrets = {"DATABASE_URL": "x", "AGE_RECIPIENT": "age1x"}
    step = "Require the backup secret and key"
    return run(BACKUP, step, work, UPLOAD_URL=url, UPLOAD_LINK_EXPIRES=day, **secrets)


def upload(url=WRITE):
    return run(BACKUP, "Upload the encrypted backup", work, BACKUP_FILE=newest, UPLOAD_URL=url)


def fetch(url=READ, day="2030-01-31"):
    env = {"BASE": url, "LINK_EXPIRES": day, "MAX_AGE_HOURS": "60"}
    return run(COPY, "Fetch the newest backup", tempfile.mkdtemp(), **env)


newest = backup_name(2)
content = b"age-encryption.org/v1\n" + os.urandom(300_000)
(Path(work) / newest).write_bytes(content)

check("backup: neither set, kept as an artifact", require(url="", day=""), True, "")
assert "BACKUP_STORE=artifact" in (Path(work) / "env").read_text()
check("backup: no link", require(url=""), False, "BACKUP_UPLOAD_URL")
check("backup: no expiry day", require(day=""), False, "BACKUP_UPLOAD_LINK_EXPIRES")
check("backup: impossible day", require(day="2027-02-31"), False, "BACKUP_UPLOAD_LINK_EXPIRES")
check("backup: all set", require(), True, "")
assert (Path(work) / "env").read_text().endswith("BACKUP_STORE=bucket\n")
check("copy: empty bucket", fetch(), False, "No backup of the last 4 days")
check("backup: upload", upload(), True, "Uploaded")
assert bucket[newest] == content
check("backup: same name is not overwritten", upload(), False, "HTTP 412")
check("backup: link that cannot write", upload(READ), False, "HTTP 404")

bucket[backup_name(30)] = content[:-5]
bucket["klorn-db-zzz.txt"] = b"x"
check("copy: takes the newest", fetch(), True, "Copied " + newest)
check("copy: no expiry day", fetch(day=""), False, "BACKUP_READ_LINK_EXPIRES")
check("copy: link that cannot read", fetch(WRITE), False, "Could not list")
damage_downloads = True
check("copy: damaged download", fetch(), False, "checksum differs")
damage_downloads = False
bucket.clear()
bucket[backup_name(70)] = content
check("copy: old backup", fetch(), False, "hours old")
bucket.clear()
bucket[backup_name(1)] = b"plain text, not encrypted!!"
check("copy: unencrypted file", fetch(), False, "Not an age file")

for workflow, step, name in (
    (BACKUP, "Warn 30 days before the upload link", "UPLOAD_LINK_EXPIRES"),
    (COPY, "Warn 30 days before the link", "LINK_EXPIRES"),
):
    for days, passes in ((32, True), (29, False)):
        day = (now + timedelta(days=days)).strftime("%Y-%m-%d")
        text = "" if passes else "expires in"
        check(f"{workflow.stem}: {days} days left", run(workflow, step, work, **{name: day}), passes, text)

print("failures", failures)
sys.exit(failures > 0)
