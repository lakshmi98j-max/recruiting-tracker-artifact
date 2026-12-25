// Unit tests for the rules. Run with: node --test tests/
const test = require("node:test");
const assert = require("node:assert/strict");
const R = require("../assets/rules.js");

const TODAY = "2026-12-24";
const ME = "owner@example.com";

function fresh() {
  const meta = R.newMeta(TODAY);
  meta.my_addresses = [ME];
  meta.my_name = "Sam Rivera";
  const data = { contacts: [], todos: [], other: [], questions: [] };
  return { data, meta, ctx: R.newContext(TODAY, meta) };
}

// A thread in the normalized shape, from short descriptions.
function thread(id, messages, extra) {
  const msgs = messages.map((m, i) => {
    const when = new Date(m.day + "T12:00:00").getTime() + i;
    return {
      id: id + "-" + i, when, day: m.day, email: m.me ? ME : m.from, name: m.me ? "Sam Rivera" : (m.name || ""),
      to: (m.to || (m.me ? [] : [ME])).map((e) => ({ email: e, name: "" })), labels: m.labels || [], subject: "Hello",
      snippet: m.text || "", body: m.text || "", isMe: !!m.me
    };
  });
  return Object.assign({ id, url: "https://mail.google.com/mail/#all/" + id, subject: "Hello", count: msgs.length, messages: msgs, full: true }, extra || {});
}

function person(email, name, company, extra) {
  return Object.assign({ type: "recruiting", gist: "Asked for my availability", people: [{ email, name, company, role: "Recruiter", kind: "person" }] }, extra || {});
}

test("an inbound message from a person: reply owed, high todo, draft kept", () => {
  const { data, ctx } = fresh();
  const t = thread("a1", [{ from: "maya@northwind.com", name: "Maya Okafor", day: "2026-12-23", text: "Could you share times?" }]);
  const note = R.applyThread(data, t, person("maya@northwind.com", "Maya Okafor", "Northwind", { draft: "Hi Maya, ...", events: ["Maya asked for times"] }), ctx);
  assert.match(note, /^contact c_0001$/);
  const c = data.contacts[0];
  assert.equal(c.stage, "response_received");
  assert.equal(c.last_touch_by, "them");
  assert.equal(c.first_reply, "2026-12-23");
  assert.equal(c.kind, "person");
  assert.equal(c.draft_reply, "Hi Maya, ...");
  assert.equal(c.thread_url, t.url);
  assert.equal(data.todos.length, 1);
  assert.equal(data.todos[0].priority, "high");
  assert.equal(data.todos[0].title, "Reply to Maya Okafor (Northwind)");
  assert.equal(ctx.summary.who_wrote.length, 1);
  assert.equal(ctx.summary.new_contacts.length, 1);
});

test("the owner's reply settles the reply todo and the person waits", () => {
  const { data, ctx } = fresh();
  R.applyThread(data, thread("a1", [{ from: "maya@northwind.com", name: "Maya Okafor", day: "2026-12-20" }]), person("maya@northwind.com", "Maya Okafor", "Northwind", { draft: "x" }), ctx);
  const t2 = thread("a1", [{ from: "maya@northwind.com", name: "Maya Okafor", day: "2026-12-20" }, { me: true, to: ["maya@northwind.com"], day: "2026-12-24" }]);
  R.applyThread(data, t2, person("maya@northwind.com", "Maya Okafor", "Northwind", { gist: "I sent my times", draft: "should be ignored" }), ctx);
  const c = data.contacts[0];
  assert.equal(c.stage, "emailed");
  assert.equal(c.last_touch_by, "me");
  assert.equal(c.draft_reply, null);
  assert.equal(c.next_action_date, "2026-12-28");
  assert.equal(data.todos[0].status, "done");
  assert.equal(data.todos[0].completed, "2026-12-24");
  assert.equal(data.contacts.length, 1);
});

