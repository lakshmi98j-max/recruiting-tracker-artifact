#!/usr/bin/env python3
"""Sets up a daily mail fetch on this computer, with no Claude involved.

For Claude accounts that cannot use the Gmail connector. After this has run
once, a fresh mail file is waiting every morning, and the tracker page reads
it when you press Sync and choose the file.

What it does:
    1. Makes the folder ~/RecruitingTracker and puts the mail script in it.
       The folder is outside Documents, Desktop and Downloads on purpose:
       macOS does not let a background job read or write in those.
    2. Asks for your Gmail address and Google app password in two small
       windows (on a Mac) and saves them in that folder. If this copy of the
       tracker already has a sign-in, it uses that one and asks nothing.
    3. Fetches your mail once, now, into ~/RecruitingTracker/mail.json.
    4. On a Mac, sets a timer that does the same fetch every day.

It only reads mail. Nothing is sent, changed or deleted in Gmail. The mail
file stays on this computer and is replaced by each new fetch.

    python3 tools/setup_daily_fetch.py                 set it up (daily at 08:00)
    python3 tools/setup_daily_fetch.py --time 07:30    another time of day
    python3 tools/setup_daily_fetch.py --signin        replace the saved sign-in
    python3 tools/setup_daily_fetch.py --status        say what is set up
    python3 tools/setup_daily_fetch.py --remove        stop the daily fetch
    python3 tools/setup_daily_fetch.py --remove --purge   and delete the folder
"""

from __future__ import annotations

import argparse
import os
import plistlib
import shutil
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
HOME_DIR = Path.home() / "RecruitingTracker"
SCRIPT = HOME_DIR / "gmail_sync.py"
ENV = HOME_DIR / ".env"
MAIL = HOME_DIR / "mail.json"
LOG = HOME_DIR / "fetch.log"
RUN_NOW = HOME_DIR / "Fetch mail now.command"
LABEL = "com.recruitingtracker.fetch"
PLIST = Path.home() / "Library" / "LaunchAgents" / (LABEL + ".plist")
PLACEHOLDERS = ("you@gmail.com", "xxxx xxxx xxxx xxxx")


# ---------------------------------------------------------------------------
# The sign-in file
# ---------------------------------------------------------------------------

def signin_state(path: Path) -> str:
    if not path.exists():
        return "missing"
    found = {}
    try:
        lines = path.read_text(encoding="utf-8").splitlines()
    except OSError:
        return "missing"
    for line in lines:
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            key, value = line.split("=", 1)
            found[key.strip()] = value.strip().strip('"').strip("'")
    address, password = found.get("GMAIL_ADDRESS", ""), found.get("GMAIL_APP_PASSWORD", "")
    if not address or not password or address in PLACEHOLDERS or password in PLACEHOLDERS:
        return "not filled in"
    return "ready"


def ask(prompt: str, hidden: bool):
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


def save_signin(address: str, password: str) -> None:
    ENV.write_text(
        "# Your Gmail sign-in for the mail script. Never share this file.\n"
        f"GMAIL_ADDRESS={address}\nGMAIL_APP_PASSWORD={password}\n",
        encoding="utf-8",
    )
    try:
        os.chmod(ENV, 0o600)
    except OSError:
        pass


def set_up_signin(again: bool) -> bool:
    """True when a sign-in is saved in the folder afterwards."""
    if not again and signin_state(ENV) == "ready":
        print("Gmail sign-in: already saved.")
        return True
    if not again:
        # A sign-in this copy of the tracker already has, from the desktop app route.
        for candidate in (HERE.parent / "mail-script" / ".env", HERE / ".env"):
            if candidate.resolve() != ENV.resolve() and signin_state(candidate) == "ready":
                shutil.copy2(candidate, ENV)
                try:
                    os.chmod(ENV, 0o600)
                except OSError:
                    pass
                print("Gmail sign-in: used the one this copy of the tracker already had.")
                return True
    if sys.platform == "darwin":
        try:
            address = ask("Your Gmail address:", hidden=False)
            if address is None:
                print("Cancelled. No sign-in was saved.")
                return False
            if "@" not in address:
                print("That does not look like an email address. No sign-in was saved. Run this again.")
                return False
            password = ask(
                "Your Google app password. It is 16 characters, from your Google Account, Security, "
                "2-Step Verification, App passwords. It is not your normal Google password.", hidden=True)
            if password is None:
                print("Cancelled. No sign-in was saved.")
                return False
            if len(password.replace(" ", "")) < 8:
                print("That app password looks too short. No sign-in was saved. Run this again.")
                return False
            save_signin(address, password)
            print("Gmail sign-in: saved on this computer.")
            return True
        except OSError:
            pass  # no window could be shown: fall through to the text file
    if not ENV.exists():
        ENV.write_text("GMAIL_ADDRESS=you@gmail.com\nGMAIL_APP_PASSWORD=xxxx xxxx xxxx xxxx\n", encoding="utf-8")
    print(f"Open {ENV} in a text editor, replace the two example values with your Gmail address and your "
          "Google app password, save it, and run this again.")
    return False


# ---------------------------------------------------------------------------
# The mail script, the fetch and the timer
# ---------------------------------------------------------------------------

