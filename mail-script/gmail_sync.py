#!/usr/bin/env python3
"""Pull recent Gmail threads over IMAP and write mail.json.

This is the mail source for people whose Claude account cannot use the Gmail
connector. It runs on your own computer, signs in to Gmail with your address
and an app password, and writes one file next to this script. You then choose
that file in the tracker page. The password never leaves your computer.

Setup, once:
    1. In your Google Account, turn on 2-Step Verification and create an app
       password (Security, 2-Step Verification, App passwords).
    2. Copy .env.example to .env in this folder and fill in your Gmail address
       and the 16 character app password.

Each time you want to sync:
    python3 mail-script/gmail_sync.py            # the last 14 days
    python3 mail-script/gmail_sync.py --days 7   # another window

It only reads. Nothing in the mailbox is sent, changed, labelled or deleted.
Delete mail.json after you have used it: it holds the text of your mail.
"""

from __future__ import annotations

import argparse
import imaplib
import json
import os
import re
import socket
import ssl
import sys
from datetime import datetime, timedelta, timezone
from email import message_from_bytes
from email.header import decode_header, make_header
from email.message import Message
from email.utils import getaddresses, parsedate_to_datetime
from html.parser import HTMLParser
from pathlib import Path

try:
    from dotenv import load_dotenv
except ImportError:  # python-dotenv not installed: read .env ourselves, never override the environment
    def load_dotenv(path):
        path = Path(path)
        if not path.exists():
            return False
        for line in path.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, value = line.split("=", 1)
            key = key.strip()
            value = value.strip().strip('"').strip("'")
            if key and key not in os.environ:
                os.environ[key] = value
        return True

REPO_ROOT = Path(__file__).resolve().parent
ENV_PATH = REPO_ROOT / ".env"
CONFIG_PATH = REPO_ROOT / "config.json"  # optional: overrides the defaults below
OUTPUT_PATH = REPO_ROOT / "mail.json"

IMAP_HOST = "imap.gmail.com"
IMAP_PORT = 993
IMAP_TIMEOUT = 90
FETCH_CHUNK = 200
MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

DEFAULT_CONFIG = {
    "days_back": 14,
    "mailbox": "[Gmail]/All Mail",
    "messages_per_thread": 4,
    "body_max_chars": 2000,
    "my_addresses": [],
}

HEADER_FIELDS = "FROM TO CC SUBJECT DATE MESSAGE-ID"
META_QUERY = f"(UID X-GM-THRID X-GM-MSGID INTERNALDATE BODY.PEEK[HEADER.FIELDS ({HEADER_FIELDS})])"
BODY_QUERY = "(UID BODY.PEEK[])"

UID_RE = re.compile(r"\bUID (\d+)")
THRID_RE = re.compile(r"X-GM-THRID (\d+)")
MSGID_RE = re.compile(r"X-GM-MSGID (\d+)")
INTERNALDATE_RE = re.compile(
    r'INTERNALDATE "(\d{1,2})-([A-Za-z]{3})-(\d{4}) (\d\d):(\d\d):(\d\d) ([+-])(\d\d)(\d\d)"'
)
LIST_RE = re.compile(r'^\((?P<flags>[^)]*)\) (?:"(?P<delim>[^"]*)"|NIL) (?P<name>.+)$')

# Where a reply stops being new text and starts quoting the previous message.
QUOTE_MARKERS = [
    re.compile(r"^On .{0,200}?wrote:\s*$", re.MULTILINE | re.DOTALL),
    re.compile(r"^-{2,}\s*Original Message\s*-{2,}\s*$", re.MULTILINE | re.IGNORECASE),
    re.compile(r"^-{2,}\s*Forwarded message\s*-{2,}\s*$", re.MULTILINE | re.IGNORECASE),
    re.compile(r"^_{8,}\s*$", re.MULTILINE),
    re.compile(r"^From: .+\n(?:Sent|Date): .+\n", re.MULTILINE),
]


# ---------------------------------------------------------------------------
# Config and credentials
# ---------------------------------------------------------------------------