test("the owner's own outreach creates the contact; four quiet days make a follow-up", () => {
  const { data, ctx } = fresh();
  const t = thread("b1", [{ me: true, to: ["priya@lakeside.org"], day: "2026-12-22", text: "Would you have 15 minutes?" }]);
  R.applyThread(data, t, { type: "recruiting", gist: "I asked for 15 minutes", people: [{ email: "priya@lakeside.org", name: "Priya Shah", company: "Lakeside Health", kind: "person" }] }, ctx);
  const c = data.contacts[0];
  assert.equal(c.stage, "emailed");
  assert.equal(c.first_reply, null);
  assert.equal(data.todos.length, 0);
  // Two days later nothing changes; five days later a follow-up is due.
  const later = R.newContext("2026-12-27", ctx.meta);
  R.dailyPass(data, later);
  assert.equal(c.stage, "follow_up_needed");
  assert.equal(data.todos.length, 1);
  assert.equal(data.todos[0].title, "Follow up with Priya Shah (Lakeside Health)");
  assert.equal(data.todos[0].priority, "medium");
  assert.deepEqual(later.needs_draft, ["c_0001"]);
  // Running the pass again adds nothing.
  const again = R.newContext("2026-12-27", ctx.meta);
  R.dailyPass(data, again);
  assert.equal(data.todos.length, 1);
});

test("a calendar acceptance schedules the call and owes nothing", () => {
  const { data, ctx } = fresh();
  const t = thread("c1", [{ me: true, to: ["dan@northwind.com"], day: "2026-12-20" }, { from: "dan@northwind.com", name: "Daniel Reyes", day: "2026-12-22", text: "Accepted" }]);
  R.applyThread(data, t, person("dan@northwind.com", "Daniel Reyes", "Northwind", { calendar_acceptance: true, meeting_date: "2026-12-29", draft: "not needed" }), ctx);
  const c = data.contacts[0];
  assert.equal(c.stage, "call_scheduled");
  assert.equal(c.draft_reply, null);
  assert.equal(c.next_action_date, "2026-12-29");
  assert.equal(data.todos[0].title, "Prepare for the call with Daniel Reyes (Northwind)");
  // The stage holds until the day after the call, then a thank-you is due.
  R.dailyPass(data, R.newContext("2026-12-29", ctx.meta));
  assert.equal(c.stage, "call_scheduled");
  const after = R.newContext("2026-12-30", ctx.meta);
  R.dailyPass(data, after);
  assert.notEqual(c.stage, "call_scheduled");
  assert.ok(data.todos.some((x) => /^Send a thank-you note to Daniel Reyes/.test(x.title) && x.status === "open"));
  assert.ok(data.todos.some((x) => /^Prepare for the call/.test(x.title) && x.status === "done"));
});

test("a closed person who writes comes back; one who has not stays closed", () => {
  const { data, ctx } = fresh();
  data.contacts.push({ id: "c_0001", name: "Sean Park", email: "sean@harbor.com", company: "Harbor", kind: "person", stage: "closed", last_touch: "2026-12-01", last_touch_by: "me",
    first_reply: null, history: [{ date: "2026-12-10", event: "Closed from the dashboard" }], owner_notes: [], thread_id: "d1", updated_at: "2026-12-10" });
  // The same old thread, nothing new: stays closed.
  let note = R.applyThread(data, thread("d1", [{ me: true, to: ["sean@harbor.com"], day: "2026-12-01" }]), person("sean@harbor.com", "Sean Park", "Harbor"), ctx);
  assert.match(note, /nothing new/);
  assert.equal(data.contacts[0].stage, "closed");
  // He writes after the close: reopened, whatever the message is.
  note = R.applyThread(data, thread("d1", [{ me: true, to: ["sean@harbor.com"], day: "2026-12-01" }, { from: "sean@harbor.com", name: "Sean Park", day: "2026-12-20", text: "Out of office" }]),
    person("sean@harbor.com", "Sean Park", "Harbor", { gist: "Sent an out-of-office reply" }), ctx);
  assert.equal(data.contacts[0].stage, "response_received");
  assert.equal(ctx.summary.reopened.length, 1);
  assert.ok(data.contacts[0].history.some((h) => h.event === "Reopened: they wrote after the close"));
});

