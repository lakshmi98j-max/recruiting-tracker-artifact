#!/usr/bin/env python3
"""A tiny local helper the Claude desktop app can start on this computer.

It speaks the Model Context Protocol over standard input and output, with no
packages to install. A Claude artifact opened in the desktop app can call it,
which is the only way a page can reach anything on this computer.

Tools:
    ping            answers at once: proves the page can reach this computer
    gmail_reachable tries to open a connection to Gmail's mail server, without
                    signing in: proves this computer can reach Gmail

It never reads mail by itself and never reads the sign-in file in this version.
"""

from __future__ import annotations

import json
import platform
import socket
import sys

PROTOCOL = "2025-06-18"
TOOLS = [
    {
        "name": "ping",
        "description": "Answers at once with a short message from this computer.",
        "inputSchema": {"type": "object", "properties": {}},
        "annotations": {"readOnlyHint": True},
    },
    {
        "name": "gmail_reachable",
        "description": "Checks whether this computer can open a connection to Gmail's mail server. It does not sign in.",
        "inputSchema": {"type": "object", "properties": {}},
        "annotations": {"readOnlyHint": True},
    },
]


def send(message: dict) -> None:
    sys.stdout.write(json.dumps(message) + "\n")
    sys.stdout.flush()


def result(request_id, value: dict) -> None:
    send({"jsonrpc": "2.0", "id": request_id, "result": value})


def error(request_id, code: int, text: str) -> None:
    send({"jsonrpc": "2.0", "id": request_id, "error": {"code": code, "message": text}})


def text_result(payload: dict) -> dict:
    return {"content": [{"type": "text", "text": json.dumps(payload)}], "structuredContent": payload}


def call(name: str) -> dict:
    if name == "ping":
        return text_result({"ok": True, "message": "This computer answered.", "system": platform.system()})
    if name == "gmail_reachable":
        try:
            socket.create_connection(("imap.gmail.com", 993), 8).close()
            return text_result({"ok": True, "message": "Gmail's mail server is reachable from this computer."})
        except OSError as exc:
            return text_result({"ok": False, "message": f"Gmail's mail server could not be reached: {exc}"})
    raise KeyError(name)


def main() -> int:
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            message = json.loads(line)
        except json.JSONDecodeError:
            continue
        method = message.get("method")
        request_id = message.get("id")
        if request_id is None:
            continue  # a notification: nothing to answer
        if method == "initialize":
            wanted = (message.get("params") or {}).get("protocolVersion") or PROTOCOL
            result(request_id, {
                "protocolVersion": wanted,
                "capabilities": {"tools": {}},
                "serverInfo": {"name": "recruiting-mail", "version": "0.1.0"},
            })
        elif method == "ping":
            result(request_id, {})
        elif method == "tools/list":
            result(request_id, {"tools": TOOLS})
        elif method == "tools/call":
            name = (message.get("params") or {}).get("name")
            try:
                result(request_id, call(name))
            except KeyError:
                error(request_id, -32602, f"Unknown tool: {name}")
        elif method in ("resources/list", "prompts/list"):
            result(request_id, {method.split("/")[0]: []})
        else:
            error(request_id, -32601, f"Method not found: {method}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