def load_config() -> dict:
    config = dict(DEFAULT_CONFIG)
    if CONFIG_PATH.exists():
        try:
            with open(CONFIG_PATH, encoding="utf-8") as fh:
                loaded = json.load(fh)
        except json.JSONDecodeError as exc:
            sys.exit(f"config.json is not valid JSON: {exc}")
        if not isinstance(loaded, dict):
            sys.exit("config.json must contain a JSON object")
        config.update(loaded)
    try:
        config["days_back"] = int(config["days_back"])
        config["messages_per_thread"] = max(1, int(config["messages_per_thread"]))
        config["body_max_chars"] = max(1, int(config["body_max_chars"]))
    except (TypeError, ValueError):
        sys.exit("config.json: days_back, messages_per_thread and body_max_chars must be integers")
    if config["days_back"] < 1:
        sys.exit("config.json: days_back must be at least 1")
    if not isinstance(config["my_addresses"], list):
        sys.exit("config.json: my_addresses must be a list of email addresses")
    return config


def load_credentials() -> tuple[str, str]:
    # load_dotenv never overrides variables that are already in the environment,
    # so a CI secret or an exported variable also works.
    load_dotenv(ENV_PATH)
    address = (os.environ.get("GMAIL_ADDRESS") or "").strip()
    password = (os.environ.get("GMAIL_APP_PASSWORD") or "").strip()
    if not address or not password:
        sys.exit(
            "GMAIL_ADDRESS and GMAIL_APP_PASSWORD are not set. Copy .env.example to .env in the "
            "mail-script folder and fill them in (see README.md), or set them as environment variables."
        )
    return address, password


# ---------------------------------------------------------------------------
# Header and body decoding
# ---------------------------------------------------------------------------

def decode_text(value) -> str:
    """Decode an RFC 2047 header value into a plain string."""
    if value is None:
        return ""
    try:
        text = str(make_header(decode_header(str(value))))
    except Exception:
        text = str(value)
    return re.sub(r"\s+", " ", text).strip()


def parse_addresses(values) -> list[tuple[str, str]]:
    """Return (name, email) pairs from a list of raw header values."""
    out = []
    for name, addr in getaddresses([str(v) for v in values if v]):
        addr = addr.strip().lower()
        if not addr or "@" not in addr:
            continue
        out.append((decode_text(name), addr))
    return out


class _HtmlToText(HTMLParser):
    SKIP = {"script", "style", "head", "title", "template"}
    BLOCK = {
        "p", "div", "br", "tr", "li", "ul", "ol", "h1", "h2", "h3", "h4", "h5", "h6",
        "blockquote", "pre", "table", "section", "article", "header", "footer", "hr",
    }

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self._chunks: list[str] = []
        self._skip = 0

    def handle_starttag(self, tag, attrs):
        if tag in self.SKIP:
            self._skip += 1
        elif tag in self.BLOCK:
            self._chunks.append("\n")

    def handle_endtag(self, tag):
        if tag in self.SKIP:
            self._skip = max(0, self._skip - 1)
        elif tag in self.BLOCK:
            self._chunks.append("\n")

    def handle_data(self, data):
        if not self._skip:
            self._chunks.append(data)

    def text(self) -> str:
        return "".join(self._chunks)


def html_to_text(markup: str) -> str:
    parser = _HtmlToText()
    try:
        parser.feed(markup)
        parser.close()
        text = parser.text()
    except Exception:
        text = re.sub(r"<[^>]+>", " ", markup)
    return text