test("the owner writing to a closed person asks, and does not reopen", () => {
  const { data, ctx } = fresh();
  data.contacts.push({ id: "c_0001", name: "Sean Park", email: "sean@harbor.com", company: "Harbor", kind: "person", stage: "closed", last_touch: "2026-12-01", last_touch_by: "them",
    first_reply: "2026-12-01", history: [{ date: "2026-12-10", event: "Closed from the dashboard" }], owner_notes: [], thread_id: "d1", updated_at: "2026-12-10" });
  R.applyThread(data, thread("d1", [{ from: "sean@harbor.com", day: "2026-12-01" }, { me: true, to: ["sean@harbor.com"], day: "2026-12-21" }]), person("sean@harbor.com", "Sean Park", "Harbor"), ctx);
  assert.equal(data.contacts[0].stage, "closed");
  assert.equal(data.questions.length, 1);
  assert.equal(data.questions[0].kind, "closed_owner_wrote");
  // Answering "track" reopens.
  data.questions[0].answer = "track";
  const next = R.newContext(TODAY, ctx.meta);
  const forced = R.resolveAnswers(data, next);
  assert.equal(forced.length, 0);
  assert.notEqual(data.contacts[0].stage, "closed");
  assert.equal(data.questions[0].status, "resolved");
});

test("company mail is a mailbox: a receipt becomes one Review todo, updated in place", () => {
  const { data, ctx } = fresh();
  const t = thread("e1", [{ from: "no-reply@myworkday.com", name: "Harbor Capital Careers", day: "2026-12-22", text: "We received your application" }]);
  R.applyThread(data, t, { type: "recruiting", gist: "Sent an application receipt", people: [{ email: "no-reply@myworkday.com", name: "Harbor Capital Careers", company: "Harbor Capital", kind: "mailbox" }],
    application: { role: "Summer Associate", platform: "Workday" }, todo_title: "Review the Harbor Capital application receipt for Summer Associate", draft: "nope" }, ctx);
  const c = data.contacts[0];
  assert.equal(c.kind, "mailbox");
  assert.equal(c.draft_reply, null);
  assert.equal(c.source, "application");
  assert.ok(c.history.some((h) => h.event === "Applied to Summer Associate via Workday"));
  assert.equal(data.todos.length, 1);
  assert.equal(data.todos[0].priority, "low");
  assert.match(data.todos[0].title, /^Review the Harbor Capital application receipt/);
  assert.equal(ctx.summary.company_mail.length, 1);
  assert.equal(ctx.summary.who_wrote.length, 0);
  // A second message that asks for nothing updates the same Review todo.
  const t2 = thread("e1", [{ from: "no-reply@myworkday.com", name: "Harbor Capital Careers", day: "2026-12-22" }, { from: "no-reply@myworkday.com", name: "Harbor Capital Careers", day: "2026-12-23" }]);
  R.applyThread(data, t2, { type: "recruiting", gist: "Sent a status update", people: [{ email: "no-reply@myworkday.com", kind: "mailbox", company: "Harbor Capital" }], todo_title: "Review the Harbor Capital status update" }, ctx);
  assert.equal(data.todos.length, 1);
  assert.equal(data.todos[0].title, "Review the Harbor Capital status update");
  // A message that asks for something adds an action todo beside it.
  const t3 = thread("e1", [{ from: "no-reply@myworkday.com", day: "2026-12-22" }, { from: "no-reply@myworkday.com", day: "2026-12-23" }, { from: "no-reply@myworkday.com", day: "2026-12-24" }]);
  R.applyThread(data, t3, { type: "recruiting", gist: "Asked for an assessment", people: [{ email: "no-reply@myworkday.com", kind: "mailbox" }], asks_action: true, due: "2026-12-26", todo_title: "Complete the Harbor Capital online assessment" }, ctx);
  assert.equal(data.todos.length, 2);
  const action = data.todos.find((x) => /^Complete/.test(x.title));
  assert.equal(action.priority, "high");
  assert.equal(action.due, "2026-12-26");
  assert.equal(c.next_action, "Complete the Harbor Capital online assessment");
});