def install_script() -> None:
    for source in (HERE / "gmail_sync.py", HERE.parent / "mail-script" / "gmail_sync.py"):
        if source.is_file():
            if source.resolve() != SCRIPT.resolve():
                shutil.copy2(source, SCRIPT)
            return
    if not SCRIPT.is_file():
        sys.exit("setup_daily_fetch: gmail_sync.py was not found next to this script or in mail-script/. "
                 "Nothing was set up.")


def write_run_now() -> None:
    """A file the person can double-click in Finder to fetch mail right away."""
    RUN_NOW.write_text(
        "#!/bin/sh\n"
        "# Double-click to fetch your mail now. It only reads mail.\n"
        f'"{sys.executable}" "{SCRIPT}" && echo "Done. Your mail file is ready. You can close this window."\n',
        encoding="utf-8",
    )
    os.chmod(RUN_NOW, 0o755)


def fetch_now() -> bool:
    print("Fetching your mail now. This can take a minute or two.")
    done = subprocess.run([sys.executable, str(SCRIPT), "--quiet"], cwd=str(HOME_DIR))
    if done.returncode != 0 or not MAIL.exists():
        print("The mail could not be fetched. If the address or the app password is wrong, run this again "
              "with --signin to replace them.")
        return False
    return True


def launchctl(*args: str) -> int:
    try:
        return subprocess.run(["launchctl", *args], capture_output=True, text=True).returncode
    except FileNotFoundError:
        return 127


def set_timer(hour: int, minute: int) -> bool:
    PLIST.parent.mkdir(parents=True, exist_ok=True)
    with open(PLIST, "wb") as fh:
        plistlib.dump({
            "Label": LABEL,
            "ProgramArguments": [sys.executable, str(SCRIPT), "--quiet"],
            "WorkingDirectory": str(HOME_DIR),
            "StartCalendarInterval": {"Hour": hour, "Minute": minute},
            "RunAtLoad": False,
            "StandardOutPath": str(LOG),
            "StandardErrorPath": str(LOG),
        }, fh)
    domain = f"gui/{os.getuid()}"
    launchctl("bootout", f"{domain}/{LABEL}")            # an older copy of the timer, if any
    if launchctl("bootstrap", domain, str(PLIST)) == 0:
        return True
    launchctl("unload", str(PLIST))
    return launchctl("load", "-w", str(PLIST)) == 0


def remove_timer() -> None:
    launchctl("bootout", f"gui/{os.getuid()}/{LABEL}")
    if PLIST.exists():
        launchctl("unload", str(PLIST))
        PLIST.unlink()


def parse_time(text: str):
    try:
        hour, minute = text.split(":")
        hour, minute = int(hour), int(minute)
    except ValueError:
        sys.exit("setup_daily_fetch: --time takes a time of day such as 08:00")
    if not (0 <= hour <= 23 and 0 <= minute <= 59):
        sys.exit("setup_daily_fetch: --time takes a time of day such as 08:00")
    return hour, minute


def age_text(path: Path) -> str:
    hours = (time.time() - path.stat().st_mtime) / 3600
    if hours < 1:
        return "less than an hour ago"
    if hours < 48:
        return f"about {int(hours)} hours ago"
    return f"about {int(hours // 24)} days ago"


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Set up a daily mail fetch for the Recruiting tracker")
    parser.add_argument("--time", default="08:00", help="time of day for the daily fetch, such as 08:00")
    parser.add_argument("--signin", action="store_true", help="ask for the Gmail sign-in again")
    parser.add_argument("--status", action="store_true", help="say what is set up, and change nothing")
    parser.add_argument("--remove", action="store_true", help="stop the daily fetch")
    parser.add_argument("--purge", action="store_true", help="with --remove: also delete the folder, sign-in and mail file")
    args = parser.parse_args(argv)
    hour, minute = parse_time(args.time)

    if args.status:
        print(f"Folder: {HOME_DIR} ({'there' if HOME_DIR.is_dir() else 'not there'}).")
        print(f"Gmail sign-in: {signin_state(ENV)}.")
        print("Daily fetch: " + ("set" if PLIST.exists() else "not set") + ".")
        print("Mail file: " + (f"fetched {age_text(MAIL)}" if MAIL.exists() else "none yet") + ".")
        return 0

    if args.remove:
        remove_timer()
        print("The daily fetch is stopped.")
        if args.purge and HOME_DIR.is_dir():
            shutil.rmtree(HOME_DIR)
            print(f"Deleted {HOME_DIR}, with the sign-in and the mail file.")
        elif HOME_DIR.is_dir():
            print(f"The folder {HOME_DIR} is still there. Add --purge to delete it, with the sign-in and the mail file.")
        return 0

    HOME_DIR.mkdir(parents=True, exist_ok=True)
    install_script()
    if not set_up_signin(args.signin):
        return 1
    write_run_now()
    if not fetch_now():
        return 1
    print(f"Your mail file is ready: {MAIL}")
    if sys.platform == "darwin":
        if set_timer(hour, minute):
            print(f"A fresh mail file will be made every day at {hour:02d}:{minute:02d}, while this Mac is on. "
                  "If it was asleep at that time, it is made when the Mac wakes.")
        else:
            print("The daily timer could not be set. You can still fetch mail by double-clicking "
                  f'"{RUN_NOW.name}" in the {HOME_DIR.name} folder.')
    else:
        print("The daily timer is only set up on a Mac. On this computer, run "
              f'"{sys.executable}" "{SCRIPT}" when you want fresh mail.')
    print("In your tracker, press Sync and choose mail.json in the RecruitingTracker folder in your home folder.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
