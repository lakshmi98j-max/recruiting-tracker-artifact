// End-to-end test of the one-approval sync: the timer's script prepares what
// is new, a session's single save lands in the tracker, the page applies it
// when it opens, and the next run of the script knows what was delivered.
// The session's own part (reading the mail) is played by fixed answers.
//
//   python3 -m http.server 8130 --bind 127.0.0.1    (from the repository root)
//   NODE_PATH=$(npm root -g) node tests/e2e/oneallow.js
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
const say = (text) => console.log("  " + text);

// A scratch home folder: the script's private folder and the folder a session opens.
const home = fs.mkdtempSync(path.join(os.tmpdir(), "tracker-oneallow-"));
const PRIVATE = path.join(home, ".recruiting-tracker");
const PUBLIC = path.join(home, "RecruitingTracker");
fs.mkdirSync(PRIVATE);
fs.copyFileSync(path.join(ROOT, "fetch", "daily_fetch.py"), path.join(PRIVATE, "daily_fetch.py"));
const prepare = (...args) => execFileSync("python3", ["-I", path.join(PRIVATE, "daily_fetch.py"), "--prepare-only", ...args],
  { cwd: PRIVATE, encoding: "utf8", env: Object.assign({}, process.env, { HOME: home }) });
const sync = (name) => path.join(PUBLIC, "sync", name);
const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const iso = (daysAgo) => new Date(Date.now() - daysAgo * 86400000).toISOString().replace(/\.\d+Z$/, "+00:00");
const me = { name: "Sam Rivera", email: "sam.rivera@example.com" };
const person = (name, email) => ({ name, email });
const key = (id) => BigInt(id).toString(16);

function thread(id, subject, messages) {
  return {
    thread_id: id, thread_url: "https://mail.google.com/mail/?authuser=sam.rivera@example.com#all/" + key(id), subject,
    participants: [], message_count: messages.length, first_message_date: messages[0].date, last_message_date: messages[messages.length - 1].date,
    messages: messages.map((m) => ({ date: m.date, from: m.from, to: m.to, cc: [], subject, is_me: m.from.email === me.email, body: m.body }))
  };
}
const T1 = "1850000000000000001", T2 = "1850000000000000002", T3 = "1850000000000000003", T4 = "1850000000000000004", T5 = "1850000000000000005", T6 = "1850000000000000006", T7 = "1850000000000000007";
const maya1 = { date: iso(2), from: person("Maya Okafor", "maya.okafor@northwind.example"), to: [me], body: "Could you share a few times next week?" };
const MAIL = {
  generated_at: iso(0), account: me.email, threads: [
    thread(T1, "Intro call", [maya1]),
    thread(T2, "Fifteen minutes on healthcare strategy", [{ date: iso(7), from: me, to: [person("Priya Shah", "priya.shah@lakeside.example")], body: "Would you have 15 minutes?" }]),
    thread(T3, "Thank you for applying to Harbor Capital", [{ date: iso(2), from: person("Harbor Capital Careers", "no-reply@myworkday.example"), to: [me], body: "We received your application for Summer Associate." }]),
    thread(T4, "Big winter sale ends tonight", [{ date: iso(1), from: person("Shop", "deals@shop.example"), to: [me], body: "Save 40 percent." }]),
    thread(T5, "Your December electricity bill", [{ date: iso(1), from: person("City Power", "billing@citypower.example"), to: [me], body: "Your bill is due soon." }]),
    thread(T6, "Great meeting you on Saturday", [{ date: iso(1), from: person("Elena Marsh", "elena@brightline.example"), to: [me], body: "Let us stay in touch." }])
  ]
};
const LABELS = { [key(T1)]: "recruiting", [key(T2)]: "recruiting", [key(T3)]: "recruiting", [key(T4)]: "skip", [key(T5)]: "other_todo", [key(T6)]: "ask" };
const READINGS = {
  [key(T1)]: { type: "recruiting", gist: "Asked for my availability next week", people: [{ email: "maya.okafor@northwind.example", name: "Maya Okafor", company: "Northwind Labs", role: "Senior Recruiter", kind: "person" }], source: "inbound recruiter", events: ["They asked for availability next week"], excerpt: "Could you share a few times next week?", draft: "Hi Maya,\n\nThank you. I am free [Tuesday 2 pm].\n\nSam" },
  [key(T2)]: { type: "recruiting", gist: "I asked Priya for 15 minutes", people: [{ email: "priya.shah@lakeside.example", name: "Priya Shah", company: "Lakeside Health", kind: "person" }], draft: "Hi Priya,\n\nFollowing up on my note.\n\nSam" },
  [key(T3)]: { type: "recruiting", gist: "Sent an application receipt", people: [{ email: "no-reply@myworkday.example", name: "Harbor Capital Careers", company: "Harbor Capital", kind: "mailbox" }], application: { role: "Summer Associate", platform: "Workday" }, todo_title: "Review the Harbor Capital application receipt for Summer Associate" },
  [key(T5)]: { type: "other_todo", other: { title: "Pay the December electricity bill", category: "finance", sender: "City Power", high_stakes: true } }
};