test("a system address is a mailbox even when Claude calls it a person", () => {
  const { data, ctx } = fresh();
  R.applyThread(data, thread("f1", [{ from: "noreply@greenhouse.io", name: "Acme", day: "2026-12-23" }]), { type: "recruiting", people: [{ email: "noreply@greenhouse.io", name: "Acme", kind: "person" }] }, ctx);
  assert.equal(data.contacts[0].kind, "mailbox");
});

test("the kind of an existing contact is never changed by a sync", () => {
  const { data, ctx } = fresh();
  data.contacts.push({ id: "c_0001", name: "Kelley", email: "recruiting@acme.com", company: "Acme", kind: "person", stage: "emailed", last_touch: "2026-12-20", last_touch_by: "me", history: [], owner_notes: [] });
  R.applyThread(data, thread("g1", [{ from: "recruiting@acme.com", name: "Acme Recruiting", day: "2026-12-23" }]), { type: "recruiting", people: [{ email: "recruiting@acme.com", kind: "mailbox" }] }, ctx);
  assert.equal(data.contacts[0].kind, "person");
  assert.equal(data.contacts[0].stage, "response_received");
});

test("a planned respond date snoozes the reply todo, and the owner's reply clears it", () => {
  const { data, ctx } = fresh();
  data.contacts.push({ id: "c_0001", name: "Tom Becker", email: "tom@harbor.com", company: "Harbor", kind: "person", stage: "emailed", last_touch: "2026-12-20", last_touch_by: "me",
    respond_on: "2026-12-30", history: [], owner_notes: [{ date: "2026-12-20", text: "keep it short" }] });
  R.applyThread(data, thread("h1", [{ from: "tom@harbor.com", name: "Tom Becker", day: "2026-12-23" }]), person("tom@harbor.com", "Tom Becker", "Harbor"), ctx);
  assert.equal(data.todos.length, 0, "no new reply todo while snoozed");
  assert.equal(data.contacts[0].respond_on, "2026-12-30");
  assert.deepEqual(data.contacts[0].owner_notes, [{ date: "2026-12-20", text: "keep it short" }]);
  R.applyThread(data, thread("h1", [{ from: "tom@harbor.com", day: "2026-12-23" }, { me: true, to: ["tom@harbor.com"], day: "2026-12-24" }]), person("tom@harbor.com", "Tom Becker", "Harbor"), ctx);
  assert.equal(data.contacts[0].respond_on, null);
});

test("a rewrite request is fulfilled by the new draft and remembered as a preference", () => {
  const { data, ctx } = fresh();
  data.contacts.push({ id: "c_0001", name: "Maya Okafor", email: "maya@northwind.com", company: "Northwind", kind: "person", stage: "response_received", last_touch: "2026-12-22", last_touch_by: "them",
    first_reply: "2026-12-22", draft_reply: "old", draft_request: { date: "2026-12-23", instructions: "Shorter." }, history: [], owner_notes: [] });
  R.applyThread(data, thread("a1", [{ from: "maya@northwind.com", name: "Maya Okafor", day: "2026-12-22" }]), person("maya@northwind.com", "Maya Okafor", "Northwind", { draft: "new and short" }), ctx);
  const c = data.contacts[0];
  assert.equal(c.draft_reply, "new and short");
  assert.equal(c.draft_request, null);
  assert.deepEqual(ctx.preferences, ["Shorter."]);
  assert.ok(c.history.some((h) => h.event === "Draft rewritten on request: Shorter."));
});

