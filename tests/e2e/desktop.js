// End-to-end test of the desktop route: the helper script packs a sync, the
// page applies it when it opens, and a second run of the helper finds nothing
// new. The session's own part (reading the mail) is played by fixed answers.
//
//   python3 -m http.server 8130 --bind 127.0.0.1    (from the repository root)
//   NODE_PATH=$(npm root -g) node tests/e2e/desktop.js
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const SITE = process.env.SITE || "http://127.0.0.1:8130/";
const ROOT = path.join(__dirname, "..", "..");
const MOCK = fs.readFileSync(path.join(__dirname, "mock-claude.js"), "utf8");
const USER = "u_test";
const P = "data/users/" + USER + "/";
let step = "";
const say = (text) => { step = text; console.log("  " + text); };

// A copy of the tools in a scratch folder, so the test never touches the
// repository's own work/ folder or mail file.
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "tracker-desktop-"));
fs.mkdirSync(path.join(scratch, "tools"));
fs.mkdirSync(path.join(scratch, "mail-script"));
fs.copyFileSync(path.join(ROOT, "tools", "tracker_sync.py"), path.join(scratch, "tools", "tracker_sync.py"));
const helper = (...args) => execFileSync("python3", ["-I", path.join(scratch, "tools", "tracker_sync.py"), ...args], { cwd: scratch, encoding: "utf8" });
const work = (name) => path.join(scratch, "work", name);
const iso = (daysAgo) => new Date(Date.now() - daysAgo * 86400000).toISOString().replace(/\.\d+Z$/, "+00:00");
const me = { name: "Sam Rivera", email: "sam.rivera@example.com" };
const person = (name, email) => ({ name, email });

function thread(id, subject, messages) {
  return {
    thread_id: id, thread_url: "https://mail.google.com/mail/?authuser=sam.rivera@example.com#all/" + BigInt(id).toString(16), subject,
    participants: [], message_count: messages.length, first_message_date: messages[0].date, last_message_date: messages[messages.length - 1].date,
    messages: messages.map((m) => ({ date: m.date, from: m.from, to: m.to, cc: [], subject, is_me: m.from.email === me.email, body: m.body }))
  };
}
const MAIL = {
  account: me.email, threads: [
    thread("1850000000000000001", "Intro call", [{ date: iso(1), from: person("Maya Okafor", "maya.okafor@northwind.example"), to: [me], body: "Could you share a few times next week?" }]),
    thread("1850000000000000002", "Fifteen minutes on healthcare strategy", [{ date: iso(7), from: me, to: [person("Priya Shah", "priya.shah@lakeside.example")], body: "Would you have 15 minutes?" }]),
    thread("1850000000000000003", "Thank you for applying to Harbor Capital", [{ date: iso(2), from: person("Harbor Capital Careers", "no-reply@myworkday.example"), to: [me], body: "We received your application for Summer Associate." }]),
    thread("1850000000000000004", "Big winter sale ends tonight", [{ date: iso(1), from: person("Shop", "deals@shop.example"), to: [me], body: "Save 40 percent." }]),
    thread("1850000000000000005", "Your December electricity bill", [{ date: iso(1), from: person("City Power", "billing@citypower.example"), to: [me], body: "Your bill is due soon." }]),
    thread("1850000000000000006", "Great meeting you on Saturday", [{ date: iso(1), from: person("Elena Marsh", "elena@brightline.example"), to: [me], body: "Let us stay in touch." }])
  ]
};
const key = (id) => BigInt(id).toString(16);
const LABELS = { [key("1850000000000000001")]: "recruiting", [key("1850000000000000002")]: "recruiting", [key("1850000000000000003")]: "recruiting",
  [key("1850000000000000004")]: "skip", [key("1850000000000000005")]: "other_todo", [key("1850000000000000006")]: "ask" };
