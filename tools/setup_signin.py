#!/usr/bin/env python3
"""Sets up the Gmail sign-in for the mail script, without showing it to anyone.

On a Mac it asks for your Gmail address and your Google app password in two
small windows and saves them in the mail script's sign-in file itself. On other
systems it creates that file from the example and opens it in your text editor.

Whoever runs this, a person or a Claude session, only ever sees a line saying
whether it worked. The values go from the window straight into the file.

    python3 tools/setup_signin.py           set it up
    python3 tools/setup_signin.py --check   say whether it is set up
    python3 tools/setup_signin.py --again   replace what was saved
"""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent / "mail-script"
ENV = HERE / ".env"
EXAMPLE = HERE / ".env.example"
PLACEHOLDERS = ("you@gmail.com", "xxxx xxxx xxxx xxxx")


def values() -> dict:
    found = {}
    if not ENV.exists():
        return found
    for line in ENV.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            key, value = line.split("=", 1)
            found[key.strip()] = value.strip().strip('"').strip("'")
    return found


def state() -> str:
    if not ENV.exists():
        return "missing"
    found = values()
    address, password = found.get("GMAIL_ADDRESS", ""), found.get("GMAIL_APP_PASSWORD", "")
    if not address or not password or address in PLACEHOLDERS or password in PLACEHOLDERS:
        return "not filled in"
    return "ready"


def ask(prompt: str, hidden: bool) -> str | None:
    """One small window with a text box. None when the person cancels.

    Raises OSError when no window could be shown at all."""
    script = (
        f'display dialog "{prompt}" default answer "" with title "Recruiting tracker" '
        f'buttons {{"Cancel", "Save"}} default button "Save"' + (" with hidden answer" if hidden else "")
    )
    done = subprocess.run(["osascript", "-e", "activate", "-e", script, "-e", "text returned of result"],
                          capture_output=True, text=True)
    if done.returncode == 0:
        return done.stdout.strip()
    if "-128" in done.stderr or "cancel" in done.stderr.lower():
        return None
    raise OSError("no window could be shown")


def save(address: str, password: str) -> None:
    ENV.write_text(
        "# Your Gmail sign-in for the mail script. Never share or commit this file.\n"
        f"GMAIL_ADDRESS={address}\nGMAIL_APP_PASSWORD={password}\n",
        encoding="utf-8",
    )
    try:
        os.chmod(ENV, 0o600)
    except OSError:
        pass


def with_windows() -> bool:
    address = ask("Your Gmail address:", hidden=False)
    if address is None:
        print("Cancelled. Nothing was saved.")
        return True
    if "@" not in address:
        print("That does not look like an email address. Nothing was saved. Run this again.")
        return True
    password = ask(
        "Your Google app password. It is 16 characters, from your Google Account, Security, 2-Step Verification, App passwords. "
        "It is not your normal Google password.", hidden=True)
    if password is None:
        print("Cancelled. Nothing was saved.")
        return True
    if len(password.replace(" ", "")) < 8:
        print("That app password looks too short. Nothing was saved. Run this again.")
        return True
    save(address, password)
    print("Saved your Gmail sign-in on this computer. It was not shown to Claude.")
    return True


def with_editor() -> None:
    if not ENV.exists():
        ENV.write_text(EXAMPLE.read_text(encoding="utf-8"), encoding="utf-8")
    try:
        if sys.platform == "darwin":
            subprocess.run(["open", "-e", str(ENV)], check=False)
        elif os.name == "nt":
            os.startfile(str(ENV))  # type: ignore[attr-defined]
        else:
            subprocess.run(["xdg-open", str(ENV)], check=False)
    except OSError:
        pass
    print("The sign-in file is open in your text editor. Replace the two example values with your Gmail address "
          "and your Google app password, then save and close it.")


def main(argv=None) -> int:
    args = sys.argv[1:] if argv is None else argv
    if "--check" in args:
        print("Gmail sign-in: " + state() + ".")
        return 0
    if state() == "ready" and "--again" not in args:
        print("Gmail sign-in: ready. Run with --again to replace it.")
        return 0
    if "--again" not in args:
        # The daily fetch keeps a sign-in in the home folder: use it, and ask nothing.
        shared = Path.home() / "RecruitingTracker" / ".env"
        if shared.is_file():
            ENV.write_text(shared.read_text(encoding="utf-8"), encoding="utf-8")
            if state() == "ready":
                try:
                    os.chmod(ENV, 0o600)
                except OSError:
                    pass
                print("Gmail sign-in: ready. It is the one your daily mail fetch uses.")
                return 0
            ENV.unlink()
    if sys.platform == "darwin":
        try:
            with_windows()
            return 0
        except OSError:
            pass  # no window could be shown: fall back to the text editor
    with_editor()
    return 0


if __name__ == "__main__":
    sys.exit(main())
