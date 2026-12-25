#!/usr/bin/env python3
"""Helper for the /sync command: the parts of a desktop sync that are not judgment.

A sync from the Claude desktop app has three kinds of work:
  1. fetching mail         mail-script/gmail_sync.py, on this computer
  2. reading the mail      Claude, in the session
  3. everything mechanical this file: which threads are new, what Claude has
                           to look at, and packing its answers for the tracker

The tracker page applies the stage, priority and todo rules itself when it
opens, so none of those rules live here.

    python3 tools/tracker_sync.py plan --contacts F --seen F --questions F --meta F
    python3 tools/tracker_sync.py select
    python3 tools/tracker_sync.py pack --user USER_ID
    python3 tools/tracker_sync.py clean

Everything it writes goes under work/, which is never committed and is
removed by "clean" together with mail-script/mail.json.
"""

from __future__ import annotations

import argparse
import json
import shutil
import sys
from datetime import date, datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MAIL = ROOT / "mail-script" / "mail.json"
WORK = ROOT / "work"
UPLOAD = WORK / "upload"

SORT_BATCH = 60            # thread previews per file Claude sorts
READ_BATCH_THREADS = 5     # threads per file Claude reads in full
READ_BATCH_CHARS = 16000
MAX_READ = 60              # threads read in full per sync; the rest wait
MAX_DRAFTS = 10
BODY_CHARS = 1800
OLDER_BODY_CHARS = 500
DOC_CHARS = 180000         # one inbox document stays well under the 256 KiB limit
FOLLOW_UP_DAYS = 4


# ---------------------------------------------------------------------------
# Small helpers
# ---------------------------------------------------------------------------

def die(message: str) -> None:
    sys.exit("tracker_sync: " + message)


def load_json(path: Path, what: str):
    if not path.exists():
        die(f"{what} is missing: {path}")
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        die(f"{what} is not valid JSON ({exc}): {path}")


def write_json(path: Path, value) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")


def read_dump(path: str | None) -> list[dict]:
    """Documents saved by the artifact tools: one JSON object per line, the
    document itself under "data". A missing or empty file means no documents."""
    if not path:
        return []
    p = Path(path)
    if not p.exists():
        die(f"saved data file not found: {path}")
    docs = []
    for line in p.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or not line.startswith("{"):
            continue
        try:
            row = json.loads(line)
        except json.JSONDecodeError:
            continue
        data = row.get("data") if isinstance(row, dict) and isinstance(row.get("data"), dict) else row
        if isinstance(data, dict):
            docs.append(data)
    return docs


def email_key(value) -> str:
    """Addresses compare without dots before the @ and without a +tag, the same
    way the tracker page compares them."""
    e = str(value or "").strip().lower()
    at = e.rfind("@")
    if at < 1:
        return e
    return e[:at].replace(".", "").split("+")[0] + e[at:]


def thread_key(thread_id) -> str:
    """Gmail names a thread in hexadecimal; the mail script writes it in decimal."""
    text = str(thread_id or "").strip()
    return format(int(text), "x") if text.isdigit() and len(text) >= 12 else text.lower()


def to_ms(iso: str) -> int:
    return int(round(datetime.fromisoformat(iso).timestamp() * 1000))


def signature(thread: dict) -> str:
    """Changes when a message is added. Must equal the page's own signature."""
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


def who(person: dict) -> str:
    name, email = (person or {}).get("name") or "", (person or {}).get("email") or ""
    return f"{name} <{email}>" if name and email else (email or name)


def days_between(a: str, b: str) -> int:
    return (date.fromisoformat(b) - date.fromisoformat(a)).days


def others_in(thread: dict) -> list[str]:
    """Every address in the thread that is not the owner's."""
    found = []
    for m in thread.get("messages") or []:
        if not m.get("is_me"):
            found.append((m.get("from") or {}).get("email"))
        for p in (m.get("to") or []) + (m.get("cc") or []):
            found.append(p.get("email"))
    for p in thread.get("participants") or []:
        if not p.get("is_me"):
            found.append(p.get("email"))
    return [e for e in found if e]


def lite(thread: dict) -> dict:
    """A thread without its message text: enough to name the sender and link to it."""
    out = {k: thread.get(k) for k in ("thread_id", "thread_url", "subject", "message_count")}
    out["messages"] = [
        {k: m.get(k) for k in ("date", "from", "to", "cc", "subject", "is_me")} | {"body": ""}
        for m in thread.get("messages") or []
    ]
    return out


