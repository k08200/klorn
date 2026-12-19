#!/usr/bin/env python3
"""Copy the API's environment from Render to this VM, straight from one to the other.

Run by the founder, in their own terminal (docs/deploy/oracle-cloud.md, step 5):

    ssh -t ubuntu@<VM_IP> sudo /opt/klorn/import-env.py

It asks for a Render API key (hidden while typed, never stored), reads the
klorn-api service's variables and those of environment groups linked to it from
Render's API, and writes two files readable by root only:

  api.env       what the API runs with. Values are unchanged, except that
                addresses on klorn-api.onrender.com become api.klorn.ai.
  api.soak.env  overrides for the test period, while Render is still production:
                no background schedulers, and at most 2 database connections.
                Deleting this file is what makes the VM live (step 9).

It prints variable NAMES only, never a value. Nothing on Render changes.
"""

import argparse
import getpass
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request

SERVICE = "klorn-api"
OLD_ORIGIN = "https://klorn-api.onrender.com"
NEW_ORIGIN = "https://api.klorn.ai"
SOAK_CONNECTIONS = "2"
PAGE = 100

# Set by compose.yml, or meaningful only on Render.
DROP = {
    "NODE_ENV", "NODE_VERSION", "NODE_OPTIONS", "PORT",
    "CLIENT_IP_SOURCE", "TRUSTED_PROXY_HOPS", "KEEPALIVE_URL",
}
REQUIRED = [
    "DATABASE_URL", "JWT_SECRET", "TOKEN_ENCRYPTION_KEY", "ANTHROPIC_API_KEY",
    "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_REDIRECT_URI",
    "WEB_URL", "CORS_ORIGINS",
]
NAME = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")


class ImportFailed(Exception):
    """A failure whose message is safe to print: it never contains a value."""


def get(base, key, path, **query):
    url = f"{base}{path}" + (f"?{urllib.parse.urlencode(query)}" if query else "")
    request = urllib.request.Request(
        url, headers={"Authorization": f"Bearer {key}", "Accept": "application/json"}
    )
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            return json.load(response)
    except urllib.error.HTTPError as error:
        hint = " (is the API key right?)" if error.code in (401, 403) else ""
        raise ImportFailed(f"Render answered {error.code} for {path}{hint}") from None
    except (urllib.error.URLError, TimeoutError, ValueError):
        raise ImportFailed(f"Could not read {path} from Render") from None


def get_all(base, key, path, field, **query):
    items, cursor = [], None
    while True:
        page = get(base, key, path, limit=PAGE, **query, **({"cursor": cursor} if cursor else {}))
        items += [entry[field] for entry in page]
        if len(page) < PAGE:
            return items
        cursor = page[-1]["cursor"]


def fetch(base, key):
    services = [
        s for s in get_all(base, key, "/services", "service", name=SERVICE) if s["name"] == SERVICE
    ]
    if len(services) != 1:
        raise ImportFailed(f"Expected one Render service named {SERVICE}, found {len(services)}")
    service_id = services[0]["id"]

    env = {}
    for group in get_all(base, key, "/env-groups", "envGroup"):
        if any(link.get("id") == service_id for link in group.get("serviceLinks", [])):
            detail = get(base, key, f"/env-groups/{group['id']}")
            if "envVars" not in detail:
                raise ImportFailed(f"This key may not read environment group {group['name']}")
            env.update((v["key"], v["value"]) for v in detail["envVars"])
            print(f"   includes environment group: {group['name']}")
    # The service's own variables win over a group's, as on Render.
    own = get_all(base, key, f"/services/{service_id}/env-vars", "envVar")
    env.update((v["key"], v["value"]) for v in own)
    return env


def convert(source):
    """The VM's environment, and the names whose address moved."""
    env, moved = {}, []
    for name, value in source.items():
        if name in DROP or name == "RENDER" or name.startswith("RENDER_"):
            continue
        if not NAME.match(name):
            raise ImportFailed("Render holds a variable whose name is not a valid identifier")
        if value == OLD_ORIGIN or value.startswith(OLD_ORIGIN + "/"):
            value = NEW_ORIGIN + value[len(OLD_ORIGIN):]
            moved.append(name)
        env[name] = value
    env["PUBLIC_URL"] = NEW_ORIGIN
    env["PUSH_RECEIPT_BASE_URL"] = NEW_ORIGIN
    missing = [name for name in REQUIRED if not env.get(name)]
    if missing:
        raise ImportFailed("Render has no value for: " + ", ".join(missing))
    return env, moved


def soak_overrides(env):
    url = re.sub(r"([?&])connection_limit=[^&]*&?", r"\1", env["DATABASE_URL"]).rstrip("?&")
    url += ("&" if "?" in url else "?") + "connection_limit=" + SOAK_CONNECTIONS
    return {"BACKGROUND_AGENTS_DISABLED": "true", "DATABASE_URL": url}


def quoted(value):
    # Single quotes: Compose takes the text literally ($ included) and across
    # lines. Unquoted or double-quoted values would have $NAME substituted.
    # A backslash right before a quote or the end is the one thing it cannot hold.
    if re.search(r"\\('|\Z)", value):
        raise ImportFailed("A value has a backslash before a quote or at its end")
    return "'" + value.replace("'", "\\'") + "'"


def write(path, env, header):
    body = f"# {header}\n" + "".join(f"{k}={quoted(env[k])}\n" for k in sorted(env))
    temporary = path + ".new"
    if os.path.exists(temporary):
        os.remove(temporary)
    fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as file:
        file.write(body)
    os.replace(temporary, path)


def main():
    parser = argparse.ArgumentParser(description="Copy klorn-api's environment from Render.")
    parser.add_argument("--dir", default="/opt/klorn", help=argparse.SUPPRESS)
    parser.add_argument("--api", default="https://api.render.com/v1", help=argparse.SUPPRESS)
    args = parser.parse_args()
    target = os.path.join(args.dir, "api.env")
    if os.path.exists(target):
        raise ImportFailed(f"{target} already exists. Remove it first to import again.")

    key = getpass.getpass("Render API key (hidden): ").strip()
    if not key:
        raise ImportFailed("No key entered")
    env, moved = convert(fetch(args.api, key))
    for value in env.values():
        quoted(value)  # refuse before anything is written
    # The overrides first: api.env must never exist without them.
    write(os.path.join(args.dir, "api.soak.env"), soak_overrides(env),
          "Test period only. Delete this file to go live (oracle-cloud.md, step 9).")
    write(target, env, "Copied from Render by import-env.py.")

    print(f"Copied {len(env)} variables: {', '.join(sorted(env))}")
    print(f"Moved to {NEW_ORIGIN}: {', '.join(sorted(moved)) or 'none'}")
    print("Done. Now delete that API key on Render (Account Settings, API Keys).")


if __name__ == "__main__":
    try:
        main()
    except ImportFailed as failure:
        sys.exit(f"Nothing was imported: {failure}")
    except (KeyboardInterrupt, EOFError):
        sys.exit("\nNothing was imported.")