def normalise_whitespace(text: str) -> str:
    text = text.replace("\r\n", "\n").replace("\r", "\n").replace("\xa0", " ")
    text = re.sub(r"[ \t\f\v]+", " ", text)
    text = re.sub(r" *\n *", "\n", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


def decode_part(part: Message) -> str:
    payload = part.get_payload(decode=True)
    if payload is None:
        return ""
    charset = part.get_content_charset() or "utf-8"
    for candidate in (charset, "utf-8", "latin-1"):
        try:
            return payload.decode(candidate)
        except (LookupError, UnicodeDecodeError):
            continue
    return payload.decode("utf-8", errors="replace")


def extract_body(msg: Message) -> str:
    """Plain-text body of a message, preferring text/plain over text/html."""
    plain: list[str] = []
    html_parts: list[str] = []
    for part in msg.walk():
        if part.is_multipart():
            continue
        # get_content_disposition() rather than a string method on the raw
        # header: when a filename in the header holds non-ASCII bytes, the
        # parser hands back an email.header.Header object, not a str, and
        # .lower() on it crashed the whole run (AttributeError).
        if part.get_content_disposition() == "attachment":
            continue
        content_type = part.get_content_type()
        if content_type == "text/plain":
            plain.append(decode_part(part))
        elif content_type == "text/html":
            html_parts.append(decode_part(part))
    if any(p.strip() for p in plain):
        text = "\n\n".join(p for p in plain if p.strip())
    elif html_parts:
        text = html_to_text("\n".join(html_parts))
    else:
        return ""
    return normalise_whitespace(text)


def strip_quoted(text: str) -> str:
    """Drop quoted earlier messages so the 2000 chars go to the new text."""
    cut = len(text)
    for pattern in QUOTE_MARKERS:
        match = pattern.search(text)
        if match and match.start() < cut:
            cut = match.start()
    head = text[:cut]
    lines = [line for line in head.splitlines() if not line.lstrip().startswith(">")]
    stripped = "\n".join(lines).strip()
    return stripped if stripped else text.strip()


# ---------------------------------------------------------------------------
# Dates
# ---------------------------------------------------------------------------

def parse_internal_date(meta: str) -> datetime | None:
    match = INTERNALDATE_RE.search(meta)
    if not match:
        return None
    day, mon, year, hh, mm, ss, sign, tz_h, tz_m = match.groups()
    try:
        month = MONTHS.index(mon.title()) + 1
    except ValueError:
        return None
    offset = timedelta(hours=int(tz_h), minutes=int(tz_m))
    if sign == "-":
        offset = -offset
    try:
        return datetime(int(year), month, int(day), int(hh), int(mm), int(ss), tzinfo=timezone(offset))
    except ValueError:
        return None


def parse_header_date(value, fallback: datetime | None) -> datetime:
    parsed = None
    if value:
        try:
            parsed = parsedate_to_datetime(str(value))
        except (TypeError, ValueError, IndexError):
            parsed = None
    if parsed is None:
        parsed = fallback or datetime.now(timezone.utc)
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc)


def imap_since(days_back: int) -> tuple[str, datetime]:
    since = datetime.now(timezone.utc) - timedelta(days=days_back)
    # IMAP wants an English three letter month, independent of locale.
    return f"{since.day:02d}-{MONTHS[since.month - 1]}-{since.year}", since


# ---------------------------------------------------------------------------
# IMAP
# ---------------------------------------------------------------------------

def connect(address: str, password: str) -> imaplib.IMAP4_SSL:
    try:
        conn = imaplib.IMAP4_SSL(
            IMAP_HOST, IMAP_PORT, ssl_context=ssl.create_default_context(), timeout=IMAP_TIMEOUT
        )
    except (socket.gaierror, socket.timeout, OSError) as exc:
        sys.exit(f"Could not reach {IMAP_HOST}:{IMAP_PORT}: {exc}")
    try:
        conn.login(address, password)
    except imaplib.IMAP4.error as exc:
        sys.exit(
            "Gmail rejected the login. Check GMAIL_ADDRESS, use a 16 character app password "
            "(Google Account > Security > 2-Step Verification > App passwords) and make sure IMAP "
            f"is enabled in Gmail settings. Server said: {exc}"
        )
    return conn


def quote_mailbox(name: str) -> str:
    return '"' + name.replace("\\", "\\\\").replace('"', '\\"') + '"'


def parse_list_line(raw) -> tuple[str, str] | None:
    line = raw.decode("utf-8", errors="replace") if isinstance(raw, bytes) else str(raw)
    match = LIST_RE.match(line.strip())
    if not match:
        return None
    name = match.group("name").strip()
    if name.startswith('"') and name.endswith('"'):
        name = name[1:-1].replace('\\"', '"').replace("\\\\", "\\")
    return match.group("flags"), name


