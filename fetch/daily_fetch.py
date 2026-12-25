#!/usr/bin/env python3
"""The daily mail fetch, and the preparation for a sync. No Claude involved.

Run by a timer on this computer. It does the work that needs a program, so
that the Claude session which syncs the tracker only has to read files, think
and save once:

    1. Fetches recent mail with gmail_sync.py (read only).
    2. Works out which conversations are new since the last sync that reached
       the tracker, from a small record it keeps here.
    3. Lays those out in ~/RecruitingTracker/sync/ as files a session reads:
       short previews, one file per conversation, and a list for the tracker.

It never talks to Claude or to the tracker. The session tells it a sync
arrived by leaving a small file, which the next run reads.

    python3 daily_fetch.py                  fetch and prepare
    python3 daily_fetch.py --prepare-only   prepare from the mail file already here
    python3 daily_fetch.py --mark-delivered treat the mail fetched so far as already in the tracker
    python3 daily_fetch.py --reset          forget what was delivered: the next sync reads everything again
"""

from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

PRIVATE = Path(__file__).resolve().parent          # ~/.recruiting-tracker: script, sign-in, record
PUBLIC = Path.home() / "RecruitingTracker"         # what a session, or the person, opens
SYNC = PUBLIC / "sync"
THREADS = SYNC / "threads"
STATE = PRIVATE / "state.json"
MAIL = PRIVATE / "mail.json"
PREVIEWS_PER_FILE = 80
KEEP_DAYS = 60             # how long a delivered conversation is remembered
BUSY_MINUTES = 45          # a sync that started this recently is left alone
BODY_CHARS = 1800
OLDER_BODY_CHARS = 500


def load(path: Path, default):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return default


def save(path: Path, value, pretty: bool = True) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(value, ensure_ascii=False, indent=1 if pretty else None)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(text + "\n", encoding="utf-8")
    tmp.replace(path)


def thread_key(thread_id) -> str:
    """Gmail names a thread in hexadecimal; the mail script writes it in decimal."""
    text = str(thread_id or "").strip()
    return format(int(text), "x") if text.isdigit() and len(text) >= 12 else text.lower()


def to_ms(iso: str) -> int:
    return int(round(datetime.fromisoformat(iso).timestamp() * 1000))


def signature(thread: dict) -> str:
    """Changes when a message is added. Must equal the tracker page's own signature."""
    msgs = thread.get("messages") or []
    last = max((to_ms(m["date"]) for m in msgs if m.get("date")), default=0)
    count = thread.get("message_count") or len(msgs)
    return f"{count}|{last}"


def one_line(text, limit: int) -> str:
    out = " ".join(str(text or "").split())
    return out if len(out) <= limit else out[:limit].rsplit(" ", 1)[0] + "..."


def clip(text, limit: int) -> str:
    out = str(text or "").strip()
    return out if len(out) <= limit else out[:limit].rsplit(" ", 1)[0] + " [...]"


def who(person) -> str:
    name, email = (person or {}).get("name") or "", (person or {}).get("email") or ""
    return f"{name} <{email}>" if name and email else (email or name)


def preview(key: str, thread: dict) -> dict:
    msgs = thread.get("messages") or []
    last = msgs[-1] if msgs else {}
    them = next((m for m in reversed(msgs) if not m.get("is_me")), None)
    item = {
        "key": key,
        "from": who(them["from"]) if them else "the owner",
        "subject": one_line(thread.get("subject"), 200),
        "text": one_line(last.get("body"), 300),
        "messages": thread.get("message_count") or len(msgs),
        "last_from_owner": bool(last.get("is_me")),
        "file": f"sync/threads/{key}.json",
    }
    if not them:
        item["to"] = [who(p) for p in (last.get("to") or [])[:3]]
    return item


def slim(thread: dict) -> dict:
    """The thread as the tracker page reads it, with long message text cut."""
    msgs = thread.get("messages") or []
    out = {k: thread.get(k) for k in ("thread_id", "thread_url", "subject", "message_count")}
    out["messages"] = [
        {k: m.get(k) for k in ("date", "from", "to", "cc", "subject", "is_me")}
        | {"body": clip(m.get("body"), BODY_CHARS if i == len(msgs) - 1 else OLDER_BODY_CHARS)}
        for i, m in enumerate(msgs)
    ]
    return out


def last_date(thread: dict) -> str:
    msgs = thread.get("messages") or []
    return str(msgs[-1].get("date") or "") if msgs else ""


def log(text: str) -> None:
    print(time.strftime("%Y-%m-%d %H:%M:%S") + " " + text, flush=True)


# ---------------------------------------------------------------------------
# Steps
# ---------------------------------------------------------------------------

def commit_delivered(state: dict) -> None:
    """A session that finished leaves sync/done.json. What it labelled is then in the tracker."""
    pending = state.get("pending") or {}
    done = load(SYNC / "done.json", None)
    if not pending or not isinstance(done, dict) or done.get("run") != pending.get("run"):
        return
    out = load(SYNC / "out.json", {})
    labelled = set((out.get("labels") or {}).keys()) | set((out.get("readings") or {}).keys())
    count = 0
    for key, entry in (pending.get("sigs") or {}).items():
        if key in labelled:
            state.setdefault("delivered", {})[key] = entry
            count += 1
    state["pending"] = None
    state["last_delivered_run"] = done.get("run")
    for name in ("done.json", "working.json"):
        try:
            (SYNC / name).unlink()
        except OSError:
            pass
    log(f"The last sync reached the tracker: {count} conversations recorded.")