# ---------------------------------------------------------------------------
# plan: which threads are new, and what Claude has to look at
# ---------------------------------------------------------------------------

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
    }
    if not them:
        item["to"] = [who(p) for p in (last.get("to") or [])[:3]]
    return item


def digest(key: str, thread: dict, entry: dict, contacts_by_email: dict) -> dict:
    msgs = (thread.get("messages") or [])[-6:]
    item = {
        "key": key,
        "subject": one_line(thread.get("subject"), 200),
        "messages": [
            {
                "me": bool(m.get("is_me")),
                "from": who(m.get("from")),
                "to": [p.get("email") for p in (m.get("to") or [])[:4]],
                "date": str(m.get("date") or "")[:10],
                "text": clip(m.get("body"), BODY_CHARS if i == len(msgs) - 1 else OLDER_BODY_CHARS),
            }
            for i, m in enumerate(msgs)
        ],
    }
    total = thread.get("message_count") or len(msgs)
    if total > len(msgs):
        item["earlier_messages_not_shown"] = total - len(msgs)
    if entry.get("force"):
        item["force"] = entry["force"]
    contact = next((contacts_by_email[email_key(e)] for e in others_in(thread) if email_key(e) in contacts_by_email), None)
    if contact:
        item["known_contact"] = {
            "name": contact.get("name"), "company": contact.get("company"),
            "kind": contact.get("kind") or "person", "stage": contact.get("stage"),
        }
        notes = [n.get("text") for n in contact.get("owner_notes") or [] if n.get("text")]
        if notes:
            item["notes"] = notes[-6:]
        request = contact.get("draft_request") or {}
        if request.get("instructions"):
            item["rewrite_request"] = request["instructions"]
    return item


def write_read_batches(state: dict, mail_by_key: dict, contacts_by_email: dict) -> int:
    for old in WORK.glob("read-*.json"):
        old.unlink()
    keys = [k for k, e in state["threads"].items() if e["decision"] == "read"]
    keys.sort(key=lambda k: to_ms(mail_by_key[k]["messages"][-1]["date"]), reverse=True)
    waiting = keys[MAX_READ:]
    for key in waiting:
        state["threads"][key]["decision"] = "later"
    batches, current, size = [], [], 0
    for key in keys[:MAX_READ]:
        item = digest(key, mail_by_key[key], state["threads"][key], contacts_by_email)
        length = len(json.dumps(item, ensure_ascii=False))
        if current and (len(current) >= READ_BATCH_THREADS or size + length > READ_BATCH_CHARS):
            batches.append(current)
            current, size = [], 0
        current.append(item)
        size += length
    if current:
        batches.append(current)
    for i, batch in enumerate(batches, 1):
        write_json(WORK / f"read-{i:02d}.json", batch)
    state["read_files"] = len(batches)
    state["left_for_later"] = len(waiting)
    return len(batches)


def drafts_needed(contacts: list[dict], state: dict, today: str) -> list[dict]:
    """People who are owed a draft that no thread in this sync will produce:
    a follow-up that came due, or a rewrite the owner asked for."""
    reading = {k for k, e in state["threads"].items() if e["decision"] == "read"}
    out = []
    for c in contacts:
        if c.get("stage") == "closed" or (c.get("kind") or "person") != "person":
            continue
        key = thread_key(c.get("thread_id")) if c.get("thread_id") else ""
        if key and key in reading:
            continue
        request = (c.get("draft_request") or {}).get("instructions")
        snoozed = bool(c.get("respond_on")) and c["respond_on"] > today
        due = (
            c.get("last_touch_by") == "me" and c.get("last_touch") and not c.get("draft_reply") and not snoozed
            and days_between(c["last_touch"], today) >= FOLLOW_UP_DAYS and c.get("stage") != "call_scheduled"
        )
        if not request and not due:
            continue
        last = c.get("last_message") or {}
        item = {
            "contact_id": c["id"], "name": c.get("name"), "company": c.get("company"), "role": c.get("role"),
            "why": "the owner asked for a rewrite" if request else "a follow-up is due",
            "days_since_last_message": days_between(c["last_touch"], today) if c.get("last_touch") else None,
            "last_message": {"from": last.get("from"), "text": last.get("excerpt")} if last else None,
            "history": [h.get("event") for h in (c.get("history") or [])[-5:]],
            "notes": [n.get("text") for n in (c.get("owner_notes") or [])[-5:]],
        }
        if request:
            item["rewrite_request"] = request
            if c.get("draft_reply"):
                item["current_draft"] = c["draft_reply"]
        out.append(item)
    return out[:MAX_DRAFTS]