def select_mailbox(conn: imaplib.IMAP4_SSL, preferred: str) -> str:
    status, _ = conn.select(quote_mailbox(preferred), readonly=True)
    if status == "OK":
        return preferred
    # Accounts in other languages name the folder differently; find the one flagged \All.
    status, boxes = conn.list()
    if status == "OK":
        for raw in boxes or []:
            parsed = parse_list_line(raw)
            if not parsed:
                continue
            flags, name = parsed
            if "\\All" in flags and conn.select(quote_mailbox(name), readonly=True)[0] == "OK":
                return name
    sys.exit(
        f'Could not open mailbox "{preferred}". Set "mailbox" in config.json to your All Mail '
        "folder name, or enable "'"Show in IMAP"'" for All Mail under Gmail settings > Labels."
    )


def search_threads(conn: imaplib.IMAP4_SSL, thread_ids: list[str]) -> list[str]:
    """UIDs of every message in the given Gmail threads (decimal X-GM-THRID)."""
    uids: list[str] = []
    for thread_id in thread_ids:
        status, data = conn.uid("SEARCH", None, "X-GM-THRID", thread_id)
        if status != "OK":
            sys.exit(f"IMAP SEARCH for thread {thread_id} failed: {data}")
        uids.extend(u.decode() for u in (data[0].split() if data and data[0] else []))
    return uids


def search_since(conn: imaplib.IMAP4_SSL, days_back: int) -> tuple[list[str], datetime]:
    date_str, since = imap_since(days_back)
    status, data = conn.uid("SEARCH", None, "SINCE", date_str)
    if status != "OK":
        sys.exit(f"IMAP SEARCH failed: {data}")
    uids = data[0].split() if data and data[0] else []
    return [u.decode() for u in uids], since


def iter_fetch_items(data):
    """Yield (meta_text, literal_bytes) for each message in a FETCH response.

    imaplib returns a flat list where each message is a (meta, literal) tuple,
    usually followed by a bytes item holding the closing paren and any
    attributes the server sent after the literal.
    """
    pending = None
    for item in data:
        if isinstance(item, tuple) and len(item) >= 2:
            if pending:
                yield pending[0], pending[1]
            meta = item[0].decode("latin-1", errors="replace") if isinstance(item[0], bytes) else str(item[0])
            pending = [meta, item[1]]
        elif isinstance(item, bytes) and pending is not None:
            pending[0] += " " + item.decode("latin-1", errors="replace")
    if pending:
        yield pending[0], pending[1]


def fetch_chunks(conn: imaplib.IMAP4_SSL, uids: list[str], query: str):
    for start in range(0, len(uids), FETCH_CHUNK):
        chunk = uids[start:start + FETCH_CHUNK]
        status, data = conn.uid("FETCH", ",".join(chunk), query)
        if status != "OK":
            sys.exit(f"IMAP FETCH failed: {data}")
        yield from iter_fetch_items(data)


def parse_meta(meta: str, header_bytes: bytes) -> dict | None:
    uid = UID_RE.search(meta)
    thrid = THRID_RE.search(meta)
    if not uid or not thrid:
        return None
    msgid = MSGID_RE.search(meta)
    headers = message_from_bytes(header_bytes or b"")
    senders = parse_addresses(headers.get_all("From", []))
    sender = senders[0] if senders else ("", "")
    return {
        "uid": uid.group(1),
        "thread_id": thrid.group(1),
        "gm_msgid": msgid.group(1) if msgid else None,
        "message_id": decode_text(headers.get("Message-ID")) or None,
        "subject": decode_text(headers.get("Subject")),
        "from": sender,
        "to": parse_addresses(headers.get_all("To", [])),
        "cc": parse_addresses(headers.get_all("Cc", [])),
        "date": parse_header_date(headers.get("Date"), parse_internal_date(meta)),
    }


def fetch_metadata(conn: imaplib.IMAP4_SSL, uids: list[str]) -> list[dict]:
    messages = []
    for meta, payload in fetch_chunks(conn, uids, META_QUERY):
        parsed = parse_meta(meta, payload)
        if parsed:
            messages.append(parsed)
    return messages


def group_threads(messages: list[dict]) -> dict[str, list[dict]]:
    threads: dict[str, list[dict]] = {}
    for msg in messages:
        threads.setdefault(msg["thread_id"], []).append(msg)
    for msgs in threads.values():
        msgs.sort(key=lambda m: (m["date"], int(m["uid"])))
    return threads


