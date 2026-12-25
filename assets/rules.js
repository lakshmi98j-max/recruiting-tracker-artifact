/* The tracker's rules, as plain code.
 *
 * Nothing in this file talks to Gmail, to Claude or to the page. It takes
 * mail that has already been read and Claude's reading of it, and decides
 * what changes in the tracker: who the person is, which stage they are in,
 * what the owner owes, which todo exists. Stage and priority are never left
 * to a model.
 *
 * The same file runs in the page and in the tests.
 */
(function (root) {
  "use strict";

  var R = {};

  var MS_PER_DAY = 86400000;
  var FOLLOW_UP_DAYS = 4;
  var SEEN_BUCKETS = 8;
  var SEEN_KEEP_DAYS = 60;
  var OTHER_CATEGORIES = ["school", "finance", "admin", "health", "housing", "personal", "other"];
  // Todo titles that mean "send something to this person". A message from the
  // owner in the thread settles them.
  var SENT_RE = /^(follow up|follow-up|reply|respond|send (a )?(follow|reply|thank))/i;
  var MAILBOX_LOCAL_RE = /^(no[-_.]?reply|do[-_.]?not[-_.]?reply|recruiting|recruitment|recruiter|recruiters|careers?|talent|talentacquisition|hiring|jobs?|hr|humanresources|notifications?|notify|info|hello|team|support|admissions|events?|university[-_.]?relations|campus|campusrecruiting|applications?|mailer[-_.]?daemon)([-_.+].*)?$/i;
  var MAILBOX_DOMAIN_RE = /(^|\.)(myworkday|myworkdayjobs|workday|greenhouse|greenhouse-mail|lever|hire\.lever|ashbyhq|ashby|avature|yello|icims|smartrecruiters|successfactors|taleo|jobvite|brassring|oraclecloud|eightfold|hirevue|codesignal|hackerrank)\.[a-z.]+$/i;
  var MAILBOX_NAME_RE = /\b(recruiting|recruitment|talent acquisition|talent team|careers?|human resources|university relations|campus recruiting|hiring team|no[- ]?reply|notifications?|admissions|team)\b/i;
  var NO_REPLY_RE = /^(no[-_.]?reply|do[-_.]?not[-_.]?reply|notifications?|notify|mailer[-_.]?daemon)/i;
  var FREE_MAIL_RE = /^(gmail|googlemail|outlook|hotmail|live|yahoo|icloud|me|aol|proton|protonmail|pm|msn|ymail)\./i;
  var MAIL_SUBDOMAIN_RE = /^(mail|email|e|em|hello|mg|m|news|notifications?|notify|info|reply|bounce|send|smtp|mx|us|talent|careers?|jobs|recruiting|hire)\./i;

  // ------------------------------------------------------------------
  // Small helpers
  // ------------------------------------------------------------------

  function pad(n) { return (n < 10 ? "0" : "") + n; }

  function isoOf(d) { return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); }

  function isDay(value) { return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value); }

  function dayToDate(day) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
    return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  }

  function addDays(day, n) {
    var d = dayToDate(day);
    d.setDate(d.getDate() + n);
    return isoOf(d);
  }

  // Whole days from a to b: positive when b is later.
  function daysBetween(a, b) {
    return Math.round((dayToDate(b).getTime() - dayToDate(a).getTime()) / MS_PER_DAY);
  }

  function clean(value, max) {
    if (value == null) return "";
    var text = String(value).replace(/\u2014/g, ", ").replace(/[ \t]+\n/g, "\n").trim();
    if (max && text.length > max) text = text.slice(0, max).replace(/\s+\S*$/, "") + "...";
    return text;
  }

  function oneLine(value, max) { return clean(String(value == null ? "" : value).replace(/\s+/g, " "), max); }

  function validDay(value) { return isDay(value) ? value : null; }

  function normEmail(value) { return String(value || "").trim().toLowerCase(); }

  // Gmail's search previews can drop the dots before the @, so addresses are
  // compared without them.
  function emailKey(value) {
    var e = normEmail(value);
    var at = e.lastIndexOf("@");
    if (at < 1) return e;
    return e.slice(0, at).replace(/\./g, "").replace(/\+.*$/, "") + e.slice(at);
  }

  function firstName(name) {
    var first = String(name || "").trim().split(/\s+/)[0] || "";
    return first || "them";
  }

  function nextId(list, prefix) {
    var max = 0;
    var re = new RegExp("^" + prefix + "(\\d+)$");
    list.forEach(function (record) {
      var m = re.exec(String(record.id || ""));
      if (m && parseInt(m[1], 10) > max) max = parseInt(m[1], 10);
    });
    var next = String(max + 1);
    while (next.length < 4) next = "0" + next;
    return prefix + next;
  }

  function titleCase(word) {
    return word.split(/[-_]/).map(function (part) { return part ? part.charAt(0).toUpperCase() + part.slice(1) : part; }).join(" ");
  }

  function domainOf(email) {
    var e = normEmail(email);
    var at = e.lastIndexOf("@");
    return at < 0 ? "" : e.slice(at + 1);
  }

  // A readable company name from an address, or "" for a personal mailbox.
  function companyFromEmail(email) {
    var domain = domainOf(email);
    if (!domain || FREE_MAIL_RE.test(domain)) return "";
    while (MAIL_SUBDOMAIN_RE.test(domain) && domain.split(".").length > 2) domain = domain.replace(MAIL_SUBDOMAIN_RE, "");
    var parts = domain.split(".");
    var label = parts.length >= 3 && /^(co|com|ac|org|edu)$/.test(parts[parts.length - 2]) ? parts[parts.length - 3] : parts[parts.length - 2];
    if (parts[parts.length - 1] === "edu" && parts.length >= 2) label = parts[parts.length - 2];
    return label ? titleCase(label) : "";
  }

  function nameFromEmail(email) {
    var local = normEmail(email).split("@")[0] || "";
    var words = local.replace(/\+.*$/, "").split(/[._-]+/).filter(Boolean);
    return words.length ? words.map(titleCase).join(" ") : "Unknown";
  }

  function isMailboxAddress(email, name) {
    var e = normEmail(email);
    var local = e.split("@")[0] || "";
    if (MAILBOX_LOCAL_RE.test(local)) return true;
    if (MAILBOX_DOMAIN_RE.test(domainOf(e))) return true;
    if (name && MAILBOX_NAME_RE.test(name) && !/\s(from|at|,)\s/i.test(name)) return true;
    return false;
  }

  function canReceiveMail(email) {
    var local = normEmail(email).split("@")[0] || "";
    return !!local && !NO_REPLY_RE.test(local) && !MAILBOX_DOMAIN_RE.test(domainOf(email));
  }

  function lastWhere(list, test) {
    for (var i = list.length - 1; i >= 0; i--) if (test(list[i])) return list[i];
    return null;
  }

  function firstWhere(list, test) {
    for (var i = 0; i < list.length; i++) if (test(list[i])) return list[i];
    return null;
  }

  // ------------------------------------------------------------------
  // Reading mail into one shape
  // ------------------------------------------------------------------

  function parseWhen(value) {
    if (value == null || value === "") return null;
    if (typeof value === "number") return value < 1e12 ? value * 1000 : value;
    var text = String(value).trim();
    if (/^\d{9,}$/.test(text)) {
      var n = Number(text);
      return n < 1e12 ? n * 1000 : n;
    }
    var parsed = Date.parse(text);
    return isNaN(parsed) ? null : parsed;
  }

  function displayNameMap(source) {
    var map = {};
    if (!source) return map;
    if (Array.isArray(source)) {
      source.forEach(function (entry) {
        if (!entry || typeof entry !== "object") return;
        var email = entry.email || entry.address || entry.emailAddress;
        var name = entry.displayName || entry.name || entry.display_name;
        if (email && name) map[emailKey(email)] = String(name);
      });
    } else if (typeof source === "object") {
      Object.keys(source).forEach(function (key) {
        var value = source[key];
        if (typeof value === "string") map[emailKey(key)] = value;
        else if (value && typeof value === "object" && (value.displayName || value.name)) map[emailKey(key)] = String(value.displayName || value.name);
      });
    }
    return map;
  }

  function parseAddress(value, names) {
    var email = "", name = "";
    if (value && typeof value === "object") {
      email = value.email || value.address || value.emailAddress || value.addr || "";
      name = value.name || value.displayName || value.display_name || "";
    } else if (typeof value === "string") {
      var m = /^\s*"?([^"<]*?)"?\s*<([^<>\s]+@[^<>\s]+)>\s*$/.exec(value);
      if (m) { name = m[1].trim(); email = m[2]; }
      else if (value.indexOf("@") !== -1) email = value.trim();
      else name = value.trim();
    }
    email = normEmail(email);
    if (!name && names && names[emailKey(email)]) name = names[emailKey(email)];
    return { email: email, name: oneLine(name, 120) };
  }

  function parseAddressList(value, names) {
    if (!value) return [];
    var items = Array.isArray(value) ? value : String(value).split(/,(?![^<]*>)/);
    return items.map(function (item) { return parseAddress(item, names); }).filter(function (a) { return a.email; });
  }

  // Cut the quoted earlier messages and the signature off a plain text body.
  function stripQuoted(text, max) {
    var body = String(text || "").replace(/\r\n?/g, "\n");
    var cut = [
      /\nOn [^\n]{5,200}wrote:\s*\n/,
      /\n-{2,} ?Original Message ?-{2,}/i,
      /\n-{2,} ?Forwarded message ?-{2,}/i,
      /\nFrom: [^\n]+\n(Sent|Date): /,
      /\n_{10,}\n/
    ];
    cut.forEach(function (re) {
      var m = re.exec("\n" + body);
      if (m && m.index > 0) body = body.slice(0, m.index);
    });
    body = body.split("\n").filter(function (line) { return !/^\s*>/.test(line); }).join("\n");
    var sig = body.search(/\n-- ?\n/);
    if (sig > 0) body = body.slice(0, sig);
    body = body.replace(/\n{3,}/g, "\n\n").trim();
    if (max && body.length > max) body = body.slice(0, max).replace(/\s+\S*$/, "") + " [...]";
    return body;
  }

  function normalizeMessage(raw, isMine) {
    var names = displayNameMap(raw.addressDisplayNames);
    var from = parseAddress(raw.sender != null ? raw.sender : raw.from, names);
    var to = parseAddressList(raw.toRecipients != null ? raw.toRecipients : raw.to, names)
      .concat(parseAddressList(raw.ccRecipients != null ? raw.ccRecipients : raw.cc, names));
    var labels = Array.isArray(raw.labelIds) ? raw.labelIds.map(String) : [];
    var when = parseWhen(raw.date != null ? raw.date : raw.internalDate);
    var mine = raw.is_me === true || labels.indexOf("SENT") !== -1 || (isMine ? isMine(from.email) : false);
    return {
      id: String(raw.id || raw.message_id || raw.uid || ""),
      when: when,
      day: when == null ? null : isoOf(new Date(when)),
      email: from.email,
      name: from.name,
      to: to,
      labels: labels,
      subject: oneLine(raw.subject, 300),
      snippet: oneLine(raw.snippet, 400),
      body: raw.plaintextBody != null ? String(raw.plaintextBody) : (raw.body != null ? String(raw.body) : ""),
      isMe: mine
    };
  }

  // Gmail names a thread in hexadecimal; the mail script writes the same
  // number in decimal. Both become the hexadecimal form.
  function threadKey(value) {
    var text = String(value || "").trim();
    if (/^\d{12,}$/.test(text) && typeof BigInt === "function") {
      try { return BigInt(text).toString(16); } catch (e) { return text; }
    }
    return text.toLowerCase();
  }

  function normalizeThread(raw, isMine) {
    var messages = (Array.isArray(raw.messages) ? raw.messages : []).map(function (m) { return normalizeMessage(m, isMine); })
      .filter(function (m) { return m.when != null; });
    messages.sort(function (a, b) { return a.when - b.when; });
    var url = raw.viewUrl || raw.thread_url || "";
    var last = messages[messages.length - 1];
    return {
      id: threadKey(raw.id || raw.threadId || raw.thread_id || ""),
      url: /^https:\/\//.test(url) ? url : null,
      subject: oneLine(raw.subject || (last && last.subject) || (messages[0] && messages[0].subject) || "(no subject)", 300),
      count: Number(raw.messageCount || raw.message_count || messages.length) || messages.length,
      messages: messages,
      full: false
    };
  }

  // Everything a connector answer might hold: its payload, its structured
  // content, and each text block that parses as JSON.
  function candidates(result) {
    var out = [];
    function add(value) { if (value && typeof value === "object") out.push(value); }
    if (!result || typeof result !== "object") return out;
    add(result.structuredContent);
    add(result.payload);
    if (Array.isArray(result.content)) {
      result.content.forEach(function (block) {
        if (block && block.type === "text" && typeof block.text === "string") {
          try { add(JSON.parse(block.text)); } catch (e) { /* not JSON */ }
        }
      });
    }
    if (!out.length && (Array.isArray(result.threads) || Array.isArray(result.messages))) out.push(result);
    return out;
  }

  // The answer of a thread search: the threads and the token for the next page.
  R.readThreadList = function (result, isMine) {
    var byId = {};
    var order = [];
    var next = null;
    candidates(result).forEach(function (cand) {
      var list = Array.isArray(cand) ? cand : (cand.threads || cand.items || cand.results || (cand.thread ? [cand.thread] : null) || (cand.messages && (cand.id || cand.threadId) ? [cand] : null));
      if (!Array.isArray(cand)) next = next || cand.nextPageToken || cand.next_page_token || null;
      (list || []).forEach(function (raw) {
        if (!raw || typeof raw !== "object") return;
        var thread = normalizeThread(raw, isMine);
        if (!thread.id || byId[thread.id]) return;
        byId[thread.id] = true;
        order.push(thread);
      });
    });
    return { threads: order, next: next ? String(next) : null };
  };

  // The answer of reading one thread in full.
  R.readThread = function (result, isMine) {
    var found = null;
    candidates(result).forEach(function (cand) {
      if (found) return;
      var raw = cand.thread && typeof cand.thread === "object" ? cand.thread : cand;
      if (raw && Array.isArray(raw.messages)) found = normalizeThread(raw, isMine);
    });
    if (found) found.full = true;
    return found;
  };

  // The file the companion mail script writes on the owner's computer.
  R.readMailFile = function (payload, isMine) {
    if (!payload || !Array.isArray(payload.threads)) throw new Error("This is not a mail file from the tracker's mail script.");
    var threads = payload.threads.map(function (raw) {
      var thread = normalizeThread(raw, isMine);
      thread.full = true;
      return thread;
    }).filter(function (t) { return t.id && t.messages.length; });
    threads.sort(function (a, b) { return b.messages[b.messages.length - 1].when - a.messages[a.messages.length - 1].when; });
    return { threads: threads, account: normEmail(payload.account) };
  };

  // A sync from the computer can arrive in parts, saved in one go: one
  // document per conversation ("thread"), a list of every new conversation
  // ("stubs") and what Claude made of them ("readings"). This puts the parts of
  // a run back together into the single document the page applies. A run is
  // complete once its readings are here. Parts of a run that never completed
  // are dropped after three days.
  R.assembleInbox = function (docs, nowMs) {
    var whole = [];
    var runs = {};
    var order = [];
    (docs || []).forEach(function (doc) {
      if (!doc || !doc.id) return;
      if (!doc.kind) { whole.push(Object.assign({}, doc, { _ids: [doc.id] })); return; }
      var run = String(doc.run || "");
      if (!runs[run]) { runs[run] = { ids: [], threads: {}, stubs: null, readings: null }; order.push(run); }
      var part = runs[run];
      part.ids.push(doc.id);
      if (doc.kind === "thread" && doc.key && doc.thread) part.threads[String(doc.key)] = doc.thread;
      else if (doc.kind === "stubs") part.stubs = doc;
      else if (doc.kind === "readings") part.readings = doc;
    });
    var stale = [];
    var waiting = 0;
    order.forEach(function (run) {
      var part = runs[run];
      if (!part.readings) {
        var m = /^r(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})$/.exec(run);
        var made = m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : 0;
        if (!made || nowMs - made > 3 * 86400000) stale = stale.concat(part.ids);
        else waiting += 1;
        return;
      }
      var labels = part.readings.labels && typeof part.readings.labels === "object" ? part.readings.labels : {};
      var reads = part.readings.readings && typeof part.readings.readings === "object" ? part.readings.readings : {};
      var questions = part.readings.questions && typeof part.readings.questions === "object" ? part.readings.questions : {};
      var stubs = part.stubs || {};
      var doc = {
        id: part.readings.id, run: run, source: "desktop", created: stubs.created || null,
        account: stubs.account || part.readings.account || null,
        my_name: stubs.my_name || part.readings.my_name || null,
        items: [], asks: [], skips: [], drafts: [], _ids: part.ids
      };
      var labelOf = function (key) {
        var entry = labels[key];
        return entry && typeof entry === "object" ? String(entry.label || "") : String(entry || "");
      };
      var whyOf = function (key) {
        var entry = labels[key];
        return entry && typeof entry === "object" ? entry.why : null;
      };
      Object.keys(part.threads).forEach(function (key) {
        var reading = reads[key];
        if (reading && typeof reading === "object" && reading.type) {
          var item = { thread: part.threads[key], reading: reading };
          if (questions[key]) item.question = questions[key];
          doc.items.push(item);
        } else if (labelOf(key) === "ask") {
          doc.asks.push({ thread: part.threads[key], why: whyOf(key) });
        }
      });
      (Array.isArray(stubs.threads) ? stubs.threads : []).forEach(function (stub) {
        if (!Array.isArray(stub) || !stub[0]) return;
        var key = String(stub[0]);
        // Only what Claude said to skip is marked as seen. A conversation with no
        // answer, or whose text did not arrive, stays unseen and comes again.
        if (labelOf(key) === "skip") doc.skips.push([key, stub[1], stub[2], whyOf(key) || "nothing to track"]);
      });
      var drafts = part.readings.drafts;
      if (Array.isArray(drafts)) doc.drafts = drafts;
      else if (drafts && typeof drafts === "object") doc.drafts = Object.keys(drafts).map(function (id) { return { contact_id: id, draft: drafts[id] }; });
      whole.push(doc);
    });
    return { docs: whole, stale: stale, waiting: waiting };
  };

  // The names of the fields in a value, never the values: safe to show when
  // the mail did not arrive in the expected shape.
  R.shapeOf = function (value, depth) {
    depth = depth == null ? 6 : depth;
    if (Array.isArray(value)) return "[" + (value.length && depth > 0 ? R.shapeOf(value[0], depth - 1) : "") + "]";
    if (value && typeof value === "object") {
      if (depth <= 0) return "{...}";
      return "{" + Object.keys(value).slice(0, 24).map(function (key) {
        var inner = value[key];
        return key + (inner && typeof inner === "object" ? ":" + R.shapeOf(inner, depth - 1) : "");
      }).join(",") + "}";
    }
    return typeof value;
  };

  // A thread's signature: it changes when a message is added.
  R.signature = function (thread) {
    var last = thread.messages[thread.messages.length - 1];
    return thread.count + "|" + (last ? last.when : 0);
  };

  // ------------------------------------------------------------------
  // The record of threads already sorted
  // ------------------------------------------------------------------

  function bucketOf(threadId) {
    var hash = 0;
    var text = String(threadId);
    for (var i = 0; i < text.length; i++) hash = (hash * 31 + text.charCodeAt(i)) % 1000003;
    return "b" + (hash % SEEN_BUCKETS);
  }

  R.seenGet = function (seen, threadId) {
    var bucket = seen[bucketOf(threadId)];
    return bucket && bucket.threads ? bucket.threads[String(threadId)] || null : null;
  };

  R.seenSet = function (seen, threadId, entry, dirty) {
    var id = bucketOf(threadId);
    if (!seen[id]) seen[id] = { id: id, threads: {} };
    if (!seen[id].threads) seen[id].threads = {};
    seen[id].threads[String(threadId)] = entry;
    if (dirty) dirty[id] = true;
  };

  // Forget threads too old to come back in a search.
  R.seenPrune = function (seen, today, dirty) {
    Object.keys(seen).forEach(function (id) {
      var threads = seen[id].threads || {};
      Object.keys(threads).forEach(function (threadId) {
        var day = threads[threadId] && threads[threadId].d;
        if (isDay(day) && daysBetween(day, today) > SEEN_KEEP_DAYS) {
          delete threads[threadId];
          if (dirty) dirty[id] = true;
        }
      });
    });
  };

  // ------------------------------------------------------------------
  // Shared record helpers
  // ------------------------------------------------------------------

  function touch(ctx, listName, record) {
    record.updated_at = ctx.today;
    ctx.changed[listName][record.id] = record;
  }

  function addHistory(contact, day, event) {
    if (!Array.isArray(contact.history)) contact.history = [];
    contact.history.push({ date: day, event: oneLine(event, 240) });
  }

  function isSnoozed(contact, today) {
    return isDay(contact.respond_on) && contact.respond_on > today;
  }

  function label(contact) {
    return contact.name + (contact.company && contact.company !== "Unknown" ? " (" + contact.company + ")" : "");
  }

  function openAgentTodos(data, contactId) {
    return data.todos.filter(function (t) { return t.contact_id === contactId && t.status === "open" && t.source !== "dashboard"; });
  }

  function newTodo(data, ctx, contact, fields) {
    var todo = {
      id: nextId(data.todos, "t_"),
      title: fields.title,
      priority: fields.priority,
      status: "open",
      due: fields.due || null,
      contact_id: contact.id,
      company: contact.company || null,
      source_thread_url: contact.thread_url || null,
      created: ctx.today,
      completed: null,
      notes: fields.notes || null,
      updated_at: ctx.today
    };
    data.todos.push(todo);
    touch(ctx, "todos", todo);
    return todo;
  }

  function closeTodo(ctx, todo, day, note) {
    todo.status = "done";
    todo.completed = day;
    if (note) todo.notes = (todo.notes ? todo.notes + " " : "") + note;
    touch(ctx, "todos", todo);
  }

  function findContactByEmail(data, email) {
    var key = emailKey(email);
    if (!key) return null;
    return firstWhere(data.contacts, function (c) { return c.email && emailKey(c.email) === key; });
  }

  // The day a closed contact was closed: the last history line that says so.
  function closedDay(contact) {
    var history = Array.isArray(contact.history) ? contact.history : [];
    var entry = lastWhere(history, function (h) { return /^closed\b/i.test(h.event || "") || /closed from the dashboard/i.test(h.event || ""); });
    return entry && isDay(entry.date) ? entry.date : (isDay(contact.updated_at) ? contact.updated_at : null);
  }

  function withinThreeDays(day, today) {
    return isDay(day) && daysBetween(today, day) <= 3;
  }

  // ------------------------------------------------------------------
  // Stage
  // ------------------------------------------------------------------

  // The stage that follows from who wrote last and when. A closed contact
  // stays closed, and a scheduled call holds until its date has passed.
  R.stageFor = function (contact, today) {
    if (contact.stage === "closed") return "closed";
    if (!contact.last_touch) return "to_reach_out";
    if (contact.stage === "call_scheduled" && (!isDay(contact.next_action_date) || today <= contact.next_action_date)) return "call_scheduled";
    if (contact.last_touch_by === "them") return "response_received";
    return daysBetween(contact.last_touch, today) >= FOLLOW_UP_DAYS ? "follow_up_needed" : "emailed";
  };

  // ------------------------------------------------------------------
  // Applying one thread
  // ------------------------------------------------------------------

  // thread: mail in the shape above. reading: what Claude said about it.
  // Returns a short note of what happened, kept with the thread's signature.
  R.applyThread = function (data, thread, reading, ctx) {
    var type = reading && reading.type;
    if (!thread.messages.length) return "skipped: empty thread";
    if (type === "recruiting") return applyRecruiting(data, thread, reading, ctx);
    if (type === "other_todo") return applyOther(data, thread, reading, ctx);
    if (type === "ask") return applyAsk(data, thread, reading, ctx);
    return "skipped: " + (oneLine(reading && reading.why, 60) || "nothing to track");
  };

  function otherParty(thread, ctx) {
    var them = lastWhere(thread.messages, function (m) { return !m.isMe; });
    if (them) return { email: them.email, name: them.name };
    var mine = lastWhere(thread.messages, function (m) { return m.isMe; });
    var to = mine ? firstWhere(mine.to, function (a) { return !ctx.isMine(a.email); }) : null;
    return to ? { email: to.email, name: to.name } : null;
  }

  function describedPerson(reading, party) {
    var people = Array.isArray(reading.people) ? reading.people : [];
    var key = emailKey(party.email);
    var exact = firstWhere(people, function (p) { return p && emailKey(p.email) === key; });
    if (exact) return exact;
    // A description with no address, or one at the same domain, may still
    // give the company and role. The address always comes from the mail.
    var near = firstWhere(people, function (p) { return p && (!p.email || domainOf(p.email) === domainOf(party.email)); });
    return near ? { company: near.company, role: near.role, kind: near.kind, name: !near.email ? near.name : "" } : null;
  }

  function applyRecruiting(data, thread, x, ctx) {
    var today = ctx.today;
    var msgs = thread.messages;
    var last = msgs[msgs.length - 1];
    var party = otherParty(thread, ctx);
    if (!party || !party.email) return "skipped: no other person in the thread";

    var described = describedPerson(x, party) || {};
    var contact = findContactByEmail(data, party.email);
    var isNew = !contact;
    var name = oneLine(described.name, 120) || party.name || nameFromEmail(party.email);
    var company = oneLine(described.company, 120) || companyFromEmail(party.email) || "Unknown";

    if (isNew) {
      var kind = described.kind === "mailbox" || described.kind === "person" ? described.kind : (isMailboxAddress(party.email, name) ? "mailbox" : "person");
      // A system address is a mailbox whatever it was called.
      if (NO_REPLY_RE.test(party.email.split("@")[0]) || MAILBOX_DOMAIN_RE.test(domainOf(party.email))) kind = "mailbox";
      contact = {
        id: nextId(data.contacts, "c_"),
        name: name,
        email: party.email,
        company: company,
        role: oneLine(described.role, 120) || null,
        kind: kind,
        stage: "to_reach_out",
        source: oneLine(x.source, 40) || (x.application ? "application" : (firstWhere(msgs, function (m) { return m.isMe; }) === msgs[0] ? "cold email" : "inbound")),
        first_contact: msgs[0].day,
        last_touch: null,
        last_touch_by: null,
        first_reply: null,
        next_action: null,
        next_action_date: null,
        thread_id: thread.id,
        thread_url: thread.url,
        notes: null,
        history: [],
        last_message: null,
        draft_reply: null,
        respond_on: null,
        draft_request: null,
        owner_notes: [],
        updated_at: today
      };
      data.contacts.push(contact);
      ctx.summary.new_contacts.push(label(contact));
    } else {
      if (!contact.role && described.role) contact.role = oneLine(described.role, 120);
      if ((!contact.company || contact.company === "Unknown") && company !== "Unknown") contact.company = company;
      if (!contact.kind) contact.kind = isMailboxAddress(contact.email, contact.name) ? "mailbox" : "person";
    }
    var isMailbox = contact.kind === "mailbox";
    // A thread with no new message since it was last applied (read again for
    // a rewrite, or applied twice) refreshes the record without a second
    // history line or a second mention in the summary.
    var replay = ctx.replay === true && !isNew;
    var gist = oneLine(x.gist, 140) || (last.isMe ? "You wrote" : "They wrote");
    var theirLast = lastWhere(msgs, function (m) { return !m.isMe; });
    var myLast = lastWhere(msgs, function (m) { return m.isMe; });

    // A closed contact stays closed unless they wrote after the close.
    var reopened = false;
    if (contact.stage === "closed") {
      var closedOn = closedDay(contact);
      var theyWroteAfter = theirLast && (!closedOn || theirLast.day > closedOn);
      if (!theyWroteAfter) {
        if (last.isMe && closedOn && last.day > closedOn) askClosedOwnerWrote(data, thread, contact, ctx);
        return "closed contact " + contact.id + ", nothing new from them";
      }
      contact.stage = "response_received";
      addHistory(contact, theirLast.day, "Reopened: they wrote after the close");
      reopened = true;
      ctx.summary.reopened.push({ who: label(contact), what: gist });
    }

    contact.thread_id = thread.id;
    if (thread.url) contact.thread_url = thread.url;
    contact.last_touch = last.day;
    contact.last_touch_by = last.isMe ? "me" : "them";
    if (!contact.first_reply && theirLast) {
      var theirFirst = firstWhere(msgs, function (m) { return !m.isMe; });
      contact.first_reply = theirFirst.day;
    }

    // Stage, by rule.
    var meetingDay = validDay(x.meeting_date);
    var confirmed = x.meeting_confirmed === true || x.calendar_acceptance === true;
    if (confirmed) {
      contact.stage = "call_scheduled";
      if (meetingDay) contact.next_action_date = meetingDay;
    } else if (!last.isMe) {
      contact.stage = "response_received";
    } else if (contact.stage === "call_scheduled" && !reopened && (!isDay(contact.next_action_date) || today <= contact.next_action_date)) {
      contact.stage = "call_scheduled";
    } else {
      contact.stage = daysBetween(last.day, today) >= FOLLOW_UP_DAYS ? "follow_up_needed" : "emailed";
    }

    // History: what the new messages were.
    var events = (Array.isArray(x.events) ? x.events : []).map(function (e) { return oneLine(e, 200); }).filter(Boolean).slice(0, 3);
    if (x.application && x.application.role) {
      var applied = "Applied to " + oneLine(x.application.role, 80) + (x.application.platform ? " via " + oneLine(x.application.platform, 40) : "");
      if (!(contact.history || []).some(function (h) { return h.event === applied; })) {
        addHistory(contact, last.day, applied);
        contact.notes = applied + (contact.notes ? ". " + contact.notes : "");
        if (isNew) contact.source = "application";
      }
    }
    if (!events.length) events = [gist];
    if (!replay) events.forEach(function (event) { addHistory(contact, last.day, event); });

    contact.last_message = {
      date: last.day,
      from: last.isMe ? "me" : "them",
      sender: last.isMe ? (ctx.myName || "Me") : (last.name || contact.name),
      excerpt: clean(x.excerpt, 600) || stripQuoted(last.body || last.snippet, 600)
    };

    // The owner answered: a planned respond date has done its job.
    if (last.isMe && contact.respond_on) {
      contact.respond_on = null;
      addHistory(contact, last.day, "Owner replied, planned respond date cleared");
    }
    var snoozed = isSnoozed(contact, today);
    var open = openAgentTodos(data, contact.id);

    // A message from the owner settles the reply and follow-up todos.
    if (last.isMe) {
      open.filter(function (t) { return SENT_RE.test(t.title || "") && (!isDay(t.created) || t.created <= last.day); })
        .forEach(function (t) { closeTodo(ctx, t, last.day, "Done: the thread shows you sent it."); });
      open = openAgentTodos(data, contact.id);
    }

    var stage = contact.stage;
    var due = validDay(x.due);
    if (isMailbox) {
      applyMailboxTodos(data, ctx, contact, x, last, open, stage, due, gist);
    } else {
      var first = firstName(contact.name);
      if (stage === "response_received") {
        contact.next_action = oneLine(x.next_action, 200) || ("Reply to " + first);
        contact.next_action_date = validDay(x.next_action_date) || due || today;
        contact.draft_reply = clean(x.draft, 4000) || null;
        if (!snoozed) upsertTodo(data, ctx, contact, open, {
          title: oneLine(x.todo_title, 160) || ("Reply to " + label(contact)),
          priority: "high",
          due: due || today
        });
      } else if (stage === "follow_up_needed") {
        contact.next_action = "Follow up with " + first;
        contact.next_action_date = today;
        contact.draft_reply = clean(x.draft, 4000) || null;
        if (!snoozed) upsertTodo(data, ctx, contact, open, { title: "Follow up with " + label(contact), priority: "medium", due: today });
      } else if (stage === "call_scheduled") {
        contact.next_action = oneLine(x.next_action, 200) || ("Prepare for the call with " + first);
        contact.draft_reply = null;
        upsertTodo(data, ctx, contact, open, {
          title: oneLine(x.todo_title, 160) || ("Prepare for the call with " + label(contact)),
          priority: "high",
          due: contact.next_action_date || null
        });
      } else {
        contact.next_action = "Wait for " + first + " to reply, follow up after " + addDays(last.day, FOLLOW_UP_DAYS);
        contact.next_action_date = addDays(last.day, FOLLOW_UP_DAYS);
        contact.draft_reply = null;
      }
      if (snoozed) {
        openAgentTodos(data, contact.id).forEach(function (t) {
          if (t.due !== contact.respond_on) { t.due = contact.respond_on; touch(ctx, "todos", t); }
        });
      }
      if (!last.isMe && !replay) ctx.summary.who_wrote.push({ who: label(contact), what: gist });
    }

    // A rewrite the owner asked for is fulfilled by the draft just written.
    if (contact.draft_request && contact.draft_reply) {
      var asked = oneLine(contact.draft_request.instructions, 300);
      addHistory(contact, today, "Draft rewritten on request: " + asked);
      if (asked) ctx.preferences.push(asked);
      contact.draft_request = null;
    }

    touch(ctx, "contacts", contact);
    return "contact " + contact.id;
  }

  // One open todo per person carries the current next step: update it when
  // there is one, add it when there is none.
  function upsertTodo(data, ctx, contact, open, fields) {
    var existing = open[0];
    if (existing) {
      var changed = existing.title !== fields.title || existing.priority !== fields.priority || (existing.due || null) !== (fields.due || null);
      if (changed) {
        existing.title = fields.title;
        existing.priority = fields.priority;
        existing.due = fields.due || null;
        existing.company = contact.company || existing.company || null;
        existing.source_thread_url = contact.thread_url || existing.source_thread_url || null;
        touch(ctx, "todos", existing);
      }
      return existing;
    }
    return newTodo(data, ctx, contact, fields);
  }

  // A company mailbox is not a person: what it sends reaches the owner as a todo.
  function applyMailboxTodos(data, ctx, contact, x, last, open, stage, due, gist) {
    var today = ctx.today;
    contact.draft_reply = null;
    if (!last.isMe) {
      var review = firstWhere(open, function (t) { return /^review\b/i.test(t.title || ""); });
      var todo;
      if (x.asks_action === true) {
        var action = firstWhere(open, function (t) { return !/^review\b/i.test(t.title || ""); });
        var fields = {
          title: oneLine(x.todo_title, 160) || ("Do what " + contact.name + " asked"),
          priority: withinThreeDays(due, today) || x.is_interview === true ? "high" : "medium",
          due: due
        };
        todo = upsertTodo(data, ctx, contact, action ? [action] : [], fields);
      } else {
        var title = oneLine(x.todo_title, 160);
        if (!/^review\b/i.test(title)) title = "Review the mail from " + contact.name + (gist ? ": " + gist : "");
        todo = upsertTodo(data, ctx, contact, review ? [review] : [], { title: oneLine(title, 160), priority: "low", due: null });
        if (!todo.notes) { todo.notes = "Company mail, not a person. Nothing is owed. Mark it done once you have seen it."; touch(ctx, "todos", todo); }
      }
      contact.next_action = todo.title;
      contact.next_action_date = todo.due || null;
      if (ctx.replay !== true) ctx.summary.company_mail.push({ who: label(contact), what: gist, todo: todo.title });
      return;
    }
    // The owner wrote to the mailbox.
    if (stage === "follow_up_needed" && canReceiveMail(contact.email) && !isSnoozed(contact, today)) {
      var followUp = upsertTodo(data, ctx, contact, open, { title: "Follow up with " + label(contact), priority: "medium", due: today });
      contact.next_action = followUp.title;
      contact.next_action_date = today;
    } else {
      var remaining = openAgentTodos(data, contact.id)[0];
      contact.next_action = remaining ? remaining.title : null;
      contact.next_action_date = remaining ? remaining.due || null : null;
    }
  }

  function questionFor(data, threadId, kind) {
    return firstWhere(data.questions, function (q) { return q.thread_id === threadId && q.status === "open" && (!kind || q.kind === kind); });
  }

  function newQuestion(data, ctx, fields) {
    var q = {
      id: nextId(data.questions, "q_"),
      kind: fields.kind,
      asked_on: ctx.today,
      thread_id: fields.thread_id,
      thread_url: fields.thread_url || null,
      sender: fields.sender,
      sender_email: fields.sender_email || null,
      company: fields.company || null,
      subject: fields.subject || null,
      why: fields.why,
      answer: null,
      answered_on: null,
      status: "open",
      resolved_on: null,
      result: null,
      updated_at: ctx.today
    };
    data.questions.push(q);
    touch(ctx, "questions", q);
    return q;
  }

  function askClosedOwnerWrote(data, thread, contact, ctx) {
    if (questionFor(data, thread.id, "closed_owner_wrote")) return;
    newQuestion(data, ctx, {
      kind: "closed_owner_wrote", thread_id: thread.id, thread_url: thread.url, sender: contact.name, sender_email: contact.email,
      company: contact.company, subject: thread.subject,
      why: "You wrote to " + firstName(contact.name) + " after closing them. Track them again?"
    });
    ctx.summary.asks.push({ who: label(contact), what: "You wrote after closing them" });
  }

  function applyAsk(data, thread, x, ctx) {
    var party = otherParty(thread, ctx) || { email: "", name: "" };
    var why = oneLine(x.why, 200) || "A personal email that may or may not be recruiting mail.";
    var existing = questionFor(data, thread.id, null);
    if (existing) {
      if (existing.why !== why) { existing.why = why; touch(ctx, "questions", existing); }
      return "asked " + existing.id;
    }
    var sender = party.name || nameFromEmail(party.email);
    var q = newQuestion(data, ctx, {
      kind: "recruiting_or_not", thread_id: thread.id, thread_url: thread.url, sender: sender, sender_email: party.email,
      company: companyFromEmail(party.email) || null, subject: thread.subject, why: why
    });
    ctx.summary.asks.push({ who: sender + (q.company ? " (" + q.company + ")" : ""), what: thread.subject });
    return "asked " + q.id;
  }

  function applyOther(data, thread, x, ctx) {
    var today = ctx.today;
    var o = x.other && typeof x.other === "object" ? x.other : {};
    var title = oneLine(o.title || x.todo_title, 160);
    if (!title) return "skipped: nothing to do";
    var due = validDay(o.due || x.due);
    var priority = o.high_stakes === true || withinThreeDays(due, today) ? "high" : (due ? "medium" : "low");
    var existing = thread.url ? firstWhere(data.other, function (t) { return t.status === "open" && t.source === "email" && t.source_thread_url === thread.url; }) : null;
    if (existing) {
      var changed = false;
      if (due && existing.due !== due) { existing.due = due; changed = true; }
      if (priority === "high" && existing.priority !== "high") { existing.priority = "high"; changed = true; }
      if (changed) touch(ctx, "other", existing);
      return "other todo " + existing.id;
    }
    var party = otherParty(thread, ctx) || { email: "", name: "" };
    var record = {
      id: nextId(data.other, "o_"),
      title: title,
      priority: priority,
      status: "open",
      due: due,
      sender: oneLine(o.sender, 80) || party.name || companyFromEmail(party.email) || null,
      category: OTHER_CATEGORIES.indexOf(o.category) !== -1 ? o.category : "other",
      source: "email",
      source_thread_url: thread.url,
      created: today,
      completed: null,
      notes: oneLine(o.notes, 300) || null,
      updated_at: today
    };
    data.other.push(record);
    touch(ctx, "other", record);
    ctx.summary.other.push({ who: record.sender || "", what: record.title });
    return "other todo " + record.id;
  }

  // ------------------------------------------------------------------
  // Answers from the Ask me tab
  // ------------------------------------------------------------------

  // Acts on answered questions. Returns the threads that must be read in
  // full and tracked whatever the sorting says.
  R.resolveAnswers = function (data, ctx) {
    var forced = [];
    data.questions.forEach(function (q) {
      if (q.status !== "open" || !q.answer) return;
      var done = null;
      if (q.kind === "closed_owner_wrote") {
        var contact = q.sender_email ? findContactByEmail(data, q.sender_email) : null;
        if (q.answer === "track" && contact && contact.stage === "closed") {
          contact.stage = "emailed";
          contact.stage = R.stageFor(contact, ctx.today);
          addHistory(contact, ctx.today, "Reopened by the owner from Ask me");
          touch(ctx, "contacts", contact);
          done = "reopened " + contact.id;
        } else {
          done = q.answer === "track" ? "nothing to reopen" : "left closed";
        }
      } else if (q.answer === "skip") {
        if (q.sender_email) {
          var key = emailKey(q.sender_email);
          if (ctx.meta.not_recruiting.indexOf(key) === -1) ctx.meta.not_recruiting.push(key);
        }
        done = "skipped";
      } else if (q.answer === "track" || q.answer === "other_todo") {
        if (q.thread_id) {
          forced.push({ thread_id: q.thread_id, type: q.answer === "track" ? "recruiting" : "other_todo", question: q });
          return;
        }
        done = "no thread to read";
      }
      if (done) R.resolveQuestion(q, done, ctx);
    });
    return forced;
  };

  R.resolveQuestion = function (q, result, ctx) {
    q.status = "resolved";
    q.resolved_on = ctx.today;
    q.result = result;
    touch(ctx, "questions", q);
  };

  // ------------------------------------------------------------------
  // The pass that needs no mail: time moving on
  // ------------------------------------------------------------------

  R.dailyPass = function (data, ctx) {
    var today = ctx.today;
    data.contacts.forEach(function (c) {
      if (c.stage === "closed" || !c.last_touch) return;
      var isMailbox = c.kind === "mailbox";
      var first = firstName(c.name);

      // A scheduled call whose day has passed.
      if (c.stage === "call_scheduled") {
        if (!isDay(c.next_action_date) || today <= c.next_action_date) return;
        var callDay = c.next_action_date;
        openAgentTodos(data, c.id).filter(function (t) { return /^(prepare|confirm)\b/i.test(t.title || ""); })
          .forEach(function (t) { closeTodo(ctx, t, callDay, "Done: the call date has passed."); });
        c.stage = c.last_touch_by === "me" ? (daysBetween(c.last_touch, today) >= FOLLOW_UP_DAYS ? "follow_up_needed" : "emailed") : "response_received";
        addHistory(c, today, "The call on " + callDay + " has passed");
        if (!isMailbox) {
          c.next_action = "Send a thank-you note to " + first;
          c.next_action_date = today;
          if (!isSnoozed(c, today)) newTodo(data, ctx, c, { title: "Send a thank-you note to " + label(c), priority: "medium", due: today });
          if (!c.draft_reply) ctx.needs_draft.push(c.id);
        }
        touch(ctx, "contacts", c);
        return;
      }

      if (c.last_touch_by !== "me") return;
      var stage = daysBetween(c.last_touch, today) >= FOLLOW_UP_DAYS ? "follow_up_needed" : "emailed";
      var moved = stage !== c.stage;
      if (moved) c.stage = stage;
      if (stage !== "follow_up_needed") {
        if (moved) touch(ctx, "contacts", c);
        return;
      }
      if (isMailbox && !canReceiveMail(c.email)) {
        if (moved) touch(ctx, "contacts", c);
        return;
      }
      var open = openAgentTodos(data, c.id);
      var snoozed = isSnoozed(c, today);
      if (!open.length && !snoozed) {
        newTodo(data, ctx, c, { title: "Follow up with " + label(c), priority: "medium", due: today });
        moved = true;
      }
      if (moved || c.next_action !== "Follow up with " + first) {
        c.next_action = "Follow up with " + first;
        if (!isDay(c.next_action_date) || c.next_action_date > today || moved) c.next_action_date = today;
        moved = true;
      }
      if (!isMailbox && !c.draft_reply && !snoozed) ctx.needs_draft.push(c.id);
      if (moved) touch(ctx, "contacts", c);
    });

    // A todo more than a week overdue moves up one level, once. The owner's
    // own todos are never touched.
    [["todos", data.todos], ["other", data.other]].forEach(function (pair) {
      pair[1].forEach(function (t) {
        if (t.status !== "open" || t.source === "dashboard" || t.overdue_bumped === true || !isDay(t.due)) return;
        var late = daysBetween(t.due, today);
        if (late <= 7) return;
        var from = t.priority;
        if (from === "low") t.priority = "medium";
        else if (from === "medium") t.priority = "high";
        t.overdue_bumped = true;
        if (from !== t.priority) t.notes = (t.notes ? t.notes + " " : "") + "Bumped from " + from + ", " + late + " days overdue.";
        touch(ctx, pair[0], t);
      });
    });
  };

  // ------------------------------------------------------------------
  // A fresh context for one sync
  // ------------------------------------------------------------------

  R.newContext = function (today, meta) {
    var mine = {};
    (meta.my_addresses || []).forEach(function (address) { mine[emailKey(address)] = true; });
    return {
      today: today,
      meta: meta,
      myName: meta.my_name || null,
      isMine: function (email) { return !!mine[emailKey(email)]; },
      addMine: function (email) {
        var key = emailKey(email);
        if (!key || mine[key]) return;
        mine[key] = true;
        meta.my_addresses.push(normEmail(email));
      },
      changed: { contacts: {}, todos: {}, other: {}, questions: {} },
      preferences: [],
      needs_draft: [],
      summary: { who_wrote: [], reopened: [], company_mail: [], asks: [], other: [], new_contacts: [] }
    };
  };

  R.newMeta = function (today) {
    return {
      created: today, last_sync: null, days: 14, source: "connector", my_addresses: [], my_name: null,
      not_recruiting: [], draft_preferences: [], last_summary: null, updated_at: today
    };
  };

  // Sorting that needs no model: the answer when the mail itself settles it,
  // or null when Claude has to look.
  R.presort = function (data, thread, ctx) {
    var others = [];
    thread.messages.forEach(function (m) {
      if (!m.isMe) others.push(m.email);
      m.to.forEach(function (a) { if (!ctx.isMine(a.email)) others.push(a.email); });
    });
    for (var i = 0; i < others.length; i++) {
      if (findContactByEmail(data, others[i])) return { type: "known" };
    }
    var blocked = ctx.meta.not_recruiting || [];
    var senders = thread.messages.filter(function (m) { return !m.isMe; }).map(function (m) { return emailKey(m.email); });
    if (senders.length && senders.every(function (key) { return blocked.indexOf(key) !== -1; })) return { type: "skip", why: "you said not recruiting" };
    var labels = {};
    thread.messages.forEach(function (m) { m.labels.forEach(function (l) { labels[l] = true; }); });
    if (labels.CATEGORY_PROMOTIONS || labels.CATEGORY_SOCIAL || labels.CATEGORY_FORUMS) return { type: "skip", why: "promotions or social" };
    if (labels.SPAM || labels.TRASH) return { type: "skip", why: "spam or trash" };
    return null;
  };

  R.util = {
    addDays: addDays, daysBetween: daysBetween, emailKey: emailKey, normEmail: normEmail, firstName: firstName, nextId: nextId,
    companyFromEmail: companyFromEmail, nameFromEmail: nameFromEmail, isMailboxAddress: isMailboxAddress, stripQuoted: stripQuoted,
    oneLine: oneLine, clean: clean, isDay: isDay, label: label, findContactByEmail: findContactByEmail, addHistory: addHistory,
    touch: touch, isoOf: isoOf, parseAddress: parseAddress
  };

  if (typeof module !== "undefined" && module.exports) module.exports = R;
  else root.TrackerRules = R;
})(typeof window !== "undefined" ? window : this);
