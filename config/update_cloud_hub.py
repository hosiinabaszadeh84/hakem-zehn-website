"""Generate Cloud Hub configuration from inputs in GitHub's authenticated form."""
import json
import os
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path


def set_broadcast_banner(config, enabled):
    """Mirror an unrestricted broadcast for dashboards that only read announcements."""
    broadcast = config.get("broadcast_notification")
    if broadcast:
        broadcast["show_in_app"] = enabled
    announcements = [
        entry for entry in config.get("announcements", [])
        if not str(entry.get("id", "")).startswith("broadcast:")
    ]
    if (enabled and broadcast and broadcast.get("active") and broadcast.get("id")
            and broadcast.get("target_phase", 0) == 0
            and all(broadcast.get(key) is None for key in ("min_version_code", "max_version_code", "starts_at"))):
        banner = dict(
            id=f"broadcast:{broadcast['id']}", active=True, priority=1, type="info",
            title=broadcast["title"], message=broadcast["body_friendly"], dismissible=True,
        )
        for key in ("expires_at", "action_label", "action_target"):
            if broadcast.get(key) is not None:
                banner[key] = broadcast[key]
        announcements.insert(0, banner)
    config["announcements"] = announcements


def required(values, key, limit):
    value = values.get(key, "").strip()
    if not value or len(value) > limit:
        raise ValueError(f"{key} must contain 1–{limit} characters")
    return value


def update_config(config, values, now):
    if config.get("schema_version") != 1:
        raise ValueError("Unsupported Cloud Hub schema")
    operation = values.get("HUB_OPERATION")
    if operation == "stop_notification":
        config["broadcast_notification"] = {**(config.get("broadcast_notification") or {}), "active": False}
        set_broadcast_banner(config, False)
    elif operation == "stop_announcement":
        config["announcements"] = [
            {**entry, "active": False} for entry in config.get("announcements", [])
        ]
        if config.get("broadcast_notification"):
            config["broadcast_notification"]["show_in_app"] = False
    elif operation == "stop_update":
        config["update"] = None
    else:
        title = required(values, "HUB_TITLE", 90)
        message = required(values, "HUB_MESSAGE", 600)
        run = required(values, "GITHUB_RUN_ID", 24)
        if not run.isascii() or not run.isdecimal():
            raise ValueError("Expected a GitHub Actions run ID")
        identifier = f"github-{run}"
        if operation == "notification":
            phase = values.get("HUB_PHASE", "0")
            if phase not in ("0", "1", "2", "3"):
                raise ValueError("Unknown phase")
            config["broadcast_notification"] = dict(
                id=identifier, active=True, title=title, body_friendly=message,
                body_discreet="یک پیام تازه در حاکم ذهن داری.", target_phase=int(phase),
                expires_at=(now + timedelta(days=2)).isoformat(),
            )
            set_broadcast_banner(config, True)
        elif operation == "announcement":
            previous = [entry for entry in config.get("announcements", []) if entry.get("id") != identifier]
            config["announcements"] = [dict(
                id=identifier, active=True, priority=1, type="info", title=title, message=message,
                dismissible=True, expires_at=(now + timedelta(days=7)).isoformat(),
            )] + previous
        elif operation == "update":
            text = required(values, "HUB_VERSION_CODE", 10)
            if not text.isascii() or not text.isdecimal():
                raise ValueError("The version code must be an integer")
            code = int(text)
            old = config.get("update") or {}
            if not max(1, old.get("latest_version_code", 0)) <= code <= 2_100_000_000:
                raise ValueError("A version announcement cannot decrease the current version code")
            config["update"] = {
                **old, "latest_version_code": code,
                "latest_version_name": required(values, "HUB_VERSION_NAME", 30),
                "force_update": False, "title": title, "message": message,
                "market_url": "myket://details?id=ir.hakemzehn.app",
                "direct_download_url": "https://myket.ir/app/ir.hakemzehn.app",
            }
        else:
            raise ValueError("Unknown operation")
    config["last_updated"] = now.isoformat()
    return config


if __name__ == "__main__":
    path = Path(sys.argv[1])
    original = json.loads(path.read_text(encoding="utf-8"))
    result = update_config(original, os.environ, datetime.now(timezone.utc))
    output = json.dumps(result, ensure_ascii=False, indent=2) + "\n"
    if len(output.encode("utf-8")) > 100 * 1024:
        raise ValueError("Cloud Hub document exceeds supported size")
    path.write_text(output, encoding="utf-8")
    print(f"Validated {os.environ['HUB_OPERATION']} for the public Cloud Hub")
