// End-to-end test: the real page, driven in a browser, with a stand-in for
// the Claude runtime (tests/e2e/mock-claude.js). It never touches a real
// mailbox or a real Claude account.
//
//   python3 -m http.server 8130 --directory .   (from the repository root)
//   NODE_PATH=$(npm root -g) node tests/e2e/run.js
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const SITE = process.env.SITE || "http://127.0.0.1:8130/";
const MOCK = fs.readFileSync(path.join(__dirname, "mock-claude.js"), "utf8");
const errors = [];
let step = "";
const say = (text) => { step = text; console.log("  " + text); };

async function open(browser, scenario, options) {
  const context = await browser.newContext(Object.assign({ viewport: { width: 1440, height: 900 } }, options || {}));
  await context.addInitScript((value) => { if (!localStorage.getItem("mock.scenario.fixed")) localStorage.setItem("mock.scenario", JSON.stringify(value)); }, scenario || {});
  await context.addInitScript(MOCK);
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(step + ": " + e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(step + ": console: " + m.text()); });
  await page.goto(SITE);
  await page.waitForSelector('body[data-loaded="true"]');
  return { context, page };
}

const cardState = (page, state) => page.waitForSelector('#sync-card[data-state="' + state + '"]', { timeout: 15000 });
const title = (page) => page.textContent("#sync-title");
const detail = (page) => page.textContent("#sync-detail");
const companies = (page) => page.$$eval("#companies .co h3", (hs) => hs.map((h) => h.textContent.trim()));
const names = (page) => page.$$eval("#companies .co-person .co-name", (ns) => ns.map((n) => n.textContent.replace(/example$/, "").trim()));
const db = (page) => page.evaluate(() => window.__mockDb.read());
const claudeCalls = (page) => page.evaluate(() => window.__CALLS__.claude.length);
const gmailCalls = (page) => page.evaluate(() => window.__CALLS__.gmail.map((c) => c.tool));
const toast = (page, re) => page.waitForFunction((src) => new RegExp(src).test(document.querySelector("#toast").textContent) && !document.querySelector("#toast").hidden, re.source, { timeout: 15000 });
const drawerOpen = (page) => page.waitForSelector("#drawer:not([hidden]) .drawer-head");
const noOverflow = (page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1);
const P = "data/users/u_test/";

// The one button that starts a sync: "Connect my Gmail" before the first
// sync, "Sync" after it.
// Press the button, choose a mail file in the chooser it opens, and wait for the sync that starts by itself.
async function syncFromFile(page, name, payload) {
  const button = (await page.isVisible("#sync-connect")) ? "#sync-connect" : "#sync-button";
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.click(button)]);
  await chooser.setFiles({ name: name, mimeType: "application/json", buffer: Buffer.from(JSON.stringify(payload)) });
  await page.waitForFunction(() => document.querySelector("#sync-card").getAttribute("data-state") !== "working" && !window.TrackerEngine.busy && document.querySelector("#sync-stop").hidden);
  await page.waitForSelector('body[data-loaded="true"]');
}

async function syncNow(page) {
  await page.click((await page.isVisible("#sync-connect")) ? "#sync-connect" : "#sync-button");
  await page.waitForSelector("#sync-stop", { state: "hidden", timeout: 20000 });
  await page.waitForFunction(() => !window.TrackerEngine.busy);
  await page.waitForSelector('body[data-loaded="true"]');
}

