#!/usr/bin/env python3
"""Tests import-env.py against a fake Render API (no network, no real values).

    python3 test-import-env.py                  # logic and file format
    python3 test-import-env.py --image <image>  # also: what a container receives

With --image, the files go through `docker compose` and the API image itself
reports its environment, so quoting is checked by the code that reads it.
"""

import contextlib
import importlib.util
import io
import json
import os
import re
import stat
import subprocess
import sys
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from unittest import mock
from urllib.parse import parse_qs, urlparse

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("import_env", os.path.join(HERE, "import-env.py"))
import_env = importlib.util.module_from_spec(spec)
spec.loader.exec_module(import_env)

OWN = {
    "DATABASE_URL": "postgresql://u:p%24w@db.invalid:5432/postgres?sslmode=require&connection_limit=9",
    "JWT_SECRET": "fake$HOME${PATH}$$x",
    "TOKEN_ENCRYPTION_KEY": "ZmFrZQ==",
    "ANTHROPIC_API_KEY": "fake # not a comment",
    "GOOGLE_CLIENT_ID": "fake.apps.invalid",
    "GOOGLE_CLIENT_SECRET": "it's \"quoted\" \\ here",
    "GOOGLE_REDIRECT_URI": "https://klorn-api.onrender.com/api/auth/google/callback",
    "WEB_URL": "https://app.klorn.ai",
    "CORS_ORIGINS": "https://klorn.ai,https://app.klorn.ai",
    "APPLE_PRIVATE_KEY": "-----BEGIN FAKE-----\nline two\nline three\n-----END FAKE-----",
    "SHARED": "from the service",
    "RENDER_EXTERNAL_URL": "https://klorn-api.onrender.com",
    "NODE_ENV": "production",
    "PORT": "3001",
    **{f"EXTRA_{i}": str(i) for i in range(120)},
}
GROUP = {"SHARED": "from the group", "GROUP_ONLY": "yes"}


class FakeRender(BaseHTTPRequestHandler):
    def do_GET(self):
        url = urlparse(self.path)
        query = parse_qs(url.query)
        if self.headers["Authorization"] != "Bearer good-key":
            self.send_response(401)
            self.end_headers()
            return
        if url.path == "/env-groups/g1":
            body = {"id": "g1", "name": "linked",
                    "envVars": [{"key": k, "value": v} for k, v in GROUP.items()]}
        else:
            items = {
                "/services": [("service", {"id": "s1", "name": "klorn-api"}),
                              ("service", {"id": "s2", "name": "klorn-api-old"})],
                "/env-groups": [
                    ("envGroup", {"id": "g1", "name": "linked", "serviceLinks": [{"id": "s1"}]}),
                    ("envGroup", {"id": "g2", "name": "other", "serviceLinks": [{"id": "s2"}]})],
                "/services/s1/env-vars": [("envVar", {"key": k, "value": v}) for k, v in OWN.items()],
            }[url.path]
            start = int(query.get("cursor", ["0"])[0])
            page = items[start:start + int(query["limit"][0])]
            body = [{f: v, "cursor": str(start + i + 1)} for i, (f, v) in enumerate(page)]
        self.send_response(200)
        self.end_headers()
        self.wfile.write(json.dumps(body).encode())

    def log_message(self, *_):
        pass


def run(directory, api, key):
    out = io.StringIO()
    argv = ["import-env.py", "--dir", directory, "--api", api]
    with mock.patch.object(sys, "argv", argv), contextlib.redirect_stdout(out), \
            mock.patch.object(import_env.getpass, "getpass", return_value=key):
        import_env.main()
    return out.getvalue()


def refused(*args):
    try:
        run(*args)
    except import_env.ImportFailed as failure:
        return str(failure)
    raise AssertionError("expected a refusal")