def fetch_bodies(conn: imaplib.IMAP4_SSL, threads: dict[str, list[dict]], config: dict) -> None:
    per_thread = config["messages_per_thread"]
    max_chars = config["body_max_chars"]
    wanted = {m["uid"]: m for msgs in threads.values() for m in msgs[-per_thread:]}
    for meta, payload in fetch_chunks(conn, list(wanted), BODY_QUERY):
        uid = UID_RE.search(meta)
        if not uid or uid.group(1) not in wanted:
            continue
        msg = wanted[uid.group(1)]
        body = strip_quoted(extract_body(message_from_bytes(payload or b"")))
        msg["body_truncated"] = len(body) > max_chars
        msg["body"] = body[:max_chars]
    # A message whose body fetch failed still gets the keys so consumers can rely on them.
    for msg in wanted.values():
        msg.setdefault("body", "")
        msg.setdefault("body_truncated", False)


# ---------------------------------------------------------------------------
# Output
# ---------------------------------------------------------------------------

def address_dict(pair: tuple[str, str]) -> dict:
    return {"name": pair[0], "email": pair[1]}


def thread_url(thread_id: str, account: str) -> str:
    # authuser picks the account by address, so the link works however many
    # Google accounts are signed in to the browser. /u/0/ would only ever open
    # the first one.
    return f"https://mail.google.com/mail/?authuser={account}#all/{int(thread_id):x}"


def build_thread(thread_id: str, msgs: list[dict], me: set[str], per_thread: int, account: str) -> dict:
    last = msgs[-1]
    participants: dict[str, str] = {}
    for msg in msgs:
        for name, addr in [msg["from"], *msg["to"], *msg["cc"]]:
            if addr not in participants or (name and not participants[addr]):
                participants[addr] = name
    subject = last["subject"] or msgs[0]["subject"] or "(no subject)"
    return {
        "thread_id": thread_id,
        "thread_url": thread_url(thread_id, account),
        "subject": subject,
        "participants": [{"name": name, "email": addr, "is_me": addr in me} for addr, name in participants.items()],
        "message_count": len(msgs),
        "first_message_date": msgs[0]["date"].isoformat(),
        "last_message_date": last["date"].isoformat(),
        "last_sender": address_dict(last["from"]),
        "last_sender_is_me": last["from"][1] in me,
        "messages": [
            {
                "uid": m["uid"],
                "gm_msgid": m["gm_msgid"],
                "message_id": m["message_id"],
                "date": m["date"].isoformat(),
                "from": address_dict(m["from"]),
                "to": [address_dict(p) for p in m["to"]],
                "cc": [address_dict(p) for p in m["cc"]],
                "subject": m["subject"],
                "is_me": m["from"][1] in me,
                "body": m.get("body", ""),
                "body_truncated": m.get("body_truncated", False),
            }
            for m in msgs[-per_thread:]
        ],
    }


def merge_threads(existing: dict | None, fetched: list[dict]) -> dict | None:
    """Replace or add the fetched threads in an existing mail.json payload.

    Returns the merged payload, or None when there is nothing usable to merge
    into (no file, or not a payload this script wrote), so the caller writes
    the fetched threads on their own.
    """
    if not isinstance(existing, dict) or not isinstance(existing.get("threads"), list):
        return None
    by_id = {t.get("thread_id"): t for t in existing["threads"] if isinstance(t, dict)}
    for thread in fetched:
        by_id[thread["thread_id"]] = thread
    threads = sorted(by_id.values(), key=lambda t: t.get("last_message_date") or "", reverse=True)
    merged = dict(existing)
    merged["threads"] = threads
    merged["thread_count"] = len(threads)
    merged["message_count"] = sum(int(t.get("message_count") or 0) for t in threads)
    merged["full_threads"] = sorted(set(existing.get("full_threads") or []) | {t["thread_id"] for t in fetched})
    return merged


def read_existing_output() -> dict | None:
    if not OUTPUT_PATH.exists():
        return None
    try:
        with open(OUTPUT_PATH, encoding="utf-8") as fh:
            return json.load(fh)
    except (json.JSONDecodeError, OSError):
        return None


