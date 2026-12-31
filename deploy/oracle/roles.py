#!/usr/bin/env python3
"""The settings an update without a stop needs on a VM (docs/deploy/oracle-two-vms.md, step 5).
Run as root. Prints no value of api.env except the number of connections and the role.

  roles.py first <api.env> <.env>     role live, 6 connections, both compose files: read at the next start
  roles.py after <api.env> <.env>     role standby, for every start after that one
  roles.py b     <api.env> <.env>     the second machine: standby, 6 connections, the port on the line only
  roles.py check <api.env> <.env>     says what is there, writes nothing
"""
import os
import re
import sys

mode, api, env = sys.argv[1:]
assert mode in ("first", "after", "b", "check"), "unknown word"


def stop(why):
    print("STOP, nothing written: " + why)
    sys.exit(1)


def lines(path):
    return open(path, encoding="utf-8", newline="").read().split("\n")


def rows(ls, key):
    return [i for i, l in enumerate(ls) if re.match(rf"\s*(export\s+)?{key}\s*=", l)]


def put(ls, key, value):
    at = rows(ls, key)
    if len(at) > 1:
        stop(key + " stands there twice")
    if at:
        ls[at[0]] = f"{key}={value}"
    else:
        while ls and ls[-1] == "":
            ls.pop()
        ls += [f"{key}={value}", ""]


def write(path, ls):
    s = os.stat(path)
    tmp = path + ".two"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8", newline="") as f:
        f.write("\n".join(ls))
    os.chown(tmp, s.st_uid, s.st_gid)
    os.chmod(tmp, s.st_mode & 0o777)
    os.replace(tmp, path)


a, e = lines(api), lines(env)
at = rows(a, "DATABASE_URL")
if len(at) != 1:
    stop("DATABASE_URL is not there exactly once")
found = re.findall(r"([?&]connection_limit=)(\d+)", a[at[0]])
if len(found) != 1:
    stop("connection_limit is not in DATABASE_URL exactly once")
warm = [k for k in ("ROLLOUT_COHORT_USER_IDS", "API_WARM_UP_USER_ID") if rows(a, k)]
if not warm:
    stop("nobody is named for the warm-up")
if mode == "check":
    role = rows(a, "API_START_ROLE")
    files = rows(e, "COMPOSE_FILE")
    print("connections", found[0][1], "| role", a[role[0]].split("=", 1)[1].strip() if role else "none", "| compose files", len(e[files[0]].split(":")) if files else 1, "| warm-up by", warm[0])
    sys.exit(0)
if mode != "after":
    a[at[0]] = re.sub(r"([?&]connection_limit=)\d+", r"\g<1>6", a[at[0]])
    put(e, "COMPOSE_FILE", "compose.yml:compose.two.yml")
if mode == "b":
    put(e, "API_BIND", "10.77.0.2")
put(a, "API_START_ROLE", "live" if mode == "first" else "standby")
write(api, a)
write(env, e)
print("ok:", mode)