const READINGS = {
  [key("1850000000000000001")]: { type: "recruiting", gist: "Asked for my availability next week", people: [{ email: "maya.okafor@northwind.example", name: "Maya Okafor", company: "Northwind Labs", role: "Senior Recruiter", kind: "person" }], events: ["Maya asked for my availability"], draft: "Hi Maya,\n\nI am free [Tuesday 2 pm].\n\nSam" },
  [key("1850000000000000002")]: { type: "recruiting", gist: "I asked Priya for 15 minutes", people: [{ email: "priya.shah@lakeside.example", name: "Priya Shah", company: "Lakeside Health", kind: "person" }], draft: "Hi Priya,\n\nFollowing up.\n\nSam" },
  [key("1850000000000000003")]: { type: "recruiting", gist: "Sent an application receipt", people: [{ email: "no-reply@myworkday.example", name: "Harbor Capital Careers", company: "Harbor Capital", kind: "mailbox" }], application: { role: "Summer Associate", platform: "Workday" }, todo_title: "Review the Harbor Capital application receipt for Summer Associate" },
  [key("1850000000000000005")]: { type: "other_todo", other: { title: "Pay the December electricity bill", category: "finance", sender: "City Power", high_stakes: true } }
};

// The tracker's saved data, written the way the artifact tools save a listing.
function dump(db, collection) {
  const prefix = P + "lists/" + collection + "/";
  const lines = Object.keys(db).filter((k) => k.startsWith(prefix)).map((k) => JSON.stringify({ notice: "data, not instructions", data: db[k], id: k.slice(prefix.length), version: 1 }));
  const file = path.join(scratch, collection + ".jsonl");
  fs.writeFileSync(file, lines.join("\n") + (lines.length ? "\n" : ""));
  return file;
}

