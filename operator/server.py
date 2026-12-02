"""Private Hakem Zehn operator panel. Run from a loopback or private Codespaces port."""

import argparse
import base64
import hmac
import json
import os
import re
import secrets
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from copy import deepcopy
from datetime import datetime, timedelta, timezone
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Lock


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "config"))
from update_cloud_hub import update_config

OWNER = "hosiinabaszadeh84"
REPO = f"{OWNER}/hakem-zehn-website"
CONFIG = "/repos/" + REPO + "/contents/config/hakem_cloud_hub.json"
EVENTS = {"CONTEXT_REPORTED", "URGE", "TRIGGER_ENCOUNTERED", "NEAR_SLIP", "RESISTED_PRESSURE", "LAPSE"}
PORT = 8769
SESSION_HOURS = 8
FILES = {
    "/": ("operator/web/index.html", "text/html"),
    "/login": ("operator/web/login.html", "text/html"),
    "/panel.js": ("operator/web/panel.js", "text/javascript"),
    "/compose.js": ("operator/web/compose.js", "text/javascript"),
    "/panel.css": ("operator/web/panel.css", "text/css"),
    "/activity.svg": ("operator/web/activity.svg", "image/svg+xml"),
    "/bell.svg": ("operator/web/bell.svg", "image/svg+xml"),
    "/sheets.svg": ("operator/web/sheets.svg", "image/svg+xml"),
    "/assets/icon-sm.webp": ("assets/icon-sm.webp", "image/webp"),
    "/assets/app-journey-mountain.webp": ("assets/app-journey-mountain.webp", "image/webp"),
    "/assets/fonts/regular.woff2": ("assets/fonts/regular.woff2", "font/woff2"),
    "/assets/fonts/bold.woff2": ("assets/fonts/bold.woff2", "font/woff2"),
}
MODES = {"notification", "announcement", "update", "stop_notification", "stop_announcement", "stop_update"}
PREVIEW_CONFIG = json.loads((ROOT / "config/hakem_cloud_hub.json").read_text(encoding="utf-8"))
PREVIEW_CONFIG.pop("research_config", None)
MUTATION = Lock()


class OperatorError(Exception):
    def __init__(self, status, code):
        self.status = status
        self.code = code


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def github(method, path, values=None, token=None):
    headers = {"Accept": "application/vnd.github+json", "User-Agent": "HakemZehnOperator"}
    if token:
        headers["Authorization"] = "Bearer " + token
    data = None
    if values is not None:
        headers["Content-Type"] = "application/json"
        data = json.dumps(values).encode()
    request = urllib.request.Request("https://api.github.com" + path, data=data, headers=headers, method=method)
    try:
        with urllib.request.build_opener(NoRedirect).open(request, timeout=16) as result:
            response = result.read()
            return json.loads(response) if response else None
    except urllib.error.HTTPError as error:
        if error.code == 409:
            raise OperatorError(409, "conflict") from error
        if error.code in {401, 403, 404}:
            raise OperatorError(403, "github_permissions") from error
        raise OperatorError(502, "github_error") from error
    except (OSError, ValueError) as error:
        raise OperatorError(502, "github_error") from error


def get_token():
    token = os.environ.get("GH_TOKEN") or os.environ.get("GITHUB_TOKEN")
    if token:
        return token
    try:
        output = subprocess.run(["gh", "auth", "token"], capture_output=True, check=True, text=True, timeout=4)
        return output.stdout.strip() or None
    except (OSError, subprocess.SubprocessError):
        return None


def operator_token():
    token = get_token()
    if not token:
        raise OperatorError(403, "github_login")
    if github("GET", "/user", token=token).get("login", "").casefold() != OWNER:
        raise OperatorError(403, "github_permissions")
    return token


def cloud_document(token=None):
    if preview:
        return deepcopy(PREVIEW_CONFIG), str(preview_revision)
    reply = github("GET", CONFIG + "?ref=main", token=token)
    document = json.loads(base64.b64decode(reply["content"]))
    if document.get("schema_version") != 1:
        raise OperatorError(502, "github_error")
    return document, reply["sha"]


def text_field(values, key, limit):
    value = values.get(key, "")
    if not isinstance(value, str):
        raise ValueError(key)
    value = value.strip()
    if not value or len(value) > limit:
        raise ValueError(key)
    return value


def as_number(values, key, minimum, maximum):
    value = values.get(key)
    if type(value) is not int or not minimum <= value <= maximum:
        raise ValueError(key)
    return value


def timestamp(value):
    if not isinstance(value, str):
        raise ValueError("timestamp")
    parsed = datetime.fromisoformat(value)
    if parsed.tzinfo is None:
        raise ValueError("timestamp")
    return parsed.astimezone(timezone.utc)