test("the owner's own todos are never touched, and an old todo is bumped once", () => {
  const { data, ctx } = fresh();
  data.todos.push({ id: "t_0001", title: "Update my resume", priority: "low", status: "open", due: "2026-12-01", source: "dashboard", contact_id: null });
  data.todos.push({ id: "t_0002", title: "Follow up with X", priority: "low", status: "open", due: "2026-12-01", contact_id: null });
  data.other.push({ id: "o_0001", title: "Pay rent", priority: "medium", status: "open", due: "2026-12-10", source: "email" });
  R.dailyPass(data, ctx);
  assert.equal(data.todos[0].priority, "low");
  assert.equal(data.todos[0].overdue_bumped, undefined);
  assert.equal(data.todos[1].priority, "medium");
  assert.equal(data.todos[1].overdue_bumped, true);
  assert.equal(data.other[0].priority, "high");
  R.dailyPass(data, R.newContext(TODAY, ctx.meta));
  assert.equal(data.todos[1].priority, "medium", "bumped only once");
});

test("other todos and questions", () => {
  const { data, ctx } = fresh();
  const bill = thread("o1", [{ from: "billing@coned.com", name: "Con Edison", day: "2026-12-23" }]);
  R.applyThread(data, bill, { type: "other_todo", other: { title: "Pay the December electricity bill", due: "2026-12-26", category: "finance", sender: "Con Edison", high_stakes: true } }, ctx);
  assert.equal(data.other.length, 1);
  assert.equal(data.other[0].priority, "high");
  assert.equal(data.other[0].source, "email");
  R.applyThread(data, bill, { type: "other_todo", other: { title: "Pay the bill again", due: "2026-12-28" } }, ctx);
  assert.equal(data.other.length, 1, "the same thread updates the open record");
  assert.equal(data.other[0].due, "2026-12-28");
  const maybe = thread("q1", [{ from: "elena@brightline.com", name: "Elena Marsh", day: "2026-12-23" }]);
  R.applyThread(data, maybe, { type: "ask", why: "A personal note with no recruiting words" }, ctx);
  R.applyThread(data, maybe, { type: "ask", why: "A personal note with no recruiting words" }, ctx);
  assert.equal(data.questions.length, 1);
  assert.equal(data.questions[0].sender, "Elena Marsh");
  assert.equal(data.questions[0].company, "Brightline");
  // "Not recruiting" is remembered, and later mail from that address is skipped by rule.
  data.questions[0].answer = "skip";
  const next = R.newContext(TODAY, ctx.meta);
  R.resolveAnswers(data, next);
  assert.equal(data.questions[0].status, "resolved");
  assert.deepEqual(R.presort(data, maybe, next), { type: "skip", why: "you said not recruiting" });
  // "Track" asks for the thread to be read in full.
  const q2 = thread("q2", [{ from: "ravi@acme.com", name: "Ravi Kumar", day: "2026-12-23" }]);
  R.applyThread(data, q2, { type: "ask", why: "Unclear" }, next);
  data.questions[1].answer = "track";
  const forced = R.resolveAnswers(data, R.newContext(TODAY, ctx.meta));
  assert.equal(forced.length, 1);
  assert.equal(forced[0].type, "recruiting");
  assert.equal(forced[0].thread_id, "q2");
});

