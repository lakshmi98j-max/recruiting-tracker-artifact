# Recruiting Tracker for Claude

A job-search tracker that runs inside your own Claude account. It reads your recruiting email, keeps a list of the people you are talking to, tells you who is waiting on you, and writes draft replies. You send every email yourself.

It is a Claude artifact: one page that holds the dashboard, the logic that reads and sorts your mail, and the storage. There is no server, no sign-up and no API key.

> **Status: in development.** This README describes the first version, which is being built now. The app files are not in this repository yet. The install steps below will be confirmed and updated when the first version is published.

## What it does

- **Reads your Gmail, read only.** A Sync button looks at your recent mail through your own Gmail connector in Claude. It never sends, replies, labels, archives or deletes anything.
- **Sorts the mail.** Your own Claude decides which threads are recruiting or networking mail, which are newsletters and receipts, and which it is not sure about.
- **Tracks people.** Each person gets a record: company, role, who wrote last and when, the next step, and a link that opens the thread in Gmail.
- **Tells you what you owe.** People are grouped into "needs my reply", "no reply yet, follow up" and "in conversation". A person you wrote to four or more days ago with no answer moves to follow-up.
- **Writes draft replies.** Where the next move is yours, it writes a draft you can copy into Gmail. You can ask for a rewrite with your own instructions.
- **Keeps company mail out of People.** Recruiting inboxes, no-reply senders and application systems are not people. What they send shows up as a todo.
- **Finds other todos.** Mail that is not recruiting but asks you to do something, such as a bill or a form, lands on its own tab.
- **Asks when unsure.** Threads it cannot place go to an "Ask me" tab with three answers: track it, not recruiting, or make it a todo.
- **Lets you stay in charge.** Your own todos, your notes on a person and your "respond on" dates are yours. Sync reads them and never changes them. Closing a person is your decision, and a closed person who writes again comes back.

Until your first sync, the page shows clearly marked example people so you can look around. Changes to the examples are not saved.

## How it works

| Part | What it is |
| --- | --- |
| Dashboard | The page itself: Companies, People, Todos, Other todos and Ask me, with a side panel per person |
| Mail | Your Gmail connector in Claude, with two read-only tools: search threads and read a thread |
| Sorting and drafts | Your own Claude, called from the page when you press Sync or ask for a rewrite |
| Rules | Plain code in the page: stages, priorities, follow-up timing, reopening, what counts as a reply |
| Storage | The artifact's built-in database, in your private area of your own copy |

The stage and priority rules are code, not guesses. Claude is asked only for the parts that need reading comprehension: what kind of mail this is, who the person is, what the latest message says, and the wording of a draft.

## Where your data lives

- Your copy of the artifact belongs to your Claude account, and so does its data. The author of this project cannot see it.
- The page does not send your data anywhere else. Claude artifacts are blocked from contacting outside servers.
- Mail text is sent to Claude to be sorted, on your own account, in the same way as when you paste an email into a chat.
- What is saved is the tracker record: names, addresses, a short excerpt of the latest message, drafts, todos and your notes. Full emails are not stored.
- A "Delete my tracker data" button removes everything the page saved.

## What you need

- A Claude account that can open artifacts and use connectors.
- The Gmail connector connected in Claude, signed in to the mailbox you want tracked.

## Install it in your own Claude

Every person runs their own copy. A copy shared from someone else's account cannot save your data or read your Gmail.

1. **Get the files.** Download this repository (Code, then Download ZIP), or fork or clone it.
2. **Ask Claude to publish it.** In a Claude session that can work with files, such as Claude Code, open the folder and say:

   > Publish the files in this folder as a new Claude artifact, with `index.html` as the page. Then declare these capabilities for it: `db`, `user`, `sample`, and `mcp` with the Gmail connector limited to the tools `search_threads` and `get_thread`.

   The exact declaration is:

   ```json
   {
     "db": {},
     "user": {},
     "sample": {},
     "mcp": { "servers": [{ "server": "Gmail", "tools": ["search_threads", "get_thread"] }] }
   }
   ```

3. **Open the artifact** from the link Claude gives you. It is private to you.
4. **Press Sync.** Claude asks once for permission to use Gmail and once to use Claude from the page. Allow both.

## Use it

1. Open the artifact when you start your day and press **Sync**.
2. Read the summary: who wrote, who came back after being closed, what company mail arrived, and what it wants you to decide.
3. Work through **Needs my reply**: open a person, copy the draft, paste it into Gmail and send it yourself.
4. Mark todos done as you go. Marking a reply or follow-up done records that you sent it.

Sync runs only when you press it and only while the page is open. Nothing runs in the background.

## Limits

- **You need your own copy.** There is no shared hosted version.
- **Updates are manual.** When this repository changes, publish the new files to your copy again. Your data stays.
- **Sync uses your Claude usage.** A first sync over two weeks of mail makes several Claude calls. If you reach a limit, the sync stops, keeps what it finished, and continues the next time you press Sync.
- **Gmail only**, for now.
- **Drafts are suggestions.** Read them before you send. Where a date or a fact is needed, the draft leaves a bracket for you to fill in.

## Remove it

Press "Delete my tracker data" in the page, then delete the artifact from your Claude account. To stop it reading mail, turn the Gmail connector off for the artifact or disconnect it in Claude's settings.

## Where this came from

This is the shareable version of a personal tool: a job-search tracker kept up to date by a Claude Code agent working under a written rulebook, with every change recorded as a commit. The rules in this artifact are that rulebook, turned into code and prompts so that anyone can run it without a terminal.