def cmd_plan(args) -> None:
    mail = load_json(Path(args.mail), "the mail file (run mail-script/gmail_sync.py first)")
    threads = mail.get("threads") or []
    contacts = read_dump(args.contacts)
    questions = read_dump(args.questions)
    meta_docs = read_dump(args.meta)
    meta = meta_docs[0] if meta_docs else {}
    seen = {}
    for bucket in read_dump(args.seen):
        seen.update(bucket.get("threads") or {})
    today = date.today().isoformat()

    contacts_by_email = {email_key(c["email"]): c for c in contacts if c.get("email")}
    blocked = set(meta.get("not_recruiting") or [])
    forced = {}
    for q in questions:
        if q.get("status") != "open" or not q.get("answer"):
            continue
        if q.get("answer") == "skip" and q.get("sender_email"):
            blocked.add(email_key(q["sender_email"]))
        elif q.get("answer") in ("track", "other_todo") and q.get("thread_id") and q.get("kind") != "closed_owner_wrote":
            forced[thread_key(q["thread_id"])] = {"force": "recruiting" if q["answer"] == "track" else "other_todo", "question": q["id"]}
    rewrite_threads = {thread_key(c["thread_id"]) for c in contacts if c.get("thread_id") and (c.get("draft_request") or {}).get("instructions") and c.get("stage") != "closed"}

    if WORK.exists():
        shutil.rmtree(WORK)
    WORK.mkdir(parents=True)
    state = {"today": today, "account": (mail.get("account") or "").lower(), "threads": {}, "unchanged": 0,
             "contacts_file": args.contacts}
    my_name = None
    to_sort = []
    for thread in threads:
        msgs = thread.get("messages") or []
        if not msgs:
            continue
        key = thread_key(thread.get("thread_id"))
        for m in msgs:
            if m.get("is_me") and (m.get("from") or {}).get("name") and "@" not in m["from"]["name"]:
                my_name = my_name or m["from"]["name"]
        sig = signature(thread)
        entry = {"sig": sig}
        if key in forced:
            entry.update(decision="read", **forced[key])
        elif key in rewrite_threads:
            entry.update(decision="read")
        elif (seen.get(key) or {}).get("s") == sig:
            state["unchanged"] += 1
            continue
        else:
            others = [email_key(e) for e in others_in(thread)]
            senders = [email_key((m.get("from") or {}).get("email")) for m in msgs if not m.get("is_me")]
            if any(e in contacts_by_email for e in others):
                entry.update(decision="read")
            elif senders and all(e in blocked for e in senders):
                entry.update(decision="skip", why="you said not recruiting")
            else:
                entry.update(decision="sort")
                to_sort.append(preview(key, thread))
        state["threads"][key] = entry
    state["my_name"] = my_name

    for i in range(0, len(to_sort), SORT_BATCH):
        write_json(WORK / f"sort-{i // SORT_BATCH + 1:02d}.json", to_sort[i:i + SORT_BATCH])
    state["sort_files"] = (len(to_sort) + SORT_BATCH - 1) // SORT_BATCH
    mail_by_key = {thread_key(t.get("thread_id")): t for t in threads}
    if not to_sort:
        write_read_batches(state, mail_by_key, contacts_by_email)
    needed = drafts_needed(contacts, state, today)
    if needed:
        write_json(WORK / "drafts-needed.json", needed)
    state["drafts_needed"] = len(needed)
    write_json(WORK / "state.json", state)

    print(f"Threads in the mail file: {len(threads)}. Unchanged since the last sync: {state['unchanged']}.")
    if to_sort:
        print(f"SORT: {len(to_sort)} new threads to label, in work/sort-01.json to work/sort-{state['sort_files']:02d}.json.")
        print("Write work/labels.json, then run: python3 tools/tracker_sync.py select")
    else:
        print("SORT: nothing to label.")
        report_read(state)


