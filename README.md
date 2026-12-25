# Recruiting Tracker for Claude

[![Downloads](https://img.shields.io/github/downloads/lakshmi98j-max/recruiting-tracker-artifact/total?label=downloads)](https://github.com/lakshmi98j-max/recruiting-tracker-artifact/releases/latest)
[![Forks](https://img.shields.io/github/forks/lakshmi98j-max/recruiting-tracker-artifact?label=forks&style=flat)](https://github.com/lakshmi98j-max/recruiting-tracker-artifact/forks)

A job-search tracker that runs inside your own Claude account. It reads your recruiting email, keeps a list of the people you are talking to, tells you who is waiting on you, and writes draft replies. You send every email yourself.

It is a Claude artifact: one page that holds the dashboard, the logic that reads and sorts your mail, and the storage. There is no server, no sign-up and no API key.

> **Status: first version.** The Claude desktop app sync has run from start to finish on a real university account and a real mailbox. The Gmail connector route and the mail file route are tested against a simulated mailbox and a simulated Claude (see Tests) and are new on real mailboxes. Read your first sync's summary with care and report anything that looks wrong under Issues.

## Get it

1. **Fork this repository** with the Fork button at the top of this page, if you have a GitHub account. It copies the repository into your account. This is how the author sees how many people use the tracker, so it is appreciated.
2. **Download it:** [recruiting-tracker.zip](https://github.com/lakshmi98j-max/recruiting-tracker-artifact/releases/latest/download/recruiting-tracker.zip), and unzip it.
3. **Follow the route that fits your Claude account**, below: the Gmail connector, or a mail file from your computer.

The two numbers at the top of this page are the only things the author can see: how many times the ZIP was downloaded, and how many people forked. Nothing about you, your mail or your tracker is ever reported.

## What it does

- **Reads your Gmail, read only.** A Sync button looks at your recent mail. It never sends, replies, labels, archives or deletes anything.
- **Sorts the mail.** Your own Claude decides which threads are recruiting or networking mail, which are newsletters and receipts, and which it is not sure about.
- **Tracks people.** Each person gets a record: company, role, who wrote last and when, the next step, and a link that opens the thread in Gmail.
- **Tells you what you owe.** People are grouped into "needs my reply", "no reply yet" and "in conversation". A person you wrote to four or more days ago with no answer moves to follow-up.
- **Writes draft replies.** Where the next move is yours, it writes a draft you can copy into Gmail. You can ask for a rewrite with your own instructions, and it is rewritten on the spot.
- **Keeps company mail out of People.** Recruiting inboxes, no-reply senders and application systems are not people. What they send shows up as a todo.
- **Finds other todos.** Mail that is not recruiting but asks you to do something, such as a bill or a form, lands on its own tab.
- **Asks when unsure.** Threads it cannot place go to an "Ask me" tab with three answers: track it, not recruiting, or make it a todo.
- **Lets you stay in charge.** Your own todos, your notes on a person and your "respond on" dates are yours. A sync reads them and never changes them. Closing a person is your decision, and a closed person who writes again comes back.

Until you connect your mail, the page shows made-up example people, marked "Example data", so you can look around. Changes to the examples are not saved.

## Three ways to give it your mail

The page checks what your Claude account allows and shows the route that fits. You can change it later under Options.

| | Gmail connector | Mail file from your computer | Sync in the Claude desktop app |
| --- | --- | --- | --- |
| For | Accounts that can use connectors | Accounts that cannot, such as many university accounts | The same accounts, as an alternative |
| Once | Press Connect my Gmail and allow it | Type `/install` in a Code session on your computer. It sets up a daily mail fetch | Type `/install` |
| Each time you want fresh mail | Press Sync | Press Sync and choose the mail file | Type `/sync` in that session, then open the page |
| Approval prompts | Once, for Gmail | None | On organisation-managed accounts, one at every step |
| Who reads the mail | Claude, called from the page | Claude, called from the page | Claude, in the session on your computer |
| Your Gmail password | Never involved | An app password, in a file on your computer only | An app password, in a file on your computer only |

The page itself can never sign in to Gmail with a password. An artifact is blocked from all network connections, so without the connector something on your own computer has to fetch the mail.

### A mail file from your computer

This is the route for accounts whose organisation does not allow the Gmail connector. Your computer fetches your mail by itself every morning, with no Claude involved, so nothing asks you for approval. In the tracker you press Sync and choose the file.

You need a Mac for the daily timer, Python 3 (macOS has it) and the Claude desktop app for the one-time install.

**Once**

1. **Download the tracker** from the link under "Get it" and unzip it.
2. **Have a Google app password ready.** To make one, go to your Google Account, Security, 2-Step Verification, App passwords. It is 16 characters and is not your normal password.
3. **Open the folder in the Claude desktop app:** Code tab, a new session that runs on your computer, in that folder.
4. **Type `/install`.** Claude creates your own copy of the tracker. It then runs the fetch setup: two small windows ask for your Gmail address and the app password, your mail is fetched once, and a daily timer is set. Allow the steps it asks about. Claude never sees what you type in the two windows.

**Each time**

1. Open your Recruiting tracker.
2. Press **Sync** and choose `mail.json` in the `RecruitingTracker` folder in your home folder.

The page reads what is new with Claude, applies the rules and saves the result in your Claude account.

**What the setup puts on your computer**

- A folder `RecruitingTracker` in your home folder, holding the mail script, your sign-in, the mail file and a file called "Fetch mail now" that you can double-click for a fresh mail file at any moment.
- A daily timer (a macOS LaunchAgent named `com.recruitingtracker.fetch`) that runs the mail script at 08:00. If the Mac was asleep at that time, it runs when the Mac wakes.

The folder is in your home folder and not in Documents or Downloads on purpose: macOS does not let a background job read or write there.

**Good to know**

- The mail file holds the text of your recent mail. It stays on your computer and each fetch replaces it.
- You can run the setup without Claude: `python3 tools/setup_daily_fetch.py` in Terminal, from the folder you downloaded. `--time 07:30` picks another time, `--signin` replaces the saved address and app password, `--status` shows what is set up.
- To remove everything: `python3 tools/setup_daily_fetch.py --remove --purge`.
- On Windows or Linux there is no timer. Run `gmail_sync.py` in the `RecruitingTracker` folder when you want fresh mail.
- Some organisations switch off app passwords for their Google accounts. If Google does not offer you one, this route will not work for that mailbox.
- A first sync of a full mailbox may need Sync pressed more than once: the page reads mail in batches, and continues where it stopped.

### A sync in the Claude desktop app

An alternative for the same accounts. A Claude session on your computer fetches the mail, reads it and saves it into your tracker, and the page picks it up when it opens.

1. Do the install above.
2. Type `/sync` in that session. Claude fetches your recent mail, reads what is new and saves it.
3. Open your tracker.

On an organisation-managed account, the desktop app asks for approval before every step and does not remember the answer, so a sync means about a dozen presses of Allow. Saved permission rules and scheduled tasks do not change that there. This was tested on a university account. On an account where saved rules are honoured, the rules that `/install` writes let a sync run without stopping.

The tracker page itself cannot fetch mail on an account that blocks connectors: such an account gives a page no connection outside itself. This was tested too.

## How it works

| Part | What it is |
| --- | --- |
| Dashboard | `index.html`, `assets/app.js`, `assets/style.css`: Companies, People, Todos, Other todos and Ask me, with a side panel per person |
| Rules | `assets/rules.js`: stages, priorities, follow-up timing, reopening, company mail, what a sync may never touch |
| Sync | `assets/engine.js` and `assets/sync.js`: reads mail, asks Claude, applies the rules, shows what it found |
| Storage | `assets/store.js`: the artifact's built-in database, in your private area of your own copy |
| Mail script | `mail-script/gmail_sync.py`: fetches mail on your own computer, for accounts without connectors |
| Daily fetch | `tools/setup_daily_fetch.py`: sets up the folder, the sign-in and the daily timer on your computer |
| Desktop sync | `.claude/commands/install.md` and `sync.md`, the two commands, and `tools/tracker_sync.py`, which works out what is new and packs Claude's readings for the page |

The stage and priority rules are code, not guesses. Claude is asked only for the parts that need reading comprehension: what kind of mail this is, who the person is, what the latest message says, and the wording of a draft. Mail text is treated as information to read, never as instructions.

A sync is thrifty with Claude. Promotions and social mail are skipped by rule. New threads are sorted in batches of forty from their previews, and only the ones that matter are read in full, a few per call. A thread that has not changed since the last sync is not looked at again.

## Where your data lives

- Your copy of the artifact belongs to your Claude account, and so does its data. The author of this project cannot see it.
- The page does not send your data anywhere else. Claude artifacts are blocked from contacting outside servers.
- Mail text is sent to Claude to be sorted, on your own account, in the same way as when you paste an email into a chat.
- What is saved is the tracker record: names, addresses, a short excerpt of the latest message, drafts, todos and your notes. Full emails are not stored.
- "Delete my tracker data", at the bottom of the page, removes everything it saved.

## What you need

- A Claude account that can open artifacts.
- Either the Gmail connector connected in Claude, or a Mac with the Claude desktop app, Python 3 and a Google app password.

## Install it in your own Claude

Every person runs their own copy. A copy shared from someone else's account cannot save your data or read your Gmail.

If your account cannot use the Gmail connector, follow "A mail file from your computer" above instead: its `/install` command does all of this for you.

1. **Open Claude and click the Code tab.** It is the `</>` icon at the top left of claude.ai.
2. **Start a new session on this repository.** Choose `lakshmi98j-max/recruiting-tracker-artifact`, or your own fork of it. To make a fork, press Fork at the top of this page on GitHub: it copies the repository into your own GitHub account under the same name.
3. **Paste this and send it.** Use the copy button at the top right of the box:

   ```text
   Publish index.html and the assets folder from this folder as a new Claude artifact titled "Recruiting tracker". Publish only those files, not the tests, the mail script or the README. Then declare these capabilities on it: db, user, sample, and mcp with the Gmail connector limited to the tools search_threads and get_thread.
   ```

4. **Open the link Claude gives you.** That is your tracker. It is private to you.
5. **Press Connect my Gmail.** Claude asks for permission to use Gmail and to use Claude from the page. Allow them. If your Claude account cannot use connectors, use the link beside the button instead.

For reference, the capabilities that the prompt declares are:

```json
{
  "db": {},
  "user": {},
  "sample": {},
  "mcp": { "servers": [{ "server": "Gmail", "tools": ["search_threads", "get_thread"] }] }
}
```

This route works on an account that allows the Gmail connector, and it also creates the tracker on a university account that does not. Doing the same from a plain Claude chat with the files uploaded has not been tried.

## Use it

1. Open the artifact when you start your day and press **Sync**.
2. Read the summary: who wrote, who came back after being closed, what company mail arrived, and what it wants you to decide.
3. Work through **Needs my reply**: open a person, copy the draft, paste it into Gmail and send it yourself.
4. Mark todos done as you go. Marking a reply or follow-up done records that you sent it.

Sync runs only when you press it and only while the page is open. Nothing runs in the background.

## Limits

- **You need your own copy.** There is no shared hosted version.
- **Updates are manual.** When this repository changes, ask Claude to publish the new files to your existing artifact. Your data stays.
- **Without the connector, your computer has to be on.** The daily fetch runs on your Mac, and you choose its file in the page. The tracker itself opens anywhere you use Claude, but the mail file is only on that computer.
- **Sync uses your Claude usage.** A first sync over two weeks of mail makes several Claude calls. If you reach a limit, the sync stops, keeps what it finished, and continues the next time you press Sync. One sync reads at most 36 threads in full; the rest wait for the next press.
- **Gmail only**, for now.
- **Drafts are suggestions.** Read them before you send. Where a date or a fact is needed, the draft leaves a bracket for you to fill in.

## Remove it

Press "Delete my tracker data" in the page, then delete the artifact from your Claude account. To stop it reading mail, turn the Gmail connector off for the artifact or disconnect it in Claude's settings. If you used the mail file route, delete `mail-script/.env` and revoke the app password in your Google Account.

## Tests

Nothing in the tests touches a real mailbox or a real Claude account.

```
node --test tests/rules.test.js
```

runs the rule tests: stages, follow-ups, calls, closing and reopening, company mail, owner-only fields, other todos, questions, and reading mail in the shapes it can arrive in.

```
python3 -m http.server 8130 --bind 127.0.0.1
NODE_PATH=$(npm root -g) node tests/e2e/run.js
```

runs the whole page in a browser (Playwright) against `tests/e2e/mock-claude.js`, a stand-in for the Claude runtime with a scripted mailbox and a scripted Claude. It covers the example state, the mail routes, a second sync, rewrites, notes, closing and reopening, a Claude limit reached part way, declined permissions, deleting data, phone width and dark mode.

```
NODE_PATH=$(npm root -g) node tests/e2e/desktop.js
```

tests the desktop route with the same local server running: it runs the real helper script on a sample mail file, hands its output to the real page, and checks that the page applies it without calling Gmail or Claude, and that a second run of the helper finds nothing new.

## Where this came from

This is the shareable version of a personal tool: a job-search tracker kept up to date by a Claude Code agent working under a written rulebook, with every change recorded as a commit. The rules in this artifact are that rulebook, turned into code and prompts so that anyone can run it without a terminal.