def in_container(directory, image):
    with open(os.path.join(HERE, "compose.yml"), encoding="utf-8") as file:
        compose = file.read()
    # The real compose.yml, with only the image swapped for the one under test.
    compose, swapped = re.subn(r"image: ghcr\.io/k08200/klorn-api:.*", f"image: {image}", compose)
    assert swapped == 1, "compose.yml: API image line not found"
    with open(os.path.join(directory, "compose.yml"), "w", encoding="utf-8") as file:
        file.write(compose)
    result = subprocess.run(
        ["docker", "compose", "run", "--rm", "--no-deps", "-T", "api",
         "node", "-e", "process.stdout.write(JSON.stringify(process.env))"],
        cwd=directory, env={**os.environ, "API_DOMAINS": "a.invalid", "API_IMAGE_TAG": "x"},
        stdout=subprocess.PIPE, check=True,
    )
    return json.loads(result.stdout)


def main():
    server = HTTPServer(("127.0.0.1", 0), FakeRender)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    api = f"http://127.0.0.1:{server.server_port}"

    expected = {k: v for k, v in OWN.items() if k not in ("RENDER_EXTERNAL_URL", "NODE_ENV", "PORT")}
    expected.update(
        GROUP_ONLY="yes",
        GOOGLE_REDIRECT_URI="https://api.klorn.ai/api/auth/google/callback",
        PUBLIC_URL="https://api.klorn.ai",
        PUSH_RECEIPT_BASE_URL="https://api.klorn.ai",
    )
    soak_url = "postgresql://u:p%24w@db.invalid:5432/postgres?sslmode=require&connection_limit=2"

    with tempfile.TemporaryDirectory() as directory:
        message = refused(directory, api, "bad-key")
        assert "401" in message and "bad-key" not in message, message
        assert os.listdir(directory) == [], "a refused import must write nothing"

        output = run(directory, api, "good-key")
        for name, value in OWN.items():
            if len(value) > 8 and not value.startswith("https://"):
                assert value not in output, f"the value of {name} was printed"
        assert "good-key" not in output, "the API key was printed"
        assert sorted(os.listdir(directory)) == ["api.env", "api.soak.env"]
        if os.name == "posix":
            for name in os.listdir(directory):
                mode = stat.S_IMODE(os.stat(os.path.join(directory, name)).st_mode)
                assert mode == 0o600, f"{name} has mode {mode:o}"
        assert "already exists" in refused(directory, api, "good-key")
        print("ok: import, pagination, linked group, refusals, no value printed")

        env, moved = import_env.convert({**GROUP, **OWN})
        assert env == expected and moved == ["GOOGLE_REDIRECT_URI"]
        assert import_env.soak_overrides(env)["DATABASE_URL"] == soak_url
        for url, want in [
            ("postgresql://h/db", "postgresql://h/db?connection_limit=2"),
            ("postgresql://h/db?connection_limit=7", "postgresql://h/db?connection_limit=2"),
            ("postgresql://h/db?connection_limit=7&a=b", "postgresql://h/db?a=b&connection_limit=2"),
        ]:
            assert import_env.soak_overrides({"DATABASE_URL": url})["DATABASE_URL"] == want, want
        for bad in ("ends with \\", "a\\'b"):
            try:
                import_env.quoted(bad)
            except import_env.ImportFailed:
                continue
            raise AssertionError("a value Compose would misread was accepted")
        print("ok: conversion, soak overrides, unquotable values")

        if "--image" in sys.argv:
            image = sys.argv[sys.argv.index("--image") + 1]
            soak = in_container(directory, image)
            assert soak["BACKGROUND_AGENTS_DISABLED"] == "true" and soak["DATABASE_URL"] == soak_url
            os.remove(os.path.join(directory, "api.soak.env"))
            live = in_container(directory, image)
            assert "BACKGROUND_AGENTS_DISABLED" not in live
            wrong = [k for k, v in expected.items() if live.get(k) != v]
            assert not wrong, f"changed on the way into the container: {wrong}"
            print("ok: the container receives every value unchanged, soak and live")


if __name__ == "__main__":
    main()