def sync_in_progress(state: dict) -> bool:
    pending = state.get("pending") or {}
    working = SYNC / "working.json"
    if not pending or not working.exists() or (SYNC / "done.json").exists():
        return False
    mark = load(working, {})
    fresh = (time.time() - working.stat().st_mtime) < BUSY_MINUTES * 60
    return fresh and mark.get("run") == pending.get("run")


def fetch() -> bool:
    script = PRIVATE / "gmail_sync.py"
    done = subprocess.run([sys.executable, str(script), "--quiet"], cwd=str(PRIVATE))
    if done.returncode != 0 or not MAIL.exists():
        log("The mail could not be fetched.")
        return False
    PUBLIC.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(MAIL, PUBLIC / "mail.json")   # for reading the file by hand in the tracker page
    return True


def prune(state: dict, today: str) -> None:
    delivered = state.get("delivered") or {}
    cutoff = datetime.fromisoformat(today + "T00:00:00+00:00").timestamp() - KEEP_DAYS * 86400
    for key in [k for k, v in delivered.items() if isinstance(v, list) and len(v) > 1 and v[1] and
                datetime.fromisoformat(str(v[1])[:10] + "T00:00:00+00:00").timestamp() < cutoff]:
        del delivered[key]


def prepare(state: dict) -> int:
    payload = load(MAIL, None)
    if not isinstance(payload, dict) or not isinstance(payload.get("threads"), list):
        log("There is no mail file to prepare from.")
        return 0
    now = datetime.now(timezone.utc)
    run = "r" + now.strftime("%Y%m%dT%H%M%S")
    delivered = state.setdefault("delivered", {})
    prune(state, now.date().isoformat())

    fresh = []
    for thread in payload["threads"]:
        if not thread.get("messages"):
            continue
        key = thread_key(thread.get("thread_id"))
        sig = signature(thread)
        known = delivered.get(key)
        if isinstance(known, list) and known and known[0] == sig:
            continue
        fresh.append((key, sig, thread))

    # Start the folder afresh: old conversations and an old answer must not be mistaken for this run's.
    if THREADS.exists():
        shutil.rmtree(THREADS)
    SYNC.mkdir(parents=True, exist_ok=True)
    for old in list(SYNC.glob("previews-*.json")) + [SYNC / n for n in ("out.json", "done.json", "working.json", "stubs.json")]:
        try:
            old.unlink()
        except OSError:
            pass

    preview_files = []
    if fresh:
        THREADS.mkdir(parents=True, exist_ok=True)
        for key, _sig, thread in fresh:
            save(THREADS / f"{key}.json", {"id": f"in_{run}_t_{key}", "run": run, "kind": "thread", "key": key, "thread": slim(thread)})
        previews = [preview(key, thread) for key, _sig, thread in fresh]
        for i in range(0, len(previews), PREVIEWS_PER_FILE):
            name = f"previews-{i // PREVIEWS_PER_FILE + 1:02d}.json"
            save(SYNC / name, previews[i:i + PREVIEWS_PER_FILE])
            preview_files.append("sync/" + name)
        save(SYNC / "stubs.json", {
            "id": f"in_{run}_stubs", "run": run, "kind": "stubs", "created": now.isoformat(timespec="seconds"),
            "account": payload.get("account"),
            "my_name": next((m["from"].get("name") for t in payload["threads"] for m in (t.get("messages") or [])
                             if m.get("is_me") and (m.get("from") or {}).get("name")), None),
            "threads": [[key, thread.get("message_count") or len(thread["messages"]), last_date(thread)] for key, _sig, thread in fresh],
        }, pretty=False)

    tracker = load(PUBLIC / "tracker.json", {})
    save(SYNC / "run.json", {
        "run": run,
        "made": now.isoformat(timespec="seconds"),
        "mail_fetched": payload.get("generated_at"),
        "account": payload.get("account"),
        "new_conversations": len(fresh),
        "previews": preview_files,
        "readings_doc_id": f"in_{run}_readings",
        "tracker": tracker if isinstance(tracker, dict) else {},
    })
    state["pending"] = {"run": run, "sigs": {key: [sig, last_date(thread)[:10]] for key, sig, thread in fresh}} if fresh else None
    log(f"Prepared run {run}: {len(fresh)} new conversations.")
    return len(fresh)


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Fetch mail and prepare a sync for the Recruiting tracker")
    parser.add_argument("--prepare-only", action="store_true", help="do not fetch: prepare from the mail file already here")
    parser.add_argument("--mark-delivered", action="store_true", help="treat the mail fetched so far as already in the tracker")
    parser.add_argument("--reset", action="store_true", help="forget what was delivered")
    args = parser.parse_args(argv)
    state = load(STATE, {})
    if not isinstance(state, dict):
        state = {}

    if args.reset:
        state = {}
        save(STATE, state)
        log("Forgot what was delivered. The next sync reads everything in the mail file again.")
        return 0

    commit_delivered(state)
    save(STATE, state)

    if args.mark_delivered:
        payload = load(MAIL, {})
        delivered = state.setdefault("delivered", {})
        count = 0
        for thread in payload.get("threads") or []:
            if thread.get("messages"):
                delivered[thread_key(thread.get("thread_id"))] = [signature(thread), last_date(thread)[:10]]
                count += 1
        state["pending"] = None
        save(STATE, state)
        prepare(state)
        save(STATE, state)
        log(f"Marked {count} conversations as already in the tracker.")
        return 0

    busy = sync_in_progress(state)
    if not args.prepare_only and not fetch():
        return 1
    if busy:
        log("A sync is in progress: the new mail is fetched, and is prepared at the next run.")
        return 0
    prepare(state)
    save(STATE, state)
    return 0


if __name__ == "__main__":
    sys.exit(main())
