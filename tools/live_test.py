#!/usr/bin/env python3
"""Adds or removes the tracker's helper in the Claude desktop app's settings.

The helper (mail_server.py) is a small program the desktop app starts on this
computer, so that a Claude artifact opened in the app can call it. This script
copies the helper into ~/.recruiting-tracker and adds one entry to the app's
settings file, keeping a backup of that file before it changes it.

The copy matters on a Mac: macOS does not let a program the app starts read
files in Documents, Desktop or Downloads, so a helper left in the downloaded
folder fails with "Operation not permitted".

    python3 tools/live_test.py setup     add the helper
    python3 tools/live_test.py status    say whether it is there
    python3 tools/live_test.py remove    take it out again

Quit and reopen the Claude desktop app after setup or remove.
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import sys
import time
from pathlib import Path

NAME = "recruiting-mail"
HERE = Path(__file__).resolve().parent
INSTALL_DIR = Path.home() / ".recruiting-tracker"
INSTALLED = INSTALL_DIR / "mail_server.py"


def install_helper() -> Path:
    """Put the helper where the desktop app is allowed to read it, and return its path."""
    for source in (HERE / "mail_server.py", HERE.parent / "mail-script" / "mail_server.py"):
        if source.is_file():
            INSTALL_DIR.mkdir(parents=True, exist_ok=True)
            if source.resolve() != INSTALLED.resolve():
                shutil.copy2(source, INSTALLED)
            return INSTALLED
    sys.exit("live_test: mail_server.py was not found next to this script or in mail-script/. Nothing was changed.")


def settings_dirs(explicit: str | None) -> list[Path]:
    if explicit:
        return [Path(explicit).expanduser()]
    home = Path.home()
    second = home / ".claude-desktop" / "university"   # a second copy of the app started with its own data folder
    if sys.platform == "darwin":
        default = home / "Library" / "Application Support" / "Claude"
    elif os.name == "nt":
        default = Path(os.environ.get("APPDATA", home / "AppData" / "Roaming")) / "Claude"
    else:
        default = home / ".config" / "Claude"
    return [d for d in (second, default) if d.is_dir()] or [default]


def load(path: Path) -> dict:
    if not path.exists():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8") or "{}")
    except json.JSONDecodeError as exc:
        sys.exit(f"live_test: {path} is not valid JSON ({exc}). Nothing was changed.")
    if not isinstance(data, dict):
        sys.exit(f"live_test: {path} does not hold a JSON object. Nothing was changed.")
    return data


def save(path: Path, data: dict) -> None:
    if path.exists():
        shutil.copy2(path, path.with_name(path.name + ".bak-" + time.strftime("%Y%m%d-%H%M%S")))
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Add or remove the tracker's helper in the Claude desktop app")
    parser.add_argument("action", choices=["setup", "status", "remove"])
    parser.add_argument("--dir", help="the desktop app's data folder, if it is not in the usual place")
    args = parser.parse_args(argv)
    server = install_helper() if args.action == "setup" else INSTALLED
    if args.action == "setup":
        print(f"The helper is at {server}.")
    for folder in settings_dirs(args.dir):
        path = folder / "claude_desktop_config.json"
        data = load(path)
        servers = data.get("mcpServers") if isinstance(data.get("mcpServers"), dict) else {}
        if args.action == "status":
            print(f"{path}: the helper is {'set up' if NAME in servers else 'not set up'}.")
            continue
        if args.action == "setup":
            servers[NAME] = {"command": sys.executable, "args": [str(server)]}
            data["mcpServers"] = servers
            save(path, data)
            print(f"Added the helper to {path}. A backup of the old file is next to it.")
        else:
            if NAME in servers:
                del servers[NAME]
                data["mcpServers"] = servers
                save(path, data)
                print(f"Removed the helper from {path}.")
            else:
                print(f"{path}: the helper was not there.")
    if args.action == "remove" and INSTALLED.exists() and HERE.resolve() != INSTALL_DIR.resolve():
        INSTALLED.unlink()
    if args.action != "status":
        print("Quit the Claude desktop app completely and open it again for this to take effect.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
