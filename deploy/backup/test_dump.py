"""Runs the dump and restore steps of the backup against a made-up database.

Checks that the file that is kept gives back every row of every table, that only
HTML a Gmail account can still serve is missing, and that damage is noticed.

    LIVE_URL=... RESTORE_URL=.../restore python deploy/backup/test_dump.py
    (needs bash and the Postgres 17 client; LIVE_URL has Klorn's migrations and
    no rows. Both databases are thrown away.)
"""

import os
import subprocess
import sys
import tempfile
import threading
from pathlib import Path

BACKUP = Path(__file__).resolve().parents[2] / ".github/workflows/db-backup.yml"
LIVE, RESTORE = os.environ["LIVE_URL"], os.environ["RESTORE_URL"]
ADMIN = RESTORE.rsplit("/", 1)[0] + "/postgres"
CHECK = RESTORE.rsplit("/", 1)[0] + "/again"
LEAN = {"htmlBody", "htmlBodyPrunedAt"}

SEED = """
INSERT INTO "User" (id, email, "updatedAt") SELECT 'u' || n, 'u' || n || '@example.com', now() FROM generate_series(1, 4) n;
-- u1 has a live Gmail account, u2 a dead one, u3 none; u4 has linked accounts only.
INSERT INTO "UserToken" (id, "userId", provider, "accessToken", "refreshToken", "updatedAt") VALUES
  ('t1', 'u1', 'google', 'x', 'x', now()), ('t2', 'u2', 'google', 'x', NULL, now());
INSERT INTO "LinkedInboxAccount" (id, "userId", provider, email, "needsReconnect", "updatedAt") VALUES
  ('google', 'u4', 'GOOGLE', 'a@example.com', false, now()), ('dead', 'u4', 'GOOGLE', 'b@example.com', true, now()),
  ('outlook', 'u4', 'OUTLOOK', 'c@example.com', false, now());
INSERT INTO "EmailMessage" (id, "userId", "linkedInboxAccountId", "gmailId", "from", "to", subject, body, "htmlBody", "htmlBodyPrunedAt", labels, "keyPoints", "receivedAt", "updatedAt")
SELECT a.name || n, a.owner, a.linked, a.name || n, 'Ann "A" <a@example.com>', 'b@example.com', 'Tab' || chr(9) || 'back\\slash ' || n,
  CASE WHEN n % 7 = 0 THEN NULL ELSE repeat('안녕 ' || n || chr(10) || '\\N ', 40) END,
  CASE WHEN n % 5 = 0 THEN NULL ELSE '<p>' || repeat(md5(n::text) || chr(13) || chr(10), 300) END,
  CASE WHEN n % 10 = 0 THEN now() END, ARRAY['INBOX', 'a,b "c"'], '{"a": ["x"]}', now() - n * interval '1 hour', now()
FROM generate_series(1, 400) n, (VALUES ('p', 'u1', NULL), ('d', 'u2', NULL), ('n', 'u3', NULL), ('g', 'u4', 'google'), ('r', 'u4', 'dead'), ('o', 'u4', 'outlook')) a (name, owner, linked);
INSERT INTO "EmailAttachment" (id, "userId", "emailId", "gmailAttachmentId", filename, "mimeType", "updatedAt")
SELECT 'f' || id, "userId", id, 'x', 'a.pdf', 'application/pdf', now() FROM "EmailMessage" WHERE id LIKE '%1';
"""


def sql(url, text):
    done = subprocess.run(["psql", url, "-XqAt", "-v", "ON_ERROR_STOP=1"], input=text, capture_output=True, encoding="utf-8")
    if done.returncode:
        raise SystemExit(done.stderr[-600:])
    return done.stdout.strip()


def step_script(step):
    text = BACKUP.read_text(encoding="utf-8")
    text = text[text.index("- name: " + step) :].split("\n      - ")[0]
    return "\n".join(line[10:] for line in text[text.index("run: |") :].split("\n")[1:])


def run(step, cwd, url=LIVE):
    env = {**os.environ, "DATABASE_URL": url, "RESTORE_URL": RESTORE}
    done = subprocess.run(["bash", "-eo", "pipefail", "-c", step_script(step)], cwd=cwd, env=env, capture_output=True, encoding="utf-8", timeout=300)
    return done.returncode, (done.stdout + done.stderr).strip()


def fresh(*names):
    for name in names:
        sql(ADMIN, f"DROP DATABASE IF EXISTS {name} WITH (FORCE);")
    for name in names:
        if name != "proof":
            sql(ADMIN, f"CREATE DATABASE {name};")


def contents(url):
    """One checksum a table. The two lean columns are looked at on their own."""
    found = {}
    for table in sql(url, "SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY 1").split("\n"):
        lean = " - 'htmlBody' - 'htmlBodyPrunedAt'" if table == "EmailMessage" else ""
        row = f"(to_jsonb(x){lean})::text"
        found[table] = sql(url, f"""SELECT count(*) || ' ' || md5(coalesce(string_agg({row}, '|' ORDER BY {row} COLLATE "C"), '')) FROM public."{table}" x""")
    return found