def report_read(state: dict) -> None:
    if state.get("read_files"):
        print(f"READ: threads to read in full, in work/read-01.json to work/read-{state['read_files']:02d}.json. Write work/readings.json.")
    else:
        print("READ: nothing to read in full.")
    if state.get("left_for_later"):
        print(f"{state['left_for_later']} more threads wait for the next sync.")
    if state.get("drafts_needed"):
        print(f"DRAFTS: {state['drafts_needed']} drafts to write, listed in work/drafts-needed.json. Write work/drafts.json.")
    print("Then run: python3 tools/tracker_sync.py pack --user <your id>")


# ---------------------------------------------------------------------------
# select: after Claude has labelled the new threads
# ---------------------------------------------------------------------------

def cmd_select(args) -> None:
    state = load_json(WORK / "state.json", "the plan (run plan first)")
    labels = load_json(WORK / "labels.json", "work/labels.json")
    if isinstance(labels, list):
        labels = {str(row.get("key")): row for row in labels if isinstance(row, dict)}
    mail = load_json(Path(args.mail), "the mail file")
    mail_by_key = {thread_key(t.get("thread_id")): t for t in mail.get("threads") or []}
    counts = {"recruiting": 0, "other_todo": 0, "ask": 0, "skip": 0, "unlabelled": 0}
    for key, entry in state["threads"].items():
        if entry["decision"] != "sort":
            continue
        row = labels.get(key)
        label = row.get("label") if isinstance(row, dict) else row
        why = one_line(row.get("why"), 80) if isinstance(row, dict) else ""
        if label in ("recruiting", "other_todo"):
            entry.update(decision="read", hint=label)
        elif label == "ask":
            entry.update(decision="ask", why=why or "A personal email that may or may not be recruiting mail.")
        elif label == "skip":
            entry.update(decision="skip", why=why or "nothing to track")
        else:
            # No label: left alone, so the next sync looks at it again.
            entry.update(decision="unlabelled")
            label = "unlabelled"
        counts[label] += 1
    contacts = read_dump(state.get("contacts_file"))
    write_read_batches(state, mail_by_key, {email_key(c["email"]): c for c in contacts if c.get("email")})
    write_json(WORK / "state.json", state)
    print("Labels read: " + ", ".join(f"{n} {name}" for name, n in counts.items() if n) + ".")
    if counts["unlabelled"]:
        print(f"{counts['unlabelled']} threads had no label in work/labels.json and will be looked at again next time.")
    report_read(state)


# ---------------------------------------------------------------------------
# pack: Claude's answers, packed for the tracker
# ---------------------------------------------------------------------------

def cmd_pack(args) -> None:
    state = load_json(WORK / "state.json", "the plan (run plan first)")
    mail = load_json(Path(args.mail), "the mail file")
    mail_by_key = {thread_key(t.get("thread_id")): t for t in mail.get("threads") or []}
    readings = load_json(WORK / "readings.json", "work/readings.json") if (WORK / "readings.json").exists() else {}
    if isinstance(readings, list):
        readings = {str(row.get("key")): row for row in readings if isinstance(row, dict)}
    drafts = load_json(WORK / "drafts.json", "work/drafts.json") if (WORK / "drafts.json").exists() else {}
    if isinstance(drafts, list):
        drafts = {str(row.get("contact_id")): row.get("draft") for row in drafts if isinstance(row, dict)}

    items, asks, skips, missing = [], [], [], 0
    for key, entry in state["threads"].items():
        thread = mail_by_key.get(key)
        if not thread:
            continue
        last = thread["messages"][-1]["date"]
        count = thread.get("message_count") or len(thread["messages"])
        if entry["decision"] == "read":
            reading = readings.get(key)
            if not isinstance(reading, dict) or not reading.get("type"):
                missing += 1
                continue
            item = {"thread": thread, "reading": reading}
            if entry.get("force"):
                item["force"] = entry["force"]
            if entry.get("question"):
                item["question"] = entry["question"]
            items.append(item)
        elif entry["decision"] == "ask":
            asks.append({"thread": lite(thread), "why": entry.get("why")})
        elif entry["decision"] == "skip":
            skips.append([key, count, last, entry.get("why") or "nothing to track"])

    draft_rows = [{"contact_id": cid, "draft": text} for cid, text in drafts.items() if isinstance(text, str) and text.strip()]

    run = datetime.now().strftime("%Y%m%dT%H%M%S")
    base = {"run": run, "created": state["today"], "account": state.get("account") or None, "my_name": state.get("my_name"), "source": "desktop"}
    docs, current, size = [], [], 0
    for item in items:
        length = len(json.dumps(item, ensure_ascii=False))
        if current and size + length > DOC_CHARS:
            docs.append(current)
            current, size = [], 0
        current.append(item)
        size += length
    if current or not docs:
        docs.append(current)

    if UPLOAD.exists():
        shutil.rmtree(UPLOAD)
    UPLOAD.mkdir(parents=True)
    uploads = []
    for i, chunk in enumerate(docs, 1):
        doc_id = f"in_{run}_{i:02d}"
        doc = dict(base, id=doc_id, items=chunk, asks=[], skips=[], drafts=[])
        if i == len(docs):
            # The small lists ride on the last document, applied after every thread.
            doc.update(asks=asks, skips=skips, drafts=draft_rows)
        path = UPLOAD / f"{doc_id}.json"
        path.write_text(json.dumps(doc, ensure_ascii=False) + "\n", encoding="utf-8")
        uploads.append({"op": "set", "path": f"data/users/{args.user}/lists/inbox/{doc_id}", "file_path": str(path)})
    nothing = not (items or asks or skips or draft_rows)
    if nothing:
        shutil.rmtree(UPLOAD)
        uploads = []
    write_json(WORK / "upload.json", uploads)

    with_draft = sum(1 for item in items if isinstance(item["reading"].get("draft"), str) and item["reading"]["draft"].strip())
    print(f"Packed: {len(items)} threads read, {with_draft} of them with a draft, {len(asks)} questions, "
          f"{len(skips)} skipped, {len(draft_rows)} more drafts for people with no new mail.")
    if missing:
        print(f"{missing} threads had no reading in work/readings.json and will be looked at again next time.")
    if nothing:
        print("NOTHING TO UPLOAD: there is nothing new for the tracker.")
        return
    print(f"UPLOAD: {len(uploads)} document(s). Pass these entries to the artifact tool that writes documents from files, at most 20 per call:")
    print(json.dumps(uploads, indent=1))


