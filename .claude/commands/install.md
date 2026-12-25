---
description: Create or update your own copy of the Recruiting tracker artifact, and set up the mail sync on this computer
---

Set up the Recruiting tracker for the person in this session. Work in the folder this session is open in, which is a copy of the recruiting-tracker-artifact repository. Say what you are doing in short plain sentences. Never use em dashes.

Hard rules for this command:

- Never read, print, copy or upload `mail-script/.env`. It holds the person's Gmail address and app password. The script `tools/setup_signin.py` is the only thing that touches it: you run that script and read the one line it prints. Nothing else.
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
   - `Read`, `Edit(work/**)`
   - the exact names, as they appear in your own tool list, of the artifact tools that list the person's artifacts, tell who the person is in an artifact's data, and read, list and write an artifact's database documents (including the one that writes documents from files)
   In `permissions.deny` put `Read(mail-script/.env)`, `Bash(cat mail-script/.env:*)`, `Bash(head mail-script/.env:*)`, `Bash(tail mail-script/.env:*)`.
   Tell the person in one sentence that these rules cover only the mail script, the helper script and the tracker's own data, and that they can remove them by deleting that file.
4. **Set up the mail sign-in, without seeing it.** Run `python3 tools/setup_signin.py --check` (use `python` if `python3` is not found). It prints only whether the sign-in is ready.
   - If it is ready, leave it alone.
   - If it is not, first tell the person: two small windows are about to appear on their screen, one for their Gmail address and one for a Google app password (Google Account, Security, 2-Step Verification, App passwords; 16 characters; not their normal password), and they should have the app password to hand. Then run `python3 tools/setup_signin.py` with a ten-minute timeout. The script saves what they type itself and prints one line saying whether it worked. You never see the values. If the windows do not appear, tell them to look behind the Claude window.
   - If the script says it opened a text editor instead, tell the person to replace the two example values there, save and close it.
5. **Finish.** Give the person the link to their artifact. Tell them to type `/sync` once the sign-in is ready, and that the artifact shows example people until the first sync.
