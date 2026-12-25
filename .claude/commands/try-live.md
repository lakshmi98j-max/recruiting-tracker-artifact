---
description: Test whether the tracker page could fetch mail by itself, through a small helper on this computer
---

Run a connection test for the person. It checks whether a Claude artifact opened in the Claude desktop app can reach a small helper program on this computer. Work in the folder this session is open in. Use short plain sentences. Never use em dashes.

This changes one thing outside this folder: it adds one entry to the Claude desktop app's settings file, and keeps a backup. Tell the person that before you do it.

1. **Add the helper to the desktop app**: run `python3 tools/live_test.py setup` (use `python` if `python3` is not found). It copies the helper into `~/.recruiting-tracker`, because macOS does not let the app's helper read files in Documents, Desktop or Downloads, and adds it to the app's settings. Tell the person which settings file it changed. The helper is `mail-script/mail_server.py`: it only answers a test call and checks whether Gmail's mail server can be reached. It reads no mail and no sign-in file.
2. **Create the test page.** Publish the single file `tests/live/index.html` from this folder as a new artifact titled "Tracker connection test". If the person already has one with that title, publish it as a new version of that one.
3. **Declare what the test page may use**, exactly:
   `{"sample": {}, "mcp": {"servers": [{"server": "host:recruiting-mail", "tools": ["ping", "gmail_reachable"]}]}}`
4. **Tell the person what to do next**, as three steps:
   - Quit the Claude desktop app completely and open it again, so that it starts the helper.
   - In the desktop app, open the "Tracker connection test" artifact. Give them its link.
   - Press the three buttons and send a screenshot of the results to whoever is helping them.
5. Say that `python3 tools/live_test.py remove` takes the helper out of the app's settings again.
