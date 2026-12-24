// A stand-in for the Claude artifact runtime, for tests only. It gives the
// page a database, a signed-in viewer, a Gmail connector and a Claude that
// answers from a script. It is injected before the page's own code runs.
(function () {
  var scenario = {};
  try { scenario = JSON.parse(localStorage.getItem("mock.scenario") || "{}"); } catch (e) { scenario = {}; }
  if (scenario.outside) return; // the page opened outside Claude: no window.claude at all

  var calls = { gmail: [], claude: [] };
  window.__CALLS__ = calls;

  function iso(daysAgo, hour) {
    var d = new Date();
    d.setDate(d.getDate() - daysAgo);
    d.setHours(hour || 10, 0, 0, 0);
    return d.toISOString();
  }
  function dayPlus(n) {
    var d = new Date();
    d.setDate(d.getDate() + n);
    var p = function (x) { return (x < 10 ? "0" : "") + x; };
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate());
  }
  var ME = "Sam Rivera <sam.rivera@example.com>";

  // ---- mail fixture -------------------------------------------------
  function baseMail() {
    return [
      { id: "19a01", subject: "Intro call", labels: ["INBOX", "IMPORTANT"], messages: [
        { from: "Maya Okafor <maya.okafor@northwind.example>", to: [ME], date: iso(1), text: "Thanks for applying. Could you share a few times that work next week?" }] },
      { id: "19a02", subject: "Fifteen minutes on healthcare strategy", labels: ["SENT"], messages: [
        { from: ME, to: ["Priya Shah <priya.shah@lakeside.example>"], date: iso(7), text: "Would you have 15 minutes in the next two weeks?", sent: true }] },
      { id: "19a03", subject: "Thank you for applying to Harbor Capital", labels: ["INBOX", "CATEGORY_UPDATES"], messages: [
        { from: "Harbor Capital Careers <no-reply@myworkday.example>", to: [ME], date: iso(2), text: "We received your application for Summer Associate." }] },
      { id: "19a04", subject: "Big winter sale ends tonight", labels: ["INBOX", "CATEGORY_PROMOTIONS"], messages: [
        { from: "Shop <deals@shop.example>", to: [ME], date: iso(1), text: "Save 40 percent." }] },
      { id: "19a05", subject: "Your December electricity bill", labels: ["INBOX"], messages: [
        { from: "City Power <billing@citypower.example>", to: [ME], date: iso(1), text: "Your bill of 84 dollars is due soon. Please pay by the due date." }] },
      { id: "19a06", subject: "Great meeting you on Saturday", labels: ["INBOX"], messages: [
        { from: "Elena Marsh <elena@brightline.example>", to: [ME], date: iso(1), text: "It was great meeting you. Let us stay in touch." }] },
      { id: "19a07", subject: "12 new jobs for you", labels: ["INBOX", "CATEGORY_UPDATES"], messages: [
        { from: "Job Alerts <alerts@jobboard.example>", to: [ME], date: iso(1), text: "New jobs matching your search." }] },
      { id: "19a08", subject: "Accepted: intro chat", labels: ["INBOX"], messages: [
        { from: ME, to: ["Daniel Reyes <daniel.reyes@northwind.example>"], date: iso(4), text: "Sending an invite for Tuesday.", sent: true },
        { from: "Daniel Reyes <daniel.reyes@northwind.example>", to: [ME], date: iso(2), text: "Accepted: intro chat." }] }
    ];
  }
  function loadMail() {
    try { var saved = JSON.parse(localStorage.getItem("mock.mail") || "null"); if (saved) return saved; } catch (e) { /* fall through */ }
    return baseMail();
  }
  window.__mockMail = { get: loadMail, set: function (mail) { localStorage.setItem("mock.mail", JSON.stringify(mail)); }, base: baseMail, iso: iso, me: ME };

  function toConnectorMessage(t, m, i, full) {
    var out = { id: t.id + "-" + i, subject: t.subject, snippet: m.text.slice(0, 120), sender: m.from, toRecipients: m.to, date: m.date,
      labelIds: m.sent ? ["SENT"] : t.labels.filter(function (l) { return l !== "SENT"; }) };
    if (full) out.plaintextBody = m.text + "\n\nOn an earlier day someone wrote:\n> quoted text that must not reach the tracker";
    return out;
  }

  // ---- what the scripted Claude says about each thread ----------------
  var READINGS = {
    "Intro call": function () { return { type: "recruiting", gist: "Asked for my availability next week", people: [{ email: "maya.okafor@northwind.example", name: "Maya Okafor", company: "Northwind Labs", role: "Senior Recruiter", kind: "person" }],
      source: "inbound recruiter", events: ["Maya asked for my availability next week"], excerpt: "Thanks for applying. Could you share a few times that work next week?", next_action: "Reply to Maya with two times", draft: "Hi Maya,\n\nThank you. I am free [Tuesday 2 pm].\n\nBest,\nSam" }; },
    "Fifteen minutes on healthcare strategy": function () { return { type: "recruiting", gist: "I asked Priya for 15 minutes", people: [{ email: "priya.shah@lakeside.example", name: "Priya Shah", company: "Lakeside Health", role: "Strategy Manager", kind: "person" }],
      source: "cold email", events: ["I asked Priya for 15 minutes"], draft: "Hi Priya,\n\nFollowing up on my note.\n\nBest,\nSam" }; },
    "Thank you for applying to Harbor Capital": function () { return { type: "recruiting", gist: "Sent an application receipt", people: [{ email: "no-reply@myworkday.example", name: "Harbor Capital Careers", company: "Harbor Capital", kind: "mailbox" }],
      application: { role: "Summer Associate", platform: "Workday" }, todo_title: "Review the Harbor Capital application receipt for Summer Associate" }; },
    "Your December electricity bill": function () { return { type: "other_todo", other: { title: "Pay the December electricity bill", due: dayPlus(2), category: "finance", sender: "City Power", high_stakes: true } }; },
    "Great meeting you on Saturday": function () { return { type: "recruiting", gist: "Said it was great meeting me", people: [{ email: "elena@brightline.example", name: "Elena Marsh", company: "Brightline", kind: "person" }], draft: "Hi Elena,\n\nGreat meeting you too.\n\nSam" }; },
    "Accepted: intro chat": function () { return { type: "recruiting", gist: "Accepted the invite for the intro chat", people: [{ email: "daniel.reyes@northwind.example", name: "Daniel Reyes", company: "Northwind Labs", role: "Product Lead", kind: "person" }],
      calendar_acceptance: true, meeting_date: dayPlus(3), events: ["Daniel accepted the invite"] }; },
    "Re: Intro call": function () { return { type: "recruiting", gist: "Confirmed Thursday works", people: [{ email: "maya.okafor@northwind.example", name: "Maya Okafor", company: "Northwind Labs", kind: "person" }],
      events: ["Maya said Thursday works"], draft: "Hi Maya,\n\nThursday it is.\n\nSam" }; },
    "Checking in": function () { return { type: "recruiting", gist: "Checked in after a while", people: [{ email: "priya.shah@lakeside.example", name: "Priya Shah", company: "Lakeside Health", kind: "person" }], draft: "Hi Priya,\n\nGood to hear from you.\n\nSam" }; },
    "Coffee next week": function () { return { type: "recruiting", gist: "Offered a coffee chat", people: [{ email: "ravi@acme.example", name: "Ravi Kumar", company: "Acme", role: "Engineering Manager", kind: "person" }], draft: "Hi Ravi,\n\nI would like that.\n\nSam" }; }
  };
  var SORT = { "Intro call": "recruiting", "Fifteen minutes on healthcare strategy": "recruiting", "Thank you for applying to Harbor Capital": "recruiting",
    "Your December electricity bill": "other_todo", "Great meeting you on Saturday": "ask", "12 new jobs for you": "skip", "Accepted: intro chat": "recruiting",
    "Re: Intro call": "recruiting", "Checking in": "recruiting", "Coffee next week": "recruiting" };

  function dataOf(prompt) { return JSON.parse(prompt.slice(prompt.lastIndexOf("DATA:") + 5)); }

  function answer(prompt) {
    var task = (/^TASK: (\w+)/.exec(prompt) || [])[1];
    var data = dataOf(prompt);
    if (task === "sort") return data.map(function (item) { return { i: item.i, label: SORT[item.subject] || "skip", why: "scripted" }; });
    if (task === "read") return data.map(function (item) {
      var make = READINGS[item.subject];
      var x = make ? make() : { type: "skip", why: "not in the script" };
      x.i = item.i;
      if (item.rewrite_request) x.draft = "Rewritten in the sync: " + item.rewrite_request;
      return x;
    });
    if (task === "drafts") return data.map(function (item) { return { id: item.id, draft: "Hi " + item.name.split(" ")[0] + ",\n\nA short follow-up.\n\nSam" }; });
    if (task === "rewrite") return { draft: "Rewritten: " + data.rewrite_request };
    return {};
  }

  function sample() { return Promise.reject({ code: "invalid_request", message: "only json is scripted" }); }
  sample.json = function (prompt, options) {
    calls.claude.push(prompt);
    try { localStorage.setItem("mock.claudeCount", String(Number(localStorage.getItem("mock.claudeCount") || 0) + 1)); } catch (e) { /* counting only */ }
    if (options && options.signal && options.signal.aborted) return Promise.reject({ code: "cancelled", message: "aborted" });
    if (scenario.claudeDenied) return Promise.reject({ code: "not_granted", message: "declined" });
    if (scenario.limitAfter != null && calls.claude.length > scenario.limitAfter) return Promise.reject({ code: "rate_limited", reason: "usage_limit", message: "limit" });
    var out;
    try { out = answer(prompt); } catch (e) { return Promise.reject({ code: "invalid_json", message: String(e) }); }
    return new Promise(function (resolve) { setTimeout(function () { resolve(out); }, scenario.slow ? 400 : 5); });
  };
  sample.limits = function () { return Promise.resolve({ maxPromptBytes: 262144 }); };

  // ---- Gmail connector ------------------------------------------------
  var mcp = {
    listTools: function () {
      if (scenario.noConnector) return Promise.resolve({ servers: [] });
      return Promise.resolve({ servers: [{ server: "Gmail", authStatus: "connected", tools: [{ name: "search_threads", description: "" }, { name: "get_thread", description: "" }] }] });
    },
    callTool: function (server, tool, input) {
      calls.gmail.push({ tool: tool, input: input });
      if (scenario.noConnector) return Promise.reject({ code: "server_not_connected", server: server, message: "not connected" });
      if (scenario.gmailDeclined) return Promise.reject({ code: "not_in_manifest", server: server, message: "declined" });
      var mail = loadMail();
      if (tool === "search_threads") {
        var size = scenario.pageSize || 50;
        var start = input.pageToken ? Number(input.pageToken) : 0;
        var page = mail.slice(start, start + size).map(function (t) {
          return { id: t.id, messageCount: t.messages.length, viewUrl: "https://mail.google.com/mail/u/0/#all/" + t.id,
            messages: t.messages.slice(-5).map(function (m, i) { return toConnectorMessage(t, m, i, false); }) };
        });
        var payload = { threads: page };
        if (start + size < mail.length) payload.nextPageToken = String(start + size);
        // Answered as a text block, the way connectors usually do.
        return Promise.resolve({ content: [{ type: "text", text: JSON.stringify(payload) }], payload: payload });
      }
      if (tool === "get_thread") {
        var found = null;
        mail.forEach(function (t) { if (t.id === input.threadId) found = t; });
        if (!found) return Promise.reject({ code: "tool_error", server: server, message: "thread not found" });
        var thread = { id: found.id, viewUrl: "https://mail.google.com/mail/u/0/#all/" + found.id, messages: found.messages.map(function (m, i) { return toConnectorMessage(found, m, i, true); }) };
        return Promise.resolve({ content: [{ type: "text", text: JSON.stringify(thread) }], payload: thread });
      }
      return Promise.reject({ code: "bad_request", message: "unknown tool" });
    }
  };

  // ---- database -------------------------------------------------------
  function readDb() { try { return JSON.parse(localStorage.getItem("mock.db") || "{}"); } catch (e) { return {}; } }
  function writeDb(all) { localStorage.setItem("mock.db", JSON.stringify(all)); }
  function segments(path) { return String(path).split("/").filter(Boolean); }
  var writes = 0;
  window.__mockDb = { read: readDb, writes: function () { return writes; } };
  function docRef(path) {
    if (segments(path).length % 2 !== 0) throw new TypeError("document path needs an even number of segments: " + path);
    return {
      id: segments(path).pop(), path: path,
      get: function () {
        var all = readDb();
        var body = all[path];
        return Promise.resolve({ id: this.id, exists: body !== undefined, data: function () { return body === undefined ? undefined : Object.freeze(JSON.parse(JSON.stringify(body))); }, metadata: { fromCache: !!scenario.dbFromCache, hasPendingWrites: false } });
      },
      set: function (data) {
        if (scenario.dbReadOnly) return Promise.reject({ code: "invalid_argument", message: "read only" });
        if (!data || typeof data !== "object" || Array.isArray(data)) return Promise.reject({ code: "invalid_argument", message: "body must be an object" });
        var all = readDb(); all[path] = JSON.parse(JSON.stringify(data)); writeDb(all); writes += 1;
        return Promise.resolve();
      },
      update: function (data) { var all = readDb(); if (all[path] === undefined) return Promise.reject({ code: "invalid_argument", message: "missing" }); Object.assign(all[path], data); writeDb(all); writes += 1; return Promise.resolve(); },
      delete: function () { var all = readDb(); delete all[path]; writeDb(all); writes += 1; return Promise.resolve(); }
    };
  }
  function collectionRef(path) {
    if (segments(path).length % 2 !== 1) throw new TypeError("collection path needs an odd number of segments: " + path);
    var ref = {
      path: path,
      limit: function () { return ref; },
      doc: function (id) { return docRef(path + "/" + id); },
      get: function () {
        var all = readDb();
        var depth = segments(path).length + 1;
        var docs = Object.keys(all).filter(function (key) { return key.indexOf(path + "/") === 0 && segments(key).length === depth; }).sort().map(function (key) {
          var body = all[key];
          return { id: segments(key).pop(), exists: true, data: function () { return Object.freeze(JSON.parse(JSON.stringify(body))); }, metadata: { fromCache: false, hasPendingWrites: false } };
        });
        return Promise.resolve({ docs: docs, size: docs.length, empty: !docs.length, metadata: { fromCache: !!scenario.dbFromCache, hasPendingWrites: false } });
      }
    };
    return ref;
  }
  var db = { doc: docRef, collection: collectionRef };
  var user = { id: function () { return Promise.resolve(scenario.noUser ? null : "u_test"); } };

  window.claude = {
    use: function (name) {
      if (name === "db") return Promise.resolve(scenario.noDb ? null : db);
      if (name === "user") return Promise.resolve(user);
      if (name === "mcp") return Promise.resolve(scenario.noMcp ? null : mcp);
      if (name === "sample") return Promise.resolve(scenario.noSample ? null : sample);
      return Promise.resolve(null);
    }
  };
})();