test("presort: known people are read, promotions are skipped, the rest go to Claude", () => {
  const { data, ctx } = fresh();
  data.contacts.push({ id: "c_0001", name: "Maya", email: "maya.okafor@northwind.com", company: "Northwind", stage: "emailed", history: [] });
  // Gmail previews can drop the dots before the @: still the same person.
  assert.deepEqual(R.presort(data, thread("p1", [{ from: "mayaokafor@northwind.com", day: "2026-12-23" }]), ctx), { type: "known" });
  assert.deepEqual(R.presort(data, thread("p2", [{ me: true, to: ["maya.okafor@northwind.com"], day: "2026-12-23" }]), ctx), { type: "known" });
  assert.equal(R.presort(data, thread("p3", [{ from: "deals@shop.com", day: "2026-12-23", labels: ["CATEGORY_PROMOTIONS"] }]), ctx).type, "skip");
  assert.equal(R.presort(data, thread("p4", [{ from: "someone@new.com", day: "2026-12-23", labels: ["INBOX"] }]), ctx), null);
});

test("a follow-up todo made after the owner's last message survives a re-read of the thread", () => {
  const { data, ctx } = fresh();
  data.contacts.push({ id: "c_0001", name: "Priya Shah", email: "priya@lakeside.org", company: "Lakeside", kind: "person", stage: "follow_up_needed", last_touch: "2026-12-15", last_touch_by: "me", history: [], owner_notes: [] });
  data.todos.push({ id: "t_0001", title: "Follow up with Priya Shah (Lakeside)", priority: "medium", status: "open", due: "2026-12-19", contact_id: "c_0001", created: "2026-12-19" });
  R.applyThread(data, thread("b1", [{ me: true, to: ["priya@lakeside.org"], day: "2026-12-15" }]), { type: "recruiting", people: [{ email: "priya@lakeside.org", kind: "person" }], draft: "Hi Priya, following up." }, ctx);
  assert.equal(data.todos[0].status, "open");
  assert.equal(data.contacts[0].stage, "follow_up_needed");
  assert.equal(data.contacts[0].draft_reply, "Hi Priya, following up.");
  assert.equal(data.todos.length, 1);
});

test("a thread applied again with no new message refreshes the draft and leaves one history line", () => {
  const { data, ctx } = fresh();
  const t = thread("r1", [{ from: "maya@northwind.com", name: "Maya Okafor", day: "2026-12-23" }]);
  R.applyThread(data, t, person("maya@northwind.com", "Maya Okafor", "Northwind", { events: ["Maya asked for times"], draft: "first" }), ctx);
  const again = R.newContext(TODAY, ctx.meta);
  again.replay = true;
  R.applyThread(data, t, person("maya@northwind.com", "Maya Okafor", "Northwind", { events: ["Maya asked for times"], draft: "second" }), again);
  const c = data.contacts[0];
  assert.equal(c.draft_reply, "second");
  assert.equal(c.history.filter((h) => h.event === "Maya asked for times").length, 1);
  assert.equal(again.summary.who_wrote.length, 0);
  assert.equal(data.todos.length, 1);
});

test("stageFor", () => {
  assert.equal(R.stageFor({ stage: "closed", last_touch: "2026-12-01", last_touch_by: "me" }, TODAY), "closed");
  assert.equal(R.stageFor({ stage: "emailed" }, TODAY), "to_reach_out");
  assert.equal(R.stageFor({ stage: "emailed", last_touch: "2026-12-21", last_touch_by: "me" }, TODAY), "emailed");
  assert.equal(R.stageFor({ stage: "emailed", last_touch: "2026-12-20", last_touch_by: "me" }, TODAY), "follow_up_needed");
  assert.equal(R.stageFor({ stage: "emailed", last_touch: "2026-12-20", last_touch_by: "them" }, TODAY), "response_received");
  assert.equal(R.stageFor({ stage: "call_scheduled", last_touch: "2026-12-01", last_touch_by: "me", next_action_date: "2026-12-30" }, TODAY), "call_scheduled");
});

