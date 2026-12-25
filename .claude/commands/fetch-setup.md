---
description: Set up the daily mail fetch on this computer, for accounts that cannot use the Gmail connector
---

Set up the daily mail fetch for the person. Work in the folder this session is open in. Use short plain sentences. Never use em dashes.

Rules:

- Never read, print, copy or upload a sign-in file (`.env`), and never read the mail file `mail.json`.
- Never ask the person to type a password into this chat.

Steps:

1. Tell the person, in two or three sentences: this makes a folder called RecruitingTracker in their home folder and a daily timer that fetches their mail into a file there each morning; two small windows are about to appear, one for their Gmail address and one for a Google app password (Google Account, Security, 2-Step Verification, App passwords; 16 characters; not their normal password).
2. Run `python3 tools/setup_daily_fetch.py` with a ten-minute timeout (use `python` if `python3` is not found). If the person named a time of day, add `--time HH:MM`.
3. Pass on what it printed in plain words. If the mail could not be fetched, say so: `python3 tools/setup_daily_fetch.py --signin` asks for the address and app password again.
4. Tell them how a sync goes: open a session in the RecruitingTracker folder in their home folder, type `/sync`, allow the one save, then open the tracker. To stop the daily fetch and delete the folders: `python3 tools/setup_daily_fetch.py --remove --purge`.
