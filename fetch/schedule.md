---
description: Make the tracker sync run by itself every morning, in this folder
---

Set up the morning sync for the owner. You are in the RecruitingTracker folder. Use short plain sentences. Never use em dashes. Run no shell command.

1. Check that your working folder is the RecruitingTracker folder: the file `.claude/commands/sync.md` must be readable with that relative path. If it is not, tell the owner to open a session in the RecruitingTracker folder in their home folder and type `/schedule` there, and stop. A task made from another folder runs in that folder and asks for approval at every file.
2. If you have a tool that creates a local scheduled task, create one for this folder named "Recruiting tracker sync", every day at 08:15, with exactly these instructions: "Follow the steps in the file .claude/commands/sync.md in this folder." If a task with that name already exists, tell the owner to delete it under Scheduled first and run `/schedule` again, so that the new one belongs to this folder.
3. Tell the owner the two things only they can do: open the task under Scheduled, click Edit, check that the folder shown is RecruitingTracker, and set its permission mode to Accept edits. Then Save.
4. Tell them what to expect: their computer fetches the mail several times a day, and when it wakes. The task starts at about 08:15 and asks for one approval, to edit the data in the Recruiting tracker. The Claude desktop app has to be open and the computer awake. If nobody answers within about 48 minutes that run stops, and they can press Run now later. If the computer is usually closed at 08:15, they can change the task under Scheduled to run every hour: a run with nothing new stops at once and asks for nothing.