(async () => {
  const browser = await chromium.launch();

  // ------------------------------------------------------------------
  say("first visit: examples, clearly marked, nothing saved");
  let { context, page } = await open(browser, {});
  await cardState(page, "examples");
  assert.match(await title(page), /made up/);
  assert.ok(await page.isVisible("#sync-badge"), "the card itself says this is example data");
  assert.equal((await page.textContent("#sync-connect")).trim(), "Connect my Gmail");
  assert.ok(await page.isHidden("#sync-button"), "one button, not two, before the first sync");
  assert.ok(await page.isHidden("#sync-options-toggle"), "no Options button while the options are already on the page");
  assert.ok(await page.isHidden("#account"), "no mailbox is shown as connected yet");
  assert.equal(await page.$$eval("#sync-card .btn:not([hidden])", (bs) => bs.filter((b) => b.offsetParent !== null).length), 1, "the card has exactly one action button");
  assert.ok(await page.isHidden("#sync-source"), "no choice to make before connecting");
  assert.ok(await page.isHidden("#sync-file-row"), "and no steps to read");
  assert.ok((await names(page)).includes("Maya Okafor"));
  assert.ok(await page.$$eval(".sample-tag", (t) => t.length > 3), "example records carry a tag");
  assert.match(await page.textContent("#store-state"), /examples are not saved/);
  assert.match(await page.textContent("#meta"), /example data/);
  assert.ok(await page.$eval("#delete-data", (e) => e.hidden), "nothing to delete yet");
  await page.click("#tab-todos");
  await page.click('button[data-action="done"][data-id="t_0004"]');
  await toast(page, /Saved t_0004/);
  assert.deepEqual(await db(page), {}, "a change to an example writes nothing");
  await page.click("#tab-companies");
  assert.ok(await noOverflow(page));

  say("the period setting explains itself");
  assert.match(await page.textContent("#sync-days-label"), /Read mail from the last/);
  assert.ok(await page.isHidden("#days-info-tip"), "the explanation is out of the way until asked for");
  await page.hover("#days-info-btn");
  assert.ok(await page.isVisible("#days-info-tip"), "hovering the i shows it");
  assert.match(await page.textContent("#days-info-tip"), /How far back the page looks for mail/);
  await page.mouse.move(5, 5);
  assert.ok(await page.isHidden("#days-info-tip"));
  await page.click("#days-info-btn");
  await page.mouse.move(5, 5);
  assert.ok(await page.isVisible("#days-info-tip"), "a click pins it open, for screens with no hover");
  await page.keyboard.press("Escape");
  assert.ok(await page.isHidden("#days-info-tip"), "Escape closes it");
  await page.click("#days-info-btn");
  await page.click("#sync-title");
  assert.ok(await page.isHidden("#days-info-tip"), "a click elsewhere closes it");

  say("the other routes are behind a link, not a step on the way");
  assert.ok(await page.isChecked("#source-connector"));
  assert.equal((await page.textContent("#sync-alt")).trim(), "My Claude account cannot use connectors");
  await page.click("#sync-alt");
  assert.equal((await page.textContent("#sync-connect")).trim(), "Check for new mail");
  assert.ok(await page.isVisible("#sync-desktop-row"), "the sync from the computer comes first");
  assert.match(await page.textContent("#sync-desktop-row"), /type \/sync/);
  assert.match(await page.textContent("#sync-desktop-row"), /allow one save/);
  assert.ok(await page.isHidden("#sync-file-row"));
  await page.click("#sync-use-file");
  assert.equal((await page.textContent("#sync-connect")).trim(), "Choose my mail file");
  assert.ok(await page.isVisible("#sync-file-row"));
  assert.match(await page.textContent("#sync-file-row"), /you choose the file here/);
  assert.equal(await page.$$eval("#sync-file-row ol li", (items) => items.length), 2, "set up once, then press and choose");
  assert.ok(await page.isHidden("#sync-desktop-row"));
  await page.click("#sync-use-desktop");
  assert.ok(await page.isVisible("#sync-desktop-row"));
  await page.click("#sync-alt");
  assert.equal((await page.textContent("#sync-connect")).trim(), "Connect my Gmail");
  assert.ok(await page.isHidden("#sync-file-row"));
  assert.ok(await page.isHidden("#sync-desktop-row"));
  assert.equal(await claudeCalls(page), 0, "nothing was read or asked yet");
  assert.deepEqual(await gmailCalls(page), []);

  say("sync through the Gmail connector");
  await syncNow(page);
  await cardState(page, "ok");
  assert.equal(await title(page), "Connected to sam.rivera@example.com", "the connected mailbox is named");
  assert.match(await detail(page), /^Last sync /);
  assert.equal((await page.textContent("#account")).trim(), "sam.rivera@example.com", "and shown in the top bar");
  assert.ok(await page.isVisible("#account"));
  assert.ok(await page.isHidden("#sync-badge"));
  assert.equal((await page.textContent("#sync-button")).trim(), "Sync", "after the first sync the button syncs");
  assert.ok(await page.isVisible("#sync-button"));
  assert.ok(await page.isVisible("#sync-options-toggle"));
  assert.ok(await page.isHidden("#sync-connect"));
  assert.ok(await page.isHidden("#sync-options"));
  await page.click("#sync-options-toggle");
  assert.ok(await page.isVisible("#sync-source"), "once connected, Options lets you change how mail is read");
  await page.click("#sync-options-toggle");
  let got = await names(page);
  assert.deepEqual(got.slice().sort(), ["Daniel Reyes", "Maya Okafor", "Priya Shah"], "the people come from the mail, the examples are gone: " + got);
  assert.deepEqual((await companies(page)).slice().sort(), ["Lakeside Health", "Northwind Labs"]);
  assert.equal(await page.$$eval(".sample-tag", (t) => t.length), 0);
  let stored = await db(page);
  const contacts = Object.keys(stored).filter((k) => k.startsWith(P + "lists/contacts/")).map((k) => stored[k]);
  assert.equal(contacts.length, 4, "three people and one company mailbox");
  const by = (name) => contacts.find((c) => c.name === name);
  assert.equal(by("Maya Okafor").stage, "response_received");
  assert.equal(by("Maya Okafor").email, "maya.okafor@northwind.example");
  assert.ok(by("Maya Okafor").draft_reply.includes("Hi Maya"));
  assert.ok(!/quoted text/.test(JSON.stringify(by("Maya Okafor"))), "quoted earlier text is not stored");
  assert.ok(by("Maya Okafor").thread_url.startsWith("https://mail.google.com/"));
  assert.equal(by("Priya Shah").stage, "follow_up_needed");
  assert.equal(by("Priya Shah").last_touch_by, "me");
  assert.equal(by("Priya Shah").first_reply, null);
  assert.ok(by("Priya Shah").draft_reply, "a follow-up draft is written");
  assert.equal(by("Daniel Reyes").stage, "call_scheduled");
  assert.equal(by("Daniel Reyes").draft_reply, null);
  assert.equal(by("Harbor Capital Careers").kind, "mailbox");
  assert.equal(by("Harbor Capital Careers").draft_reply, null);
  const todos = Object.keys(stored).filter((k) => k.startsWith(P + "lists/todos/")).map((k) => stored[k]);
  assert.ok(todos.some((t) => t.title === "Reply to Maya Okafor (Northwind Labs)" && t.priority === "high"));
  assert.ok(todos.some((t) => t.title === "Follow up with Priya Shah (Lakeside Health)" && t.priority === "medium"));
  assert.ok(todos.some((t) => /^Review the Harbor Capital application receipt/.test(t.title) && t.priority === "low"));
  assert.ok(todos.some((t) => /^Prepare for the call with Daniel Reyes/.test(t.title)));
  const other = Object.keys(stored).filter((k) => k.startsWith(P + "lists/other/")).map((k) => stored[k]);
  assert.equal(other.length, 1);
  assert.equal(other[0].title, "Pay the December electricity bill");
  assert.equal(other[0].priority, "high");
  const questions = Object.keys(stored).filter((k) => k.startsWith(P + "lists/questions/")).map((k) => stored[k]);
  assert.equal(questions.length, 1);
  assert.equal(questions[0].sender, "Elena Marsh");
  const meta = stored[P + "meta"];
  assert.ok(meta && meta.last_sync, "the run is remembered");
  assert.deepEqual(meta.my_addresses, ["sam.rivera@example.com"], "the owner's address is learned from sent mail");
  assert.equal(meta.my_name, "Sam Rivera");
  assert.ok(Object.keys(stored).some((k) => k.startsWith(P + "lists/seen/")), "sorted threads are remembered");
  assert.ok(Object.keys(stored).every((k) => k.startsWith(P)), "everything is in the viewer's private area");
  const prompts = await page.evaluate(() => window.__CALLS__.claude);
  assert.ok(!prompts.some((p) => /Big winter sale/.test(p)), "promotions never reach Claude");
  assert.ok(prompts.length <= 4, "a small sync takes few Claude calls, took " + prompts.length);
  const tools = await gmailCalls(page);
  assert.ok(tools.every((t) => t === "search_threads" || t === "get_thread"), "only the two read tools are used");
  assert.equal(tools.filter((t) => t === "search_threads").length, 1);
  assert.ok(tools.filter((t) => t === "get_thread").length <= 6);
  const summary = await page.textContent("#sync-summary");
  for (const word of ["Who wrote", "Maya Okafor", "Company mail", "Harbor Capital Careers", "Ask me", "Elena Marsh", "Other todos", "New people"]) assert.ok(summary.includes(word), "summary shows " + word);
  assert.match(await page.textContent("#store-state"), /Saved in your Claude account/);
  assert.ok(await page.$eval("#delete-data", (e) => !e.hidden), "the delete button is offered once there is data");

  say("the dashboard on synced data");
  await page.click("#tab-todos");
  assert.ok((await page.textContent("#mail-panel")).includes("Harbor Capital Careers"));
  assert.ok((await page.textContent("#todo-list")).includes("Review the Harbor Capital application receipt"), "company mail shows as a todo");
  await page.click("#tab-other");
  assert.ok((await page.textContent("#other-list")).includes("Pay the December electricity bill"));
  await page.click("#tab-ask");
  assert.ok((await page.textContent("#ask-list")).includes("Elena Marsh"));
  await page.click("#tab-people");
  assert.equal(await page.textContent('#people-groups [data-count="needs_reply"]'), "1");
  assert.equal(await page.textContent('#people-groups [data-count="no_reply"]'), "1");
  await page.click("#tab-companies");

  say("a second sync with no new mail asks Claude nothing");
  let before = await claudeCalls(page);
  await syncNow(page);
  assert.equal(await claudeCalls(page), before, "no new threads, no Claude calls");
  assert.match(await detail(page), /nothing new/);

  say("reload: the data is still there");
  await page.reload();
  await page.waitForSelector('body[data-loaded="true"]');
  await cardState(page, "ok");
  assert.deepEqual((await names(page)).slice().sort(), ["Daniel Reyes", "Maya Okafor", "Priya Shah"]);
  assert.ok(await page.isChecked("#source-connector"), "the mail source is remembered");

  say("a rewrite request is fulfilled straight away");
  const maya = await page.$eval("#companies .co-person", (row) => row.getAttribute("data-id"));
  const mayaId = contacts.find((c) => c.name === "Maya Okafor").id;
  await page.click('.co-person[data-id="' + mayaId + '"]');
  await drawerOpen(page);
  assert.ok((await page.textContent("#drawer-panel")).includes("Could you share a few times"));
  await page.click("#drawer-panel details.rewrite summary");
  await page.fill('#drawer-panel form[data-form="rewrite"] textarea', "Shorter. Mention Tuesday.");
  await page.click('#drawer-panel form[data-form="rewrite"] button[type="submit"]');
  await toast(page, /The draft is rewritten/);
  await page.waitForFunction(() => document.querySelector("#drawer-panel").textContent.includes("Rewritten: Shorter. Mention Tuesday."));
  assert.ok(await page.isVisible("#drawer"), "the person's panel stays open through the rewrite");
  stored = await db(page);
  assert.equal(stored[P + "lists/contacts/" + mayaId].draft_request, null);
  assert.ok(stored[P + "lists/contacts/" + mayaId].history.some((h) => /Draft rewritten on request: Shorter/.test(h.event)));
  assert.deepEqual(stored[P + "meta"].draft_preferences, ["Shorter. Mention Tuesday."]);
  assert.ok(maya);

  say("notes, respond-on and an own todo are saved and survive a sync");
  await page.fill('#drawer-panel form[data-form="note"] textarea', "Keep it short with her");
  await page.click('#drawer-panel form[data-form="note"] button[type="submit"]');
  await toast(page, /Note saved/);
  await page.click("#drawer-panel .drawer-close");
  await page.click("#tab-todos");
  await page.click("#add-todo-toggle");
  await page.fill("#add-todo-title", "Update my resume");
  await page.click('#add-todo-form button[type="submit"]');
  await toast(page, /Added t_/);
  stored = await db(page);
  const mine = Object.keys(stored).filter((k) => k.startsWith(P + "lists/todos/")).map((k) => stored[k]).find((t) => t.title === "Update my resume");
  assert.equal(mine.source, "dashboard");
  assert.deepEqual(stored[P + "lists/contacts/" + mayaId].owner_notes.map((n) => n.text), ["Keep it short with her"]);

  say("marking the reply done records that it was sent");
  const replyTodo = Object.keys(stored).filter((k) => k.startsWith(P + "lists/todos/")).map((k) => stored[k]).find((t) => /^Reply to Maya/.test(t.title));
  await page.check("#todo-show-linked");
  await page.click('button[data-action="done"][data-id="' + replyTodo.id + '"]');
  await toast(page, /Saved/);
  stored = await db(page);
  assert.equal(stored[P + "lists/todos/" + replyTodo.id].status, "done");
  assert.equal(stored[P + "lists/contacts/" + mayaId].stage, "emailed");
  assert.equal(stored[P + "lists/contacts/" + mayaId].last_touch_by, "me");

  say("new mail: a reply, a closed person writing back, an answered question");
  const priyaId = contacts.find((c) => c.name === "Priya Shah").id;
  await page.click("#tab-companies");
  await page.click('.co-person[data-id="' + priyaId + '"]');
  await drawerOpen(page);
  await page.click('#drawer-panel button[data-action="close-contact"]');
  await toast(page, /Closed/);
  await page.click("#drawer-panel .drawer-close").catch(() => {});
  await page.click("#tab-ask");
  await page.click('#ask-list button[data-answer="track"]');
  await toast(page, /next sync acts/);
  await page.evaluate(() => {
    const m = window.__mockMail;
    const mail = m.get();
    const find = (id) => mail.find((t) => t.id === id);
    find("19a01").subject = "Re: Intro call";
    find("19a01").messages.push({ from: "Maya Okafor <maya.okafor@northwind.example>", to: [m.me], date: new Date().toISOString(), text: "Thursday works for me." });
    find("19a02").subject = "Checking in";
    find("19a02").messages.push({ from: "Priya Shah <priya.shah@lakeside.example>", to: [m.me], date: new Date(Date.now() + 86400000).toISOString(), text: "Sorry for the delay, happy to chat." });
    m.set(mail);
  });
  before = await claudeCalls(page);
  await page.click("#tab-companies");
  await syncNow(page);
  stored = await db(page);
  assert.equal(stored[P + "lists/contacts/" + mayaId].stage, "response_received", "Maya wrote again");
  assert.equal(stored[P + "lists/contacts/" + priyaId].stage, "response_received", "a closed person who writes is back in the loop");
  assert.ok(stored[P + "lists/contacts/" + priyaId].history.some((h) => h.event === "Reopened: they wrote after the close"));
  const elena = Object.keys(stored).filter((k) => k.startsWith(P + "lists/contacts/")).map((k) => stored[k]).find((c) => c.name === "Elena Marsh");
  assert.ok(elena, "the tracked question became a contact");
  const q = Object.keys(stored).filter((k) => k.startsWith(P + "lists/questions/")).map((k) => stored[k])[0];
  assert.equal(q.status, "resolved");
  assert.match(q.result, /^contact c_/);
  assert.deepEqual(stored[P + "lists/contacts/" + mayaId].owner_notes.map((n) => n.text), ["Keep it short with her"], "the owner's note is untouched");
  assert.equal(stored[P + "lists/todos/" + mine.id].status, "open");
  assert.equal(stored[P + "lists/todos/" + mine.id].title, "Update my resume");
  assert.ok((await page.textContent("#sync-summary")).includes("Reopened"));
  assert.ok((await claudeCalls(page)) - before <= 2, "only the changed threads were read");
  await context.close();

  // ------------------------------------------------------------------
  say("no Gmail connector: the page says so and offers the sync from the computer, then the mail file by hand");
  ({ context, page } = await open(browser, { noConnector: true }));
  await page.waitForFunction(() => document.querySelector("#source-connector").disabled);
  assert.ok(await page.isChecked("#source-desktop"));
  assert.match(await detail(page), /no Gmail connector for this page/);
  assert.match(await detail(page), /Your computer can fetch your mail/);
  assert.ok(await page.isVisible("#sync-desktop-row"));
  assert.ok(await page.isHidden("#sync-alt"), "no link back to a connector that is not there");
  assert.equal((await page.textContent("#sync-connect")).trim(), "Check for new mail");
  await page.click("#sync-connect");
  await cardState(page, "ask");
  assert.match(await title(page), /Nothing new from your computer/);
  assert.match(await detail(page), /type \/sync and allow the one save/);
  assert.ok(await page.isVisible("#sync-connect"), "the button is still there to check again");
  await page.click("#sync-use-file");
  assert.equal((await page.textContent("#sync-connect")).trim(), "Choose my mail file");
  say("one press opens the file chooser, and choosing the file starts the sync");
  const iso = (days) => new Date(Date.now() - days * 86400000).toISOString();
  const mailFile = { generated_at: iso(0), account: "sam.rivera@example.com", threads: [{
    thread_id: "1850123456789012345", thread_url: "https://mail.google.com/mail/?authuser=sam.rivera@example.com#all/19ac6b8e4c2a1b79", subject: "Coffee next week", message_count: 1,
    messages: [{ date: iso(1), from: { name: "Ravi Kumar", email: "ravi@acme.example" }, to: [{ name: "Sam Rivera", email: "sam.rivera@example.com" }], cc: [], subject: "Coffee next week", is_me: false, body: "Would you like to grab a coffee next week?" }] }] };
  await syncFromFile(page, "mail.json", mailFile);
  await cardState(page, "ok");
  assert.deepEqual(await names(page), ["Ravi Kumar"]);
  assert.deepEqual(await gmailCalls(page), [], "the connector is never called on the file route");
  stored = await db(page);
  assert.equal(stored[P + "meta"].source, "file");
  assert.equal((await page.textContent("#account")).trim(), "sam.rivera@example.com", "the mail file names its mailbox");
  const ravi = Object.keys(stored).filter((k) => k.startsWith(P + "lists/contacts/")).map((k) => stored[k])[0];
  assert.equal(ravi.thread_id, BigInt("1850123456789012345").toString(16));
  assert.equal(ravi.stage, "response_received");
  assert.equal((await page.textContent("#sync-button")).trim(), "Sync", "after the first sync the button is Sync");
  assert.match(await detail(page), /^Last sync .+ at \d{1,2}[:.]\d{2}/, "the card gives the time of the sync");
  assert.match(await page.textContent("#sync-summary"), /mail fetched/, "and when the mail file was made");
  say("the same file again finds nothing new");
  const callsBefore = await claudeCalls(page);
  await syncFromFile(page, "mail.json", mailFile);
  await cardState(page, "ok");
  assert.equal(await claudeCalls(page), callsBefore, "nothing is read twice");
  say("an old mail file is read, and the page says it is old");
  const oldFile = JSON.parse(JSON.stringify(mailFile));
  oldFile.generated_at = iso(3);
  oldFile.threads.push({ thread_id: "1850123456789012399", subject: "Intro call", message_count: 1,
    messages: [{ date: iso(4), from: { name: "Lena Ortiz", email: "lena@harbor.example" }, to: [{ name: "Sam Rivera", email: "sam.rivera@example.com" }], cc: [], subject: "Intro call", is_me: false, body: "Happy to do an intro call. Are you free Thursday?" }] });
  await syncFromFile(page, "mail.json", oldFile);
  await cardState(page, "ask");
  assert.match(await title(page), /That mail file is from/);
  assert.match(await detail(page), /Fetch mail now/);
  assert.deepEqual((await names(page)).sort(), ["Lena Ortiz", "Ravi Kumar"], "it was read all the same");
  say("a file that is not a mail file is refused, and nothing is lost");
  await syncFromFile(page, "notes.json", { hello: 1 });
  await cardState(page, "error");
  assert.match(await detail(page), /not a mail file/);
  assert.deepEqual((await names(page)).sort(), ["Lena Ortiz", "Ravi Kumar"]);
  await context.close();

  // ------------------------------------------------------------------
  say("Claude's limit is reached part way: what was finished is kept, the next sync continues");
  ({ context, page } = await open(browser, { limitAfter: 1 }));
  await syncNow(page);
  await cardState(page, "error");
  assert.match(await title(page), /did not finish/);
  assert.match(await detail(page), /usage limit/);
  stored = await db(page);
  assert.ok(stored[P + "meta"], "the partial run is recorded");
  assert.equal(Object.keys(stored).filter((k) => k.startsWith(P + "lists/contacts/")).length, 0, "no thread was read in full yet");
  assert.equal(Object.keys(stored).filter((k) => k.startsWith(P + "lists/questions/")).length, 1, "the sorting that finished is kept");
  await page.evaluate(() => { localStorage.setItem("mock.scenario.fixed", "1"); localStorage.setItem("mock.scenario", "{}"); });
  await page.reload();
  await page.waitForSelector('body[data-loaded="true"]');
  await cardState(page, "error");
  assert.match(await title(page), /stopped early/);
  await syncNow(page);
  await cardState(page, "ok");
  // Threads the first run had sorted but not read are picked up again.
  assert.ok((await names(page)).length >= 3, "the second run finished the job: " + (await names(page)));
  await context.close();

  // ------------------------------------------------------------------
  say("Gmail permission declined: a clear message, examples stay");
  ({ context, page } = await open(browser, { gmailDeclined: true }));
  await syncNow(page);
  await cardState(page, "error");
  assert.match(await detail(page), /not allowed to read Gmail/);
  assert.deepEqual(await db(page), {}, "a sync that got nowhere saves nothing");
  assert.ok((await names(page)).includes("Maya Okafor"), "the examples are still shown");
  assert.match(await page.textContent("#store-state"), /examples are not saved/);
  await context.close();

  say("Claude permission declined: a clear message");
  ({ context, page } = await open(browser, { claudeDenied: true }));
  await syncNow(page);
  await cardState(page, "error");
  assert.match(await detail(page), /not allowed to use Claude/);
  assert.deepEqual(await db(page), {});
  await context.close();

  say("delete my tracker data");
  ({ context, page } = await open(browser, {}));
  await syncNow(page);
  await cardState(page, "ok");
  await page.click("#about summary");
  await page.click("#delete-data");
  assert.ok(await page.isVisible("#delete-confirm"));
  await page.click("#delete-yes");
  await toast(page, /is deleted/);
  assert.deepEqual(await db(page), {});
  await cardState(page, "examples");
  await context.close();

  say("opened outside Claude: examples only, sync off");
  ({ context, page } = await open(browser, { outside: true }));
  await cardState(page, "examples");
  assert.match(await detail(page), /outside Claude/);
  assert.ok(await page.isDisabled("#sync-connect"));
  assert.ok(await page.isHidden("#sync-options"));
  await context.close();

  say("saved data not reached: nothing is offered that could overwrite it");
  ({ context, page } = await open(browser, { dbFromCache: true }));
  await cardState(page, "error");
  assert.match(await title(page), /could not be reached/);
  assert.ok(await page.isDisabled("#sync-connect"));
  assert.ok(await page.isDisabled("#sync-button"));
  await context.close();

  // ------------------------------------------------------------------
  say("phone width and dark theme");
  ({ context, page } = await open(browser, {}, { viewport: { width: 390, height: 844 } }));
  assert.ok(await page.isVisible("#sync-options"));
  assert.ok(await noOverflow(page), "no sideways scroll with examples and the options open");
  await page.click("#days-info-btn");
  assert.ok(await page.isVisible("#days-info-tip"));
  assert.ok(await page.$eval("#days-info-tip", (e) => { const r = e.getBoundingClientRect(); return r.left >= 0 && r.right <= window.innerWidth; }), "the explanation fits on a phone");
  assert.ok(await noOverflow(page));
  await page.click("#days-info-btn");
  await page.mouse.move(5, 5);
  assert.ok(await page.isHidden("#days-info-tip"), "a second tap closes it");
  await syncNow(page);
  assert.ok(await noOverflow(page), "no sideways scroll with the summary");
  for (const tab of ["people", "todos", "other", "ask"]) { await page.click("#tab-" + tab); assert.ok(await noOverflow(page), tab + " fits"); }
  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
  const darkBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "light"));
  const lightBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  assert.equal(darkBg, "rgb(0, 0, 0)");
  assert.equal(lightBg, "rgb(245, 245, 247)");
  await context.close();

  await browser.close();
  assert.deepEqual(errors, [], "no page errors");
  console.log("ALL PASSED");
})().catch((err) => {
  console.error("FAILED at: " + step);
  console.error(err && err.stack ? err.stack.split("\n").slice(0, 8).join("\n") : err);
  if (errors.length) console.error("page errors:\n" + errors.join("\n"));
  process.exit(1);
});