// What the session's one save puts in the tracker: the conversation files it
// chose, the list of everything new, and its own answers.
function oneSave(labels, readings, extra) {
  const run = readJson(sync("run.json"));
  const out = Object.assign({ id: run.readings_doc_id, run: run.run, kind: "readings",
    labels: Object.fromEntries(Object.entries(labels).map(([k, label]) => [k, { label, why: "scripted" }])), readings, questions: {} }, extra || {});
  fs.writeFileSync(sync("out.json"), JSON.stringify(out));
  const files = Object.entries(labels).filter(([, label]) => label !== "skip").map(([k]) => sync(path.join("threads", k + ".json")));
  files.push(sync("stubs.json"), sync("out.json"));
  const saved = {};
  files.forEach((file) => { const doc = readJson(file); saved[P + "lists/inbox/" + doc.id] = doc; });
  return { saved, run: run.run, files: files.length };
}

(async () => {
  say("the timer's script lays out what is new, with no Claude involved");
  fs.writeFileSync(path.join(PRIVATE, "mail.json"), JSON.stringify(MAIL));
  fs.mkdirSync(PUBLIC, { recursive: true });
  fs.writeFileSync(path.join(PUBLIC, "tracker.json"), JSON.stringify({ slug: "slug-123", user: USER }));
  let out = prepare();
  assert.match(out, /6 new conversations/);
  let run = readJson(sync("run.json"));
  assert.equal(run.new_conversations, 6);
  assert.deepEqual(run.tracker, { slug: "slug-123", user: USER });
  const previews = readJson(sync("previews-01.json"));
  assert.equal(previews.length, 6);
  assert.ok(previews.every((p) => p.key && p.subject && p.file === "sync/threads/" + p.key + ".json" && !("body" in p)), "previews name the file of each conversation and hold no whole mail");
  assert.ok(previews.every((p) => fs.existsSync(path.join(PUBLIC, p.file))), "each conversation has its file");
  const mayaFile = readJson(sync(path.join("threads", key(T1) + ".json")));
  assert.equal(mayaFile.kind, "thread");
  assert.equal(mayaFile.id, "in_" + run.run + "_t_" + key(T1));
  assert.equal(mayaFile.thread.messages[0].body, "Could you share a few times next week?");
  assert.equal(readJson(sync("stubs.json")).threads.length, 6);
  assert.equal(readJson(sync("stubs.json")).my_name, "Sam Rivera");

  say("the session saves once: five conversation files, the list and its answers");
  let save = oneSave(LABELS, READINGS);
  assert.equal(save.files, 7);
  assert.ok(save.files <= 45, "it fits in one call");
  assert.ok(!JSON.stringify(save.saved).includes("Save 40 percent"), "the text of skipped mail is not uploaded");
  assert.ok(Object.keys(save.saved).every((k) => k.startsWith(P + "lists/inbox/in_" + save.run)), "everything lands in the person's own inbox, named after the run");
  fs.writeFileSync(sync("done.json"), JSON.stringify({ run: save.run }));

  say("the page applies it by itself when it opens, with no Gmail and no Claude call");
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.addInitScript((seed) => {
    if (!localStorage.getItem("seeded")) { localStorage.setItem("mock.db", JSON.stringify(seed)); localStorage.setItem("seeded", "1"); }
    localStorage.setItem("mock.scenario", JSON.stringify({ noConnector: true, noSample: true }));
  }, save.saved);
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
  assert.match(await page.textContent("#sync-detail"), /^Last sync .+ at \d{1,2}[:.]\d{2}/, "the card says when the sync happened, with the time");
  assert.match(await page.textContent("#sync-summary"), /mail fetched \d{1,2}[:.]\d{2}/, "and when the mail was fetched on the computer");
  const calls = await page.evaluate(() => ({ gmail: window.__CALLS__.gmail.length, claude: window.__CALLS__.claude.length }));
  assert.deepEqual(calls, { gmail: 0, claude: 0 });
  let db = await page.evaluate(() => window.__mockDb.read());
  const list = (name) => Object.keys(db).filter((k) => k.startsWith(P + "lists/" + name + "/")).map((k) => db[k]);
  const by = (name) => list("contacts").find((c) => c.name === name);
  assert.equal(list("inbox").length, 0, "every part of the save is removed once applied");
  assert.equal(by("Maya Okafor").stage, "response_received");
  assert.ok(by("Maya Okafor").draft_reply.startsWith("Hi Maya"));
  assert.equal(by("Maya Okafor").thread_id, key(T1));
  assert.equal(by("Priya Shah").stage, "follow_up_needed", "the stage rule ran in the page, not in the session");
  assert.equal(by("Harbor Capital Careers").kind, "mailbox");
  assert.ok(list("todos").some((t) => t.title === "Reply to Maya Okafor (Northwind Labs)" && t.priority === "high"));
  assert.ok(list("todos").some((t) => /^Review the Harbor Capital application receipt/.test(t.title)));
  assert.equal(list("other")[0].title, "Pay the December electricity bill");
  assert.equal(list("questions")[0].sender, "Elena Marsh");
  assert.equal(db[P + "meta"].source, "desktop");
  assert.equal(db[P + "meta"].my_name, "Sam Rivera");
  const seenText = JSON.stringify(list("seen"));
  for (const id of [T1, T2, T3, T4, T5, T6]) assert.ok(seenText.includes(key(id)), "the page remembers conversation " + id);

  say("the next run of the script knows the sync arrived: nothing is new");
  out = prepare();
  assert.match(out, /The last sync reached the tracker: 6 conversations recorded/);
  assert.match(out, /0 new conversations/);
  run = readJson(sync("run.json"));
  assert.equal(run.new_conversations, 0);
  assert.ok(!fs.existsSync(sync("previews-01.json")) && !fs.existsSync(sync("out.json")) && !fs.existsSync(sync("done.json")), "the folder starts afresh");

  say("new mail: a reply in a known conversation and one new conversation are the only ones laid out");
  const MAIL2 = JSON.parse(JSON.stringify(MAIL));
  MAIL2.threads[0] = thread(T1, "Intro call", [maya1,
    { date: iso(1), from: me, to: [person("Maya Okafor", "maya.okafor@northwind.example")], body: "Tuesday at 2 pm works." },
    { date: iso(0.2), from: person("Maya Okafor", "maya.okafor@northwind.example"), to: [me], body: "Confirmed for Tuesday at 2 pm. I will send an invite." }]);
  MAIL2.threads.push(thread(T7, "Weekly digest", [{ date: iso(0.1), from: person("News", "news@letters.example"), to: [me], body: "This week in tech." }]));
  fs.writeFileSync(path.join(PRIVATE, "mail.json"), JSON.stringify(MAIL2));
  out = prepare();
  assert.match(out, /2 new conversations/);
  assert.deepEqual(readJson(sync("previews-01.json")).map((p) => p.key).sort(), [key(T1), key(T7)].sort());

  say("a sync that never finished is laid out again in full the next time");
  out = prepare();
  assert.match(out, /2 new conversations/, "without the done file nothing is recorded as delivered");

  say("a sync that is running is left alone by the timer");
  run = readJson(sync("run.json"));
  fs.writeFileSync(sync("working.json"), JSON.stringify({ run: run.run }));
  out = prepare();
  assert.match(out, /A sync is in progress/);
  assert.equal(readJson(sync("run.json")).run, run.run, "the files the session is reading are not replaced");

  say("the second save: the reply confirms a call, and the page applies it over what it has");
  save = oneSave({ [key(T1)]: "recruiting", [key(T7)]: "skip" }, {
    [key(T1)]: { type: "recruiting", gist: "Confirmed Tuesday at 2 pm", people: [{ email: "maya.okafor@northwind.example", name: "Maya Okafor", company: "Northwind Labs", kind: "person" }],
      events: ["I proposed Tuesday at 2 pm", "They confirmed Tuesday at 2 pm"], excerpt: "Confirmed for Tuesday at 2 pm. I will send an invite.", meeting_confirmed: true, draft: null }
  });
  assert.equal(save.files, 3);
  fs.writeFileSync(sync("done.json"), JSON.stringify({ run: save.run }));
  await page.evaluate((docs) => { const all = window.__mockDb.read(); Object.assign(all, docs); localStorage.setItem("mock.db", JSON.stringify(all)); }, save.saved);
  await page.reload();
  await page.waitForSelector('body[data-loaded="true"]');
  await page.waitForFunction((prefix) => !Object.keys(window.__mockDb.read()).some((k) => k.startsWith(prefix)), P + "lists/inbox/", { timeout: 15000 });
  db = await page.evaluate(() => window.__mockDb.read());
  assert.equal(by("Maya Okafor").stage, "call_scheduled");
  assert.equal(by("Maya Okafor").draft_reply, null);
  assert.equal(list("contacts").filter((c) => c.name === "Maya Okafor").length, 1, "the same person, not a second record");
  assert.ok(JSON.stringify(list("seen")).includes(key(T7)), "the skipped digest is remembered");

  say("parts of a save that has not finished arriving are left alone");
  out = prepare();
  assert.match(out, /0 new conversations/);
  await page.evaluate((prefix) => {
    const all = window.__mockDb.read();
    const stamp = new Date().toISOString().replace(/[-:]/g, "").slice(0, 15);
    all[prefix + "in_r" + stamp + "_t_abc"] = { id: "in_r" + stamp + "_t_abc", run: "r" + stamp, kind: "thread", key: "abc", thread: { thread_id: "abc", subject: "x", message_count: 1, messages: [] } };
    localStorage.setItem("mock.db", JSON.stringify(all));
  }, P + "lists/inbox/");
  await page.reload();
  await page.waitForSelector('body[data-loaded="true"]');
  await page.click("#sync-button");
  await page.waitForSelector('#sync-card[data-state="ask"]', { timeout: 15000 });
  assert.match(await page.textContent("#sync-title"), /A sync is still arriving/);
  db = await page.evaluate(() => window.__mockDb.read());
  assert.equal(list("inbox").length, 1, "the part waits for the rest");

  assert.deepEqual(errors, [], "no page errors");
  await browser.close();
  fs.rmSync(home, { recursive: true, force: true });
  console.log("ALL PASSED");
})().catch((err) => {
  console.error("FAILED:", err && err.stack ? err.stack : err);
  try { fs.rmSync(home, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  process.exit(1);
});