def cmd_fetch(args) -> None:
    """Run the mail script, so that a sync never has to name the mail folder itself."""
    import subprocess
    if not (ROOT / "mail-script" / ".env").exists():
        sys.exit("The Gmail sign-in is not set up yet. Run: python3 tools/setup_signin.py")
    command = [sys.executable, str(ROOT / "mail-script" / "gmail_sync.py"), "--quiet"]
    if args.days:
        command += ["--days", str(args.days)]
    done = subprocess.run(command, cwd=str(ROOT))
    if done.returncode != 0:
        sys.exit("The mail could not be fetched. If the address or app password is wrong, run: "
                 "python3 tools/setup_signin.py --again")
    print("FETCHED the mail from Gmail.")


def cmd_clean(args) -> None:
    removed = []
    if WORK.exists():
        shutil.rmtree(WORK)
        removed.append("work/")
    if MAIL.exists():
        MAIL.unlink()
        removed.append("mail-script/mail.json")
    print("Removed: " + (", ".join(removed) if removed else "nothing to remove") + ".")


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Mechanical steps of a desktop sync for the recruiting tracker")
    sub = parser.add_subparsers(dest="command", required=True)
    plan = sub.add_parser("plan", help="work out which threads are new")
    for name in ("contacts", "seen", "questions", "meta"):
        plan.add_argument("--" + name, help=f"file of the tracker's saved {name}, as the artifact tools saved it")
    plan.add_argument("--mail", default=str(MAIL))
    plan.set_defaults(run=cmd_plan)
    select = sub.add_parser("select", help="after labelling: choose the threads to read in full")
    select.add_argument("--mail", default=str(MAIL))
    select.set_defaults(run=cmd_select)
    pack = sub.add_parser("pack", help="pack the readings for the tracker")
    pack.add_argument("--user", required=True, help="your id in the tracker's data, from the artifact tools")
    pack.add_argument("--mail", default=str(MAIL))
    pack.set_defaults(run=cmd_pack)
    fetch = sub.add_parser("fetch", help="fetch recent mail from Gmail with the mail script")
    fetch.add_argument("--days", type=int, help="how many days back to read (default 14)")
    fetch.set_defaults(run=cmd_fetch)
    clean = sub.add_parser("clean", help="remove the mail file and the work folder")
    clean.set_defaults(run=cmd_clean)
    args = parser.parse_args(argv)
    args.run(args)
    return 0


if __name__ == "__main__":
    sys.exit(main())