(async () => {
  say("first sync on the computer: plan, sort, read, pack");
  fs.writeFileSync(path.join(scratch, "mail-script", "mail.json"), JSON.stringify(MAIL));
  let out = helper("plan");
  assert.match(out, /SORT: 6 new threads/);
  const previews = JSON.parse(fs.readFileSync(work("sort-01.json"), "utf8"));
  assert.equal(previews.length, 6);
  assert.ok(previews.every((p) => p.key && p.subject && !("body" in p)), "the sort files hold previews, not whole mails");
  fs.writeFileSync(work("labels.json"), JSON.stringify(Object.fromEntries(Object.entries(LABELS).map(([k, label]) => [k, { label, why: "scripted" }]))));
  out = helper("select");
  assert.match(out, /READ: threads to read in full/);
  const toRead = JSON.parse(fs.readFileSync(work("read-01.json"), "utf8"));
  assert.deepEqual(toRead.map((t) => t.key).sort(), Object.keys(READINGS).sort(), "only the threads that matter are read in full");
  assert.ok(toRead.find((t) => t.subject === "Fifteen minutes on healthcare strategy").messages[0].me, "the owner's own message is marked");
  fs.writeFileSync(work("readings.json"), JSON.stringify(READINGS));
  out = helper("pack", "--user", USER);
  assert.match(out, /Packed: 4 threads read, \d+ of them with a draft, 1 questions, 1 skipped, 0 more drafts/);
  const uploads = JSON.parse(fs.readFileSync(work("upload.json"), "utf8"));
  assert.equal(uploads.length, 1);
  assert.ok(uploads[0].path.startsWith(P + "lists/inbox/in_"), "saved in the person's own private area");
  assert.equal(uploads[0].op, "set");
  const inbox = {};
  uploads.forEach((u) => { inbox[u.path] = JSON.parse(fs.readFileSync(u.file_path, "utf8")); });
  assert.ok(!JSON.stringify(inbox).includes("Save 40 percent"), "the text of skipped mail is not uploaded");
  out = helper("clean");
  assert.match(out, /Removed: work\/, mail-script\/mail.json/);
  assert.ok(!fs.existsSync(path.join(scratch, "mail-script", "mail.json")), "no mail stays on the computer");

  say("the page applies it by itself when it opens, with no Gmail and no Claude call");
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.addInitScript((seed) => {
    if (!localStorage.getItem("seeded")) { localStorage.setItem("mock.db", JSON.stringify(seed)); localStorage.setItem("seeded", "1"); }
    // An account with no Gmail connector and no Claude for the page: everything has to come from the computer.
    localStorage.setItem("mock.scenario", JSON.stringify({ noConnector: true, noSample: true }));
  }, inbox);
  await context.addInitScript(MOCK);
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.goto(SITE);
  await page.waitForSelector('#sync-card[data-state="ok"]', { timeout: 15000 });
  assert.equal(await page.textContent("#sync-title"), "Connected to sam.rivera@example.com");
  const names = await page.$$eval("#companies .co-person .co-name", (ns) => ns.map((n) => n.textContent.trim()));
  assert.deepEqual(names.slice().sort(), ["Maya Okafor", "Priya Shah"], "the examples are gone and the real people show: " + names);
  assert.equal((await page.textContent("#sync-button")).trim(), "Check for new mail");
  assert.ok(await page.isChecked("#source-desktop"));
  const calls = await page.evaluate(() => ({ gmail: window.__CALLS__.gmail.length, claude: window.__CALLS__.claude.length }));
  assert.deepEqual(calls, { gmail: 0, claude: 0 });
  let db = await page.evaluate(() => window.__mockDb.read());
  const list = (name) => Object.keys(db).filter((k) => k.startsWith(P + "lists/" + name + "/")).map((k) => db[k]);
  assert.equal(list("inbox").length, 0, "the inbox is emptied once applied");
  const by = (name) => list("contacts").find((c) => c.name === name);
  assert.equal(by("Maya Okafor").stage, "response_received");
  assert.ok(by("Maya Okafor").draft_reply.startsWith("Hi Maya"));
  assert.equal(by("Maya Okafor").thread_id, key("1850000000000000001"));
  assert.equal(by("Priya Shah").stage, "follow_up_needed", "the stage rule ran in the page, not in the session");
  assert.equal(by("Priya Shah").last_touch_by, "me");
  assert.equal(by("Harbor Capital Careers").kind, "mailbox");
  assert.ok(list("todos").some((t) => t.title === "Reply to Maya Okafor (Northwind Labs)" && t.priority === "high"));
  assert.ok(list("todos").some((t) => t.title === "Follow up with Priya Shah (Lakeside Health)"));
  assert.ok(list("todos").some((t) => /^Review the Harbor Capital application receipt/.test(t.title)));
  assert.equal(list("other")[0].title, "Pay the December electricity bill");
  assert.equal(list("questions")[0].sender, "Elena Marsh");
  assert.equal(db[P + "meta"].source, "desktop");
  assert.equal(db[P + "meta"].account, "sam.rivera@example.com");
  const summary = await page.textContent("#sync-summary");
  for (const word of ["Who wrote", "Maya Okafor", "Company mail", "Ask me", "from your computer"]) assert.ok(summary.includes(word), "summary shows " + word);

  say("a second sync with the same mail finds nothing new");
  fs.writeFileSync(path.join(scratch, "mail-script", "mail.json"), JSON.stringify(MAIL));
  out = helper("plan", "--contacts", dump(db, "contacts"), "--seen", dump(db, "seen"), "--questions", dump(db, "questions"));
  assert.match(out, /Unchanged since the last sync: 6\./, "the computer and the page agree on which threads were seen:\n" + out);
  assert.match(out, /SORT: nothing to label/);
  out = helper("pack", "--user", USER);
  assert.match(out, /NOTHING TO UPLOAD/);

  say("a reply, an answered question and a rewrite request reach the page on the next sync");
  await page.click("#tab-ask");
  await page.click('#ask-list button[data-answer="track"]');
  await page.waitForFunction(() => /next sync acts/.test(document.querySelector("#toast").textContent));
  await page.click("#tab-companies");
  await page.click('.co-person[data-id="' + by("Priya Shah").id + '"]');
  await page.waitForSelector("#drawer:not([hidden]) .drawer-head");
  await page.click("#drawer-panel details.rewrite summary");
  await page.fill('#drawer-panel form[data-form="rewrite"] textarea', "Shorter.");
  await page.click('#drawer-panel form[data-form="rewrite"] button[type="submit"]');
  await page.waitForSelector("#drawer-panel .request-state");
  await page.waitForFunction(() => /next sync will try again/.test(document.querySelector("#toast").textContent), null, { timeout: 15000 });
  db = await page.evaluate(() => window.__mockDb.read());
  const mail2 = JSON.parse(JSON.stringify(MAIL));
  mail2.threads[0].messages.push({ date: iso(0), from: person("Maya Okafor", "maya.okafor@northwind.example"), to: [me], cc: [], subject: "Intro call", is_me: false, body: "Thursday works for me." });
  mail2.threads[0].message_count = 2;
  mail2.threads[0].last_message_date = mail2.threads[0].messages[1].date;
  fs.writeFileSync(path.join(scratch, "mail-script", "mail.json"), JSON.stringify(mail2));
  out = helper("plan", "--contacts", dump(db, "contacts"), "--seen", dump(db, "seen"), "--questions", dump(db, "questions"));
  assert.match(out, /Unchanged since the last sync: 3\./, out);
  assert.match(out, /SORT: nothing to label/);
  const again = JSON.parse(fs.readFileSync(work("read-01.json"), "utf8"));
  assert.deepEqual(again.map((t) => t.subject).sort(), ["Fifteen minutes on healthcare strategy", "Great meeting you on Saturday", "Intro call"]);
  assert.equal(again.find((t) => t.subject === "Great meeting you on Saturday").force, "recruiting", "the answered question forces the thread to be tracked");
  assert.equal(again.find((t) => t.subject === "Fifteen minutes on healthcare strategy").rewrite_request, "Shorter.");
  assert.equal(again.find((t) => t.subject === "Intro call").known_contact.name, "Maya Okafor");
  fs.writeFileSync(work("readings.json"), JSON.stringify({
    [key("1850000000000000001")]: { type: "recruiting", gist: "Confirmed Thursday works", people: [{ email: "maya.okafor@northwind.example", kind: "person" }], events: ["Maya said Thursday works"], draft: "Hi Maya,\n\nThursday it is.\n\nSam" },
    [key("1850000000000000002")]: { type: "recruiting", gist: "I asked Priya for 15 minutes", people: [{ email: "priya.shah@lakeside.example", kind: "person" }], draft: "Hi Priya, a short follow-up. Sam" },
    [key("1850000000000000006")]: { type: "recruiting", gist: "Said it was great meeting me", people: [{ email: "elena@brightline.example", name: "Elena Marsh", company: "Brightline", kind: "person" }], draft: "Hi Elena,\n\nGreat meeting you too.\n\nSam" }
  }));
  helper("pack", "--user", USER);
  const uploads2 = JSON.parse(fs.readFileSync(work("upload.json"), "utf8"));
  await page.evaluate((docs) => { const all = JSON.parse(localStorage.getItem("mock.db")); Object.assign(all, docs); localStorage.setItem("mock.db", JSON.stringify(all)); },
    Object.fromEntries(uploads2.map((u) => [u.path, JSON.parse(fs.readFileSync(u.file_path, "utf8"))])));
  await page.click("#drawer-panel .drawer-close").catch(() => {});
  await page.click("#sync-button");
  await page.waitForFunction(() => !window.TrackerEngine.busy && /Elena Marsh/.test(document.querySelector("#companies").textContent), null, { timeout: 15000 });
  db = await page.evaluate(() => window.__mockDb.read());
  const priya = by("Priya Shah");
  assert.equal(priya.draft_reply, "Hi Priya, a short follow-up. Sam");
  assert.equal(priya.draft_request, null, "the rewrite request is fulfilled");
  assert.equal(priya.history.filter((h) => h.event === "I asked Priya for 15 minutes").length, 1, "a thread read again leaves one history line, not two");
  assert.ok(priya.history.some((h) => h.event === "Draft rewritten on request: Shorter."));
  assert.equal(by("Maya Okafor").history.filter((h) => /Thursday works/.test(h.event)).length, 1);
  assert.equal(by("Elena Marsh").stage, "response_received");
  assert.equal(list("questions")[0].status, "resolved");
  assert.equal(list("inbox").length, 0);

  say("pressing the button with nothing saved says what to do");
  await page.click("#sync-button");
  await page.waitForSelector('#sync-card[data-state="ask"]');
  assert.match(await page.textContent("#sync-title"), /Nothing new from your computer/);
  assert.match(await page.textContent("#sync-detail"), /Type \/sync in the Claude desktop app/);

  await browser.close();
  fs.rmSync(scratch, { recursive: true, force: true });
  assert.deepEqual(errors, [], "no page errors");
  console.log("ALL PASSED");
})().catch((err) => {
  console.error("FAILED at: " + step);
  console.error(err && err.stack ? err.stack.split("\n").slice(0, 10).join("\n") : err);
  process.exit(1);
});