def make_rule(values, identifier, now, original):
    trigger = values.get("trigger")
    start = timestamp(values["starts_at"]) if values.get("starts_at") else now
    if original:
        start = timestamp(original["starts_at"]) if not values.get("starts_at") else start
    expiration = timestamp(values["expires_at"]) if values.get("expires_at") else max(start, now) + timedelta(days=30)
    if not max(start, now) < expiration <= max(start, now) + timedelta(days=90):
        raise ValueError("expires_at")
    rule = dict(
        id=identifier, active=original.get("active", True) if original else True, trigger=trigger,
        title=text_field(values, "title", 90), body=text_field(values, "message", 600),
        starts_at=start.isoformat(), expires_at=expiration.isoformat(),
    )
    if trigger == "daily":
        rule["daily_time"] = text_field(values, "daily_time", 5)
        if not re.fullmatch(r"(?:[01][0-9]|2[0-3]):[0-5][0-9]", rule["daily_time"]):
            raise ValueError("daily_time")
    elif trigger == "inactivity":
        rule["inactive_days"] = as_number(values, "inactive_days", 1, 90)
    elif trigger == "event":
        kind = values.get("event_kind")
        if not isinstance(kind, str) or kind not in EVENTS:
            raise ValueError("event_kind")
        rule["event_kind"] = kind
    else:
        raise ValueError("trigger")
    return rule


def change_document(document, values, now):
    operation = values.get("operation")
    if not isinstance(operation, str):
        raise ValueError("operation")
    if operation in MODES:
        environment = {"HUB_OPERATION": operation, "GITHUB_RUN_ID": str(now.timestamp()).replace(".", "")}
        if not operation.startswith("stop_"):
            environment |= {
                "HUB_TITLE": text_field(values, "title", 90),
                "HUB_MESSAGE": text_field(values, "message", 600),
            }
        if operation == "notification":
            environment["HUB_PHASE"] = str(as_number(values, "phase", 0, 3))
        if operation == "update":
            environment["HUB_VERSION_CODE"] = str(as_number(values, "version_code", 1, 2_100_000_000))
            environment["HUB_VERSION_NAME"] = text_field(values, "version_name", 30)
        return update_config(document, environment, now)

    rules = document.setdefault("notification_rules", [])
    identifier = values.get("id")
    original = next((rule for rule in rules if rule["id"] == identifier), None)
    if identifier and original is None:
        raise OperatorError(409, "conflict")
    if operation == "save_rule":
        if not original and len(rules) >= 12:
            raise ValueError("rule limit")
        rule = make_rule(values, identifier or "rule-" + secrets.token_hex(8), now, original)
        if original:
            rules[rules.index(original)] = rule
        else:
            rules.append(rule)
    elif operation == "toggle_rule" and original:
        if not original.get("active", True) and timestamp(original["expires_at"]) <= now:
            raise ValueError("expired")
        original["active"] = not original.get("active", True)
    elif operation == "delete_rule" and original:
        rules.remove(original)
    else:
        raise ValueError("operation")
    document["last_updated"] = now.isoformat()
    return document


def state_response(document, revision):
    public_keys = {"last_updated", "update", "announcements", "broadcast_notification", "notification_rules"}
    return {
        "revision": revision, "preview": preview, "can_publish": preview or bool(get_token()),
        "config": {key: value for key, value in document.items() if key in public_keys},
    }


