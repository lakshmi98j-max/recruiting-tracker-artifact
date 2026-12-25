---
description: Create or update your own copy of the Recruiting tracker artifact, and set up the mail sync on this computer
---

Set up the Recruiting tracker for the person in this session. Work in the folder this session is open in, which is a copy of the recruiting-tracker-artifact repository. Say what you are doing in short plain sentences. Never use em dashes.

Hard rules for this command:

- Never read, print, copy or upload a sign-in file: `mail-script/.env` here, or `.env` in the person's `RecruitingTracker` folder. They hold the person's Gmail address and app password. Only the setup scripts touch them: you run a script and read the lines it prints. Nothing else.
- Never read the mail file `mail.json`. It holds the person's mail.
- Never ask the person to type a password or the app password into this chat.
- Publish only `index.html` and the files in `assets/`. Never publish the tests, the tools, the mail script, the README or anything under `.claude/`.

Steps:

1. **Find or create the artifact.** Look in the person's artifacts for one titled exactly "Recruiting tracker" that they own.
   - If there is none, publish `index.html` and the six files in `assets/` (`app.js`, `engine.js`, `rules.js`, `store.js`, `style.css`, `sync.js`) from this folder as a new artifact titled "Recruiting tracker", keeping the `assets/` folder in their served paths.
   - If there is one, publish the same seven files to it as a new version, so it picks up any update in this folder. Its saved data is not affected.
2. **Declare what the page may use.** Set the artifact's capabilities to exactly:
   `{"db": {}, "user": {}, "sample": {}, "mcp": {"servers": [{"server": "Gmail", "tools": ["search_threads", "get_thread"]}]}}`
   If the declaration is already that, leave it.
3. **Save permission rules so a sync runs without stopping.** Write `.claude/settings.local.json` in this folder (create it, or merge into it if it exists, keeping what is there). In `permissions.allow` put:
   - `Bash(python3 tools/tracker_sync.py:*)`, `Bash(python tools/tracker_sync.py:*)`
   - `Bash(python3 tools/setup_signin.py:*)`, `Bash(python tools/setup_signin.py:*)`
   - `Bash(python3 tools/setup_daily_fetch.py:*)`, `Bash(python tools/setup_daily_fetch.py:*)`
   - `Read`, `Edit(work/**)`
   - the exact names, as they appear in your own tool list, of the artifact tools that list the person's artifacts, tell who the person is in an artifact's data, and read, list and write an artifact's database documents (including the one that writes documents from files)
   In `permissions.deny` put `Read(mail-script/.env)`, `Bash(cat mail-script/.env:*)`, `Bash(head mail-script/.env:*)`, `Bash(tail mail-script/.env:*)`.
   Tell the person in one sentence that these rules cover only the mail script, the helper script and the tracker's own data, and that they can remove them by deleting that file.
4. **Decide whether this account needs the mail fetch.** Look at your own tool list. If it holds Gmail connector tools (a tool that searches Gmail threads), this account can use the Gmail connector: skip step 5, and in step 6 tell the person to open their tracker and press Connect my Gmail. If it does not, or you cannot tell, do step 5.
5. **Set up the daily mail fetch on this computer.** First get the person's id in the artifact's data, with the artifact tool that tells who the person is. Then tell the person, in two or three sentences: this makes a folder called RecruitingTracker in their home folder and a daily timer that fetches their mail each morning; two small windows are about to appear, one for their Gmail address and one for a Google app password (Google Account, Security, 2-Step Verification, App passwords; 16 characters; not their normal password); they should have the app password to hand. Then run, with a ten-minute timeout (use `python` if `python3` is not found):
   `python3 tools/setup_daily_fetch.py --tracker <the artifact's slug> --user <the person's id>`
   Add `--already-synced` when the artifact already holds the person's mail from an earlier sync (its data has people that are not examples). Read what the script prints and pass it on in plain words. You never see what the person types. If the windows do not appear, tell them to look behind the Claude window. If it reports that the mail could not be fetched, say so and stop: `python3 tools/setup_daily_fetch.py --signin` asks for the address and app password again.
6. **Offer the morning sync.** If you have a tool that creates a local scheduled task, create one named "Recruiting tracker sync" for the folder `RecruitingTracker` in the person's home folder, every day at 08:15, with these instructions: "Follow the steps in the file .claude/commands/sync.md in this folder." Then tell the person to open it under Scheduled, click Edit, and set its permission mode to Accept edits. If you have no such tool, skip this.
7. **Finish.** Give the person the link to their artifact. If the mail fetch was set up, tell them how a sync goes: open a session in the RecruitingTracker folder in their home folder, type `/sync`, allow the one save, then open the tracker. Say that the artifact shows example people until the first sync.