test("reading Gmail connector answers in the shapes they may arrive in", () => {
  const isMine = () => false;
  const msg = { id: "m1", subject: "Intro call", snippet: "Could you share times", sender: "Maya Okafor <maya@northwind.com>", toRecipients: ["owner@example.com"], date: "2026-12-23T15:04:05Z", labelIds: ["INBOX"] };
  const asPayload = R.readThreadList({ payload: { threads: [{ id: "19ab", messageCount: 2, viewUrl: "https://mail.google.com/mail/#all/19ab", messages: [msg] }], nextPageToken: "tok" } }, isMine);
  assert.equal(asPayload.threads.length, 1);
  assert.equal(asPayload.next, "tok");
  assert.equal(asPayload.threads[0].messages[0].email, "maya@northwind.com");
  assert.equal(asPayload.threads[0].messages[0].name, "Maya Okafor");
  assert.equal(asPayload.threads[0].count, 2);
  assert.equal(asPayload.threads[0].subject, "Intro call");
  // Several text blocks, one thread each, and addresses given with a display-name map.
  const block = (t) => ({ type: "text", text: JSON.stringify(t) });
  const sent = { id: "m2", sender: "owner@example.com", toRecipients: ["priya@lakeside.org"], addressDisplayNames: { "owner@example.com": "Sam Rivera", "priya@lakeside.org": "Priya Shah" }, date: 1766500000000, labelIds: ["SENT"] };
  const asBlocks = R.readThreadList({ content: [block({ threads: [{ id: "a", messages: [msg] }] }), block({ threads: [{ id: "b", messages: [sent] }] })] }, isMine);
  assert.deepEqual(asBlocks.threads.map((t) => t.id), ["a", "b"]);
  assert.equal(asBlocks.threads[1].messages[0].isMe, true);
  assert.equal(asBlocks.threads[1].messages[0].name, "Sam Rivera");
  assert.equal(asBlocks.threads[1].messages[0].to[0].name, "Priya Shah");
  // An empty answer is zero threads, not an error.
  assert.equal(R.readThreadList({ payload: {} }, isMine).threads.length, 0);
  // One full thread, plain or wrapped; only https links are kept.
  const full = R.readThread({ payload: { thread: { id: "19ab", viewUrl: "javascript:alert(1)", messages: [Object.assign({ plaintextBody: "Hello\n\nOn Mon, Dec 21 Sam wrote:\n> old" }, msg)] } } }, isMine);
  assert.equal(full.full, true);
  assert.equal(full.url, null);
  assert.equal(R.util.stripQuoted(full.messages[0].body), "Hello");
  assert.equal(R.shapeOf({ threads: [{ id: "secret", messages: [{ subject: "private" }] }] }), "{threads:[{id,messages:[{subject}]}]}");
});

test("reading a mail file from the script", () => {
  const file = { account: "Owner@Example.com", threads: [{
    thread_id: "1850123456789012345", thread_url: "https://mail.google.com/mail/?authuser=owner@example.com#all/19ac", subject: "Intro", message_count: 2,
    messages: [
      { date: "2026-12-20T10:00:00+00:00", from: { name: "Sam Rivera", email: "owner@example.com" }, to: [{ name: "Priya Shah", email: "priya@lakeside.org" }], cc: [], subject: "Intro", is_me: true, body: "Would you have 15 minutes?" },
      { date: "2026-12-22T10:00:00+00:00", from: { name: "Priya Shah", email: "priya@lakeside.org" }, to: [{ name: "Sam Rivera", email: "owner@example.com" }], cc: [], subject: "Re: Intro", is_me: false, body: "Happy to chat." }
    ] }] };
  const parsed = R.readMailFile(file, () => false);
  assert.equal(parsed.account, "owner@example.com");
  assert.equal(parsed.threads.length, 1);
  const t = parsed.threads[0];
  assert.equal(t.id, BigInt("1850123456789012345").toString(16));
  assert.equal(t.full, true);
  assert.equal(t.messages[0].isMe, true);
  assert.equal(t.messages[1].name, "Priya Shah");
  assert.throws(() => R.readMailFile({ nope: true }, () => false), /not a mail file/);
});