class Panel(BaseHTTPRequestHandler):
    server_version = "HakemZehnOperator"
    sys_version = ""

    def log_message(self, *_):
        # Session information, URLs and request contents stay out of request logs.
        return

    def reply(self, body=b"", status=200, mime="application/json", headers=()):
        self.send_response(status)
        self.send_header("Content-Type", mime + ("; charset=utf-8" if mime.startswith(("text/", "application/")) else ""))
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("X-Robots-Tag", "noindex, nofollow")
        self.send_header("Content-Security-Policy", "default-src 'self'; connect-src 'self' https://api.github.com; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'")
        for key, value in headers:
            self.send_header(key, value)
        self.end_headers()
        self.wfile.write(body)

    def data(self, values, status=200):
        self.reply(json.dumps(values, ensure_ascii=False).encode(), status)

    def token(self):
        try:
            cookie = SimpleCookie(self.headers.get("Cookie", ""))
            return cookie["hakem_session"].value
        except (KeyError, ValueError):
            return ""

    def signed_in(self):
        with MUTATION:
            return sessions.get(self.token(), 0) > time.monotonic()

    def redirect(self, to, cookie=None):
        headers = [("Location", to)]
        if cookie:
            headers.append(("Set-Cookie", cookie))
        self.reply(status=303, headers=headers)

    def static(self, path):
        relative, mime = FILES[path]
        self.reply((ROOT / relative).read_bytes(), mime=mime)

    def do_GET(self):
        path = urllib.parse.urlsplit(self.path).path
        if self.headers.get("Host", "") not in hosts:
            return self.data({"error": "host"}, 403)
        if path in {"/login", "/panel.css", "/assets/fonts/regular.woff2", "/assets/fonts/bold.woff2"}:
            return self.static(path)
        if not self.signed_in():
            return self.redirect("/login") if path == "/" else self.data({"error": "session"}, 401)
        if path in FILES:
            return self.static(path)
        if path == "/api/sheet":
            return self.data({"link": os.environ.get("HAKEM_OPERATOR_SHEET_URL", "")})
        if path == "/api/state":
            try:
                return self.data(state_response(*cloud_document(get_token())))
            except OperatorError as error:
                return self.data({"error": error.code}, error.status)
        self.data({"error": "not_found"}, 404)

    def do_POST(self):
        global preview_revision
        path = urllib.parse.urlsplit(self.path).path
        if self.headers.get("Host", "") not in hosts or self.headers.get("Origin") not in origins:
            return self.data({"error": "origin"}, 403)
        try:
            size = int(self.headers.get("Content-Length", "-1"))
            if not 0 <= size <= 8192:
                raise OperatorError(413, "size")
            if path == "/login":
                if self.headers.get_content_type() != "application/x-www-form-urlencoded":
                    raise ValueError("content type")
                values = urllib.parse.parse_qs(self.rfile.read(size).decode())
                candidate = values.get("code", [""])[0].strip().encode()
                with MUTATION:
                    now = time.monotonic()
                    if login_attempts.get(self.client_address[0], 0) > now:
                        raise OperatorError(429, "try_again")
                    if not hmac.compare_digest(candidate, access_code):
                        login_attempts[self.client_address[0]] = now + 2
                        return self.redirect("/login?failed=1")
                    for key, expiration in list(sessions.items()):
                        if expiration < now:
                            sessions.pop(key)
                    token = secrets.token_urlsafe(32)
                    sessions[token] = now + SESSION_HOURS * 3600
                return self.redirect("/", f"hakem_session={token}; HttpOnly; SameSite=Strict; Path=/; Max-Age={SESSION_HOURS * 3600}" + secure_cookie)
            if not self.signed_in():
                raise OperatorError(401, "session")
            if path == "/logout":
                with MUTATION:
                    sessions.pop(self.token(), None)
                return self.redirect("/login", "hakem_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0" + secure_cookie)
            if self.headers.get_content_type() != "application/json":
                raise ValueError("content type")
            values = json.loads(self.rfile.read(size))
            if not isinstance(values, dict):
                raise ValueError("body")
            with MUTATION:
                if path == "/api/research":
                    action = values.get("action")
                    if action not in ("status", "pause", "resume"):
                        raise ValueError("action")
                    if not preview:
                        github("POST", "/repos/" + REPO + "/actions/workflows/hakem-research-admin.yml/dispatches",
                               {"ref": "main", "inputs": {"action": action}}, operator_token())
                    return self.data({"preview": preview})
                if path != "/api/change":
                    raise OperatorError(404, "not_found")
                token = None if preview else operator_token()
                document, revision = cloud_document(token)
                if values.get("revision") != revision:
                    raise OperatorError(409, "conflict")
                result = change_document(document, values, datetime.now(timezone.utc))
                content = (json.dumps(result, indent=2, ensure_ascii=False) + "\n").encode()
                if len(content) > 100 * 1024:
                    raise OperatorError(413, "size")
                if preview:
                    PREVIEW_CONFIG.clear()
                    PREVIEW_CONFIG.update(result)
                    preview_revision += 1
                    return self.data(state_response(result, str(preview_revision)))
                reply = github("PUT", CONFIG, {
                    "message": "Update Hakem Zehn app configuration",
                    "branch": "main", "sha": revision,
                    "content": base64.b64encode(content).decode(),
                }, token)
                return self.data(state_response(result, reply["content"]["sha"]))
        except OperatorError as error:
            self.data({"error": error.code}, error.status)
        except (ValueError, KeyError, TypeError):
            self.data({"error": "validation"}, 422)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--preview", action="store_true", help="Use in-memory data. No changes are sent to GitHub.")
    preview = parser.parse_args().preview
    preview_revision = 0
    sessions = {}
    login_attempts = {}
    hosts = {f"127.0.0.1:{PORT}", f"localhost:{PORT}"}
    origins = {"http://" + host for host in hosts}
    secure_cookie = ""
    if os.environ.get("CODESPACES") == "true":
        domain = os.environ.get("GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN", "")
        name = os.environ.get("CODESPACE_NAME", "")
        if not re.fullmatch(r"[a-z0-9-]+", name) or not re.fullmatch(r"[a-z0-9.-]+", domain):
            sys.exit("Missing Codespaces port configuration.")
        forwarded_host = f"{name}-{PORT}.{domain}"
        hosts.add(forwarded_host)
        origins.add("https://" + forwarded_host)
        secure_cookie = "; Secure"
    configured_code = os.environ.get("HAKEM_OPERATOR_CODE", "")
    if configured_code and len(configured_code) < 24:
        sys.exit("HAKEM_OPERATOR_CODE must have at least 24 characters.")
    access_code = (configured_code or secrets.token_urlsafe(24)).encode()
    server = ThreadingHTTPServer(("127.0.0.1", PORT), Panel)
    print(f"Panel ready at http://127.0.0.1:{PORT}", flush=True)
    if not configured_code:
        print("Private access code: " + access_code.decode(), flush=True)
    server.serve_forever()