def write_output(payload: dict) -> None:
    OUTPUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    tmp = OUTPUT_PATH.with_suffix(".json.tmp")
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(payload, fh, indent=2, ensure_ascii=False)
        fh.write("\n")
    tmp.replace(OUTPUT_PATH)


def print_summary(payload: dict) -> None:
    threads = payload["threads"]
    print(
        f"Synced {payload['mailbox']}: {payload['thread_count']} threads, "
        f"{payload['message_count']} messages since {payload['since']} ({payload['days_back']} days)."
    )
    try:
        shown = OUTPUT_PATH.relative_to(REPO_ROOT)
    except ValueError:
        shown = OUTPUT_PATH
    print(f"Wrote {shown}")
    if threads:
        print("Example subjects:")
        for thread in threads[:3]:
            print(f"  - {thread['subject']}")


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------

def parse_args(argv=None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Pull recent Gmail threads into mail.json")
    parser.add_argument("--days", type=int, help="how many days back to read (default 14)")
    parser.add_argument("--quiet", action="store_true", help="do not print a summary")
    parser.add_argument(
        "--thread", action="append", dest="threads", metavar="THREAD_ID",
        help="fetch every message of this Gmail thread (decimal thread id), whatever its age, "
             "and merge it into mail.json; repeat for several threads",
    )
    args = parser.parse_args(argv)
    for thread_id in args.threads or []:
        if not thread_id.isdigit():
            parser.error(f"--thread wants the decimal Gmail thread id, got {thread_id!r}")
    return args


def main(argv=None) -> int:
    args = parse_args(argv)
    config = load_config()
    days_back = args.days if args.days else config["days_back"]
    if days_back < 1:
        sys.exit("--days must be at least 1")
    address, password = load_credentials()
    me = {address.lower()} | {str(a).strip().lower() for a in config["my_addresses"] if a}
    thread_mode = bool(args.threads)

    conn = connect(address, password)
    try:
        mailbox = select_mailbox(conn, config["mailbox"])
        if thread_mode:
            uids = search_threads(conn, args.threads)
            since = None
        else:
            uids, since = search_since(conn, days_back)
        messages = fetch_metadata(conn, uids)
        threads = group_threads(messages)
        if thread_mode:
            # The whole conversation is the point: every message, bodies included.
            config = dict(config, messages_per_thread=max([len(m) for m in threads.values()] + [1]))
        fetch_bodies(conn, threads, config)
    except (imaplib.IMAP4.abort, socket.timeout, OSError) as exc:
        sys.exit(f"IMAP connection failed part way through: {exc}")
    finally:
        try:
            conn.logout()
        except Exception:
            pass

    built = [build_thread(tid, msgs, me, config["messages_per_thread"], address) for tid, msgs in threads.items()]
    built.sort(key=lambda t: t["last_message_date"], reverse=True)
    missing: list[str] = []
    if thread_mode:
        missing = sorted(set(args.threads) - set(threads))
        if missing:
            print(f"Not found in {mailbox}: thread id(s) {', '.join(missing)}", file=sys.stderr)
        merged = merge_threads(read_existing_output(), built)
        if merged is not None:
            write_output(merged)
            if not args.quiet:
                print(f"Merged {len(built)} full thread(s) into {OUTPUT_PATH.relative_to(REPO_ROOT)} "
                      f"({merged['thread_count']} threads in the file).")
            return 1 if missing else 0
    payload = {
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "account": address,
        "mailbox": mailbox,
        "days_back": None if thread_mode else days_back,
        "since": None if thread_mode else since.date().isoformat(),
        "thread_count": len(built),
        "message_count": len(messages),
        "full_threads": sorted(threads) if thread_mode else [],
        "threads": built,
    }
    write_output(payload)
    if not args.quiet:
        if thread_mode:
            print(f"Wrote {len(built)} full thread(s) to {OUTPUT_PATH.relative_to(REPO_ROOT)}.")
        else:
            print_summary(payload)
    return 1 if missing else 0


if __name__ == "__main__":
    sys.exit(main())