def shape(url):
    return sql(url, """SELECT conrelid::regclass || conname || pg_get_constraintdef(oid) FROM pg_constraint WHERE connamespace = 'public'::regnamespace
      UNION ALL SELECT indexdef FROM pg_indexes WHERE schemaname = 'public'
      UNION ALL SELECT tablename || policyname || coalesce(qual, '') || cmd FROM pg_policies
      UNION ALL SELECT relname || relrowsecurity FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r'
      UNION ALL SELECT tgname || pg_get_triggerdef(oid) FROM pg_trigger WHERE NOT tgisinternal
      UNION ALL SELECT table_name || column_name || data_type || coalesce(column_default, '') || is_nullable FROM information_schema.columns WHERE table_schema = 'public' ORDER BY 1""")


failures = 0


def check(label, good, note=""):
    global failures
    failures += not good
    print("ok  " if good else "FAIL", label, note)


def backup(url=LIVE, between=None):
    cwd = tempfile.mkdtemp()
    fresh("restore", "proof")
    code, output = run("Dump the public schema", cwd, url)
    if code == 0:
        if between:
            between(Path(cwd))
        code, output = run("Restore into a throwaway Postgres 17", cwd, url)
    return Path(cwd), code, output


sql(LIVE, SEED)
cwd, code, output = backup()
check("a quiet backup passes", code == 0 and "Restore check passed" in output, output[-300:])
check("only the dump stays, no loose mail", not list(cwd.glob("mail.*")) and not (cwd / "rest.dump").exists())

# As the runbook restores it.
fresh("again")
toc = subprocess.run(["bash", "-eo", "pipefail", "-c", f"""pg_restore --list klorn.dump | grep -v -E '^[0-9]+; [0-9]+ [0-9]+ SCHEMA - public ' > restore.toc
pg_restore --no-owner --no-privileges --exit-on-error --use-list=restore.toc --dbname='{CHECK}' klorn.dump"""], cwd=cwd, capture_output=True, encoding="utf-8")
check("the runbook's commands restore it", toc.returncode == 0, toc.stderr[-300:])
live, back = contents(LIVE), contents(CHECK)
check("every row of every table is the same", live == back, str([t for t in live if live[t] != back.get(t)]))
# Postgres writes a nested AND with fewer brackets after a dump; it means the same.
want, got = (set(shape(url).replace("(", "").replace(")", "").split("\n")) for url in (LIVE, CHECK))
check("keys, indexes, policies and triggers are the same", len(want) > 1000 and want == got, str(sorted(want ^ got)[:6]))

html = """SELECT left(id, 1) || ' ' || count("htmlBody") || ' ' || count("htmlBodyPrunedAt") || ' ' || coalesce(sum(hashtextextended("htmlBody", 0)), 0) FROM "EmailMessage" GROUP BY left(id, 1) ORDER BY 1"""
before = {r.split()[0]: r.split()[1:] for r in sql(LIVE, html).split("\n")}
after = {r.split()[0]: r.split()[1:] for r in sql(CHECK, html).split("\n")}
for name, lean in (("p", True), ("g", True), ("d", False), ("n", False), ("r", False), ("o", False)):
    want = ["0", "360", "0"] if lean else before[name]
    check(f"HTML of {name}: {'left out and marked' if lean else 'kept'}", after[name] == want, str(after[name]))
marked = """SELECT count(*) FROM "EmailMessage" WHERE id LIKE 'p%' AND "htmlBody" IS NULL AND "htmlBodyPrunedAt" IS NULL"""
check("a mail that never had HTML is not marked", sql(CHECK, marked) == "40")

# Mail that arrives, changes and goes while the backup runs.
stop = threading.Event()


def busy():
    n = 0
    while not stop.is_set():
        n += 1
        sql(LIVE, f"""BEGIN; INSERT INTO "EmailMessage" (id, "userId", "gmailId", "from", "to", subject, "htmlBody", "receivedAt", "updatedAt") VALUES ('new{n}', 'u1', 'new{n}', 'a', 'b', 'c', 'h', now(), now());
        INSERT INTO "EmailAttachment" (id, "userId", "emailId", "gmailAttachmentId", filename, "mimeType", "updatedAt") VALUES ('new{n}', 'u1', 'new{n}', 'x', 'a', 'b', now());
        DELETE FROM "EmailMessage" WHERE id = 'o{n}'; UPDATE "EmailMessage" SET body = 'changed' WHERE id = 'd{n}'; COMMIT;""")


writer = threading.Thread(target=busy)
writer.start()
_, code, output = backup()
stop.set()
writer.join()
check("a backup while mail arrives passes", code == 0, output[-300:])


def lose_a_mail(cwd):
    lines = (cwd / "mail.copy").read_bytes().split(b"\n")
    (cwd / "mail.copy").write_bytes(b"\n".join([line for line in lines if not line.startswith(b"n5\t")]))


def change_a_mail(cwd):
    (cwd / "mail.copy").write_bytes((cwd / "mail.copy").read_bytes().replace("안녕 8".encode(), "안녕 9".encode(), 1))


_, code, output = backup(between=lose_a_mail)
check("a lost mail is noticed", code != 0 and "differs" in output, output[-200:])
_, code, output = backup(between=change_a_mail)
check("one changed letter is noticed", code != 0 and "differs" in output, output[-200:])
_, code, output = backup(url=LIVE.rsplit("/", 1)[0] + "/nothing_here")
check("no database: fails", code != 0 and "::error::" in output, output[-200:])
sql(LIVE, """ALTER TABLE "EmailMessage" RENAME COLUMN "htmlBodyPrunedAt" TO "clearedAt";""")
_, code, output = backup()
check("a renamed column: fails, no silent loss", code != 0 and "::error::" in output, output[-200:])

print("failures", failures)
sys.exit(failures > 0)