test("the record of sorted threads: set, get, prune", () => {
  const seen = {}, dirty = {};
  R.seenSet(seen, "abc", { s: "2|5", r: "contact c_0001", d: "2026-12-20" }, dirty);
  R.seenSet(seen, "old", { s: "1|1", r: "skipped", d: "2026-09-01" }, dirty);
  assert.equal(R.seenGet(seen, "abc").s, "2|5");
  assert.equal(R.seenGet(seen, "nope"), null);
  R.seenPrune(seen, TODAY, dirty);
  assert.equal(R.seenGet(seen, "old"), null);
  assert.equal(R.seenGet(seen, "abc").r, "contact c_0001");
});

test("no em dashes reach the data", () => {
  const { data, ctx } = fresh();
  R.applyThread(data, thread("z1", [{ from: "maya@northwind.com", name: "Maya Okafor", day: "2026-12-23" }]), person("maya@northwind.com", "Maya Okafor", "Northwind", { draft: "Hi Maya \u2014 thanks", excerpt: "One \u2014 two", gist: "Wrote \u2014 again" }), ctx);
  assert.ok(!/\u2014/.test(JSON.stringify(data)));
});

test("a sync saved in parts is put back together, and unfinished parts wait", () => {
  const now = Date.UTC(2026, 11, 25, 9, 0, 0);
  const t = (k) => ({ thread_id: k, subject: "s", message_count: 1, messages: [] });
  const run = "r20261225T080000";
  const out = R.assembleInbox([
    { id: "in_whole", run: "x", items: [] },
    { id: "in_" + run + "_t_a", run, kind: "thread", key: "a", thread: t("a") },
    { id: "in_" + run + "_t_b", run, kind: "thread", key: "b", thread: t("b") },
    { id: "in_" + run + "_stubs", run, kind: "stubs", account: "me@x.example", my_name: "Sam", threads: [["a", 1, "2026-12-24T10:00:00+00:00"], ["b", 1, "2026-12-24T11:00:00+00:00"], ["c", 2, "2026-12-24T12:00:00+00:00"], ["d", 1, "2026-12-24T13:00:00+00:00"]] },
    { id: "in_" + run + "_readings", run, kind: "readings", labels: { a: { label: "recruiting" }, b: { label: "ask", why: "unclear" }, c: { label: "skip", why: "newsletter" } }, readings: { a: { type: "recruiting" } }, questions: { a: "q_0001" }, drafts: { c_0001: "Hi" } },
    { id: "in_r20261220T080000_t_z", run: "r20261220T080000", kind: "thread", key: "z", thread: t("z") },
    { id: "in_r20261225T083000_t_y", run: "r20261225T083000", kind: "thread", key: "y", thread: t("y") }
  ], now);
  assert.equal(out.docs.length, 2);
  assert.deepEqual(out.docs[0]._ids, ["in_whole"], "a whole document passes through");
  const doc = out.docs[1];
  assert.equal(doc.account, "me@x.example");
  assert.equal(doc.my_name, "Sam");
  assert.equal(doc.items.length, 1);
  assert.equal(doc.items[0].question, "q_0001");
  assert.deepEqual(doc.asks.map((x) => x.why), ["unclear"]);
  assert.deepEqual(doc.skips, [["c", 2, "2026-12-24T12:00:00+00:00", "newsletter"]], "only what was labelled skip is marked seen: d had no label and comes again");
  assert.deepEqual(doc.drafts, [{ contact_id: "c_0001", draft: "Hi" }]);
  assert.equal(doc._ids.length, 4, "every part of the run is removed together");
  assert.deepEqual(out.stale, ["in_r20261220T080000_t_z"], "parts of a run that never finished are dropped after three days");
  assert.equal(out.waiting, 1, "a recent run without its readings waits");
});
