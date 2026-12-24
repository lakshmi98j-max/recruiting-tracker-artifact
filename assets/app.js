/* Recruiting Tracker dashboard.
 *
 * Renders the people, todos and questions, and saves every change the
 * viewer makes. Data comes from store.js (the artifact's own database, in
 * the viewer's private area). The mail sync lives in engine.js and sync.js.
 * No dependencies, no build step.
 */
(function () {
  "use strict";

  // Names of the four lists in storage.
  var CONTACTS_URL = "contacts";
  var TODOS_URL = "todos";
  var OTHER_URL = "other";
  var QUESTIONS_URL = "questions";
  var store = window.TrackerStore;
  var TABS = ["companies", "people", "todos", "other", "ask"];
  var ANSWER_LABELS = { track: "Track as recruiting", skip: "Not recruiting", other_todo: "Make it an Other todo" };
  var QUESTION_KIND_LABELS = { recruiting_or_not: "Is this recruiting mail?", closed_owner_wrote: "You wrote to someone you closed", other: "Question" };

  // The two todo lists: recruiting (linked to people) and everything else the
  // sync finds in the mail. Separate lists, separate id prefixes.
  var KINDS = {
    recruiting: { name: "recruiting", url: TODOS_URL, prefix: "t_", stateKey: "todos", updatedKey: "todosUpdated" },
    other: { name: "other", url: OTHER_URL, prefix: "o_", stateKey: "other", updatedKey: "otherUpdated" }
  };
  var OTHER_CATEGORIES = ["school", "finance", "admin", "health", "housing", "personal", "other"];
  var CATEGORY_LABELS = {
    school: "School", finance: "Money", admin: "Admin", health: "Health", housing: "Housing", personal: "Personal", other: "Other"
  };
  var MS_PER_DAY = 86400000;

  var KEY_SHOW_LINKED = "tracker.todos.showLinked"; // per-browser preference for the Show all switch

  var STAGE_LABELS = {
    to_reach_out: "To reach out",
    emailed: "Emailed",
    follow_up_needed: "Follow-up needed",
    response_received: "Response received",
    call_scheduled: "Call scheduled",
    closed: "Closed"
  };
  var PRIORITY_RANK = { high: 0, medium: 1, low: 2 };

  // The people list shows one conversation group at a time. Which group a
  // person is in follows from who wrote last and whether they have ever
  // written at all.
  var GROUPS = ["needs_reply", "no_reply", "in_conversation", "closed", "all"];
  var GROUP_NOTES = {
    needs_reply: "Their message is the latest one, so the next move is yours. Longest waiting first.",
    no_reply: "You wrote and they have never answered, or you still have to reach out. Oldest first, so the stalest follow-up is at the top.",
    in_conversation: "Both of you have written and the next move is theirs, calls already scheduled included. Next action first.",
    closed: "Closed by you. Reopen puts someone back where the rules place them.",
    all: "Everyone, soonest next action first."
  };

  var state = {
    contacts: [],
    todos: [],
    other: [],
    otherMissing: false,
    questions: [],
    questionsMissing: false,
    questionsUpdated: null,
    contactsById: {},
    contactsUpdated: null,
    todosUpdated: null,
    otherUpdated: null,
    tab: "companies",
    companyFilter: "active",
    companyOpen: {},
    selected: null,
    peopleGroup: null,
    peopleStage: null,
    showLinked: false,
    live: false,
    examples: false,
    lastSync: null,
    meta: null,
    laterOpen: {}
  };

  var toastTimer = null;

  var el = {};

  // ------------------------------------------------------------------
  // Helpers
  // ------------------------------------------------------------------

  function byId(id) {
    return document.getElementById(id);
  }

  function escapeHtml(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function parseDate(value) {
    if (!value || typeof value !== "string") return null;
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if (!m) return null;
    var d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return isNaN(d.getTime()) ? null : d;
  }

  function startOfToday() {
    var d = new Date();
    d.setHours(0, 0, 0, 0);
    return d;
  }

  // Whole days from today to the given date. Negative means the date is in the past.
  function daysFromToday(value) {
    var d = parseDate(value);
    if (!d) return null;
    return Math.round((d.getTime() - startOfToday().getTime()) / MS_PER_DAY);
  }

  function formatDate(value) {
    var d = parseDate(value);
    if (!d) return "";
    var opts = { month: "short", day: "numeric" };
    if (d.getFullYear() !== new Date().getFullYear()) opts.year = "numeric";
    return d.toLocaleDateString(undefined, opts);
  }

  function plural(n, word) {
    return n + " " + word + (n === 1 ? "" : "s");
  }

  function relativeDue(value, noun) {
    var n = daysFromToday(value);
    if (n === null) return { text: "no " + noun, cls: "none" };
    if (n < 0) return { text: "overdue by " + plural(-n, "day"), cls: "overdue" };
    if (n === 0) return { text: "due today", cls: "today" };
    if (n === 1) return { text: "due tomorrow", cls: "soon" };
    if (n <= 3) return { text: "due in " + plural(n, "day"), cls: "soon" };
    return { text: "due " + formatDate(value), cls: "later" };
  }

  function daysSince(value) {
    var n = daysFromToday(value);
    return n === null ? null : -n;
  }

  function isSample(record) {
    return record.example === true;
  }

  function sampleTag(record) {
    return isSample(record) ? '<span class="sample-tag">example</span>' : "";
  }

  // Links come from mail, so only https ones are ever made clickable.
  function safeUrl(href) {
    return /^https:\/\//i.test(String(href || "")) ? String(href) : "";
  }

  function link(href, text) {
    if (!safeUrl(href)) return escapeHtml(text);
    return '<a class="link" href="' + escapeHtml(href) + '" target="_blank" rel="noopener">' + escapeHtml(text) + "</a>";
  }

  // A contact the owner has decided to answer on a later date: nothing is
  // owed until then, so tiles and summaries leave them out.
  // A company mailbox (a shared recruiting inbox, a no-reply sender, an
  // applicant tracking system) is tracked but is not a person: it is kept out
  // of Companies and People and reaches the owner through its todos.
  function isMailbox(contact) {
    return !!contact && contact.kind === "mailbox";
  }

  function people() {
    return state.contacts.filter(function (c) { return !isMailbox(c); });
  }

  function isSnoozed(contact) {
    var n = daysFromToday(contact.respond_on);
    return n !== null && n > 0;
  }

  // Their message is the latest and something is owed. A scheduled call
  // whose time is settled is not owed anything even when their acceptance
  // was the last message; one with a time still to confirm carries a draft.
  function owesReply(contact) {
    if (contact.last_touch_by !== "them" || contact.stage === "closed") return false;
    if (contact.stage === "call_scheduled" && !contact.draft_reply) return false;
    return true;
  }

  function isAwaitingMyReply(contact) {
    return owesReply(contact) && !isSnoozed(contact);
  }

  // Has this person ever written? first_reply is the agent's answer; until it
  // is backfilled, fall back on what the rest of the record implies.
  function everReplied(c) {
    // Once the agent has written first_reply (a date, or null for never),
    // that is the answer. The guesses below are only for records it has
    // not reached yet.
    if (Object.prototype.hasOwnProperty.call(c, "first_reply")) return !!c.first_reply || c.last_touch_by === "them";
    if (c.last_touch_by === "them") return true;
    if (c.stage === "response_received" || c.stage === "call_scheduled") return true;
    if (c.last_message && c.last_message.from === "them") return true;
    var history = Array.isArray(c.history) ? c.history : [];
    for (var i = 0; i < history.length; i++) {
      if (/^(they|she|he)\b|\b(replied|responded|wrote back)\b/i.test(history[i].event || "")) return true;
    }
    return false;
  }

  function groupOf(c) {
    if (c.stage === "closed") return "closed";
    if (owesReply(c)) return "needs_reply";
    return everReplied(c) ? "in_conversation" : "no_reply";
  }

  // Oldest last_touch first; people with no touch at all go last.
  function oldestTouchFirst(a, b) {
    var la = parseDate(a.last_touch), lb = parseDate(b.last_touch);
    if (la && lb && la.getTime() !== lb.getTime()) return la.getTime() - lb.getTime();
    if (la && !lb) return -1;
    if (!la && lb) return 1;
    return String(a.name || "").localeCompare(String(b.name || ""));
  }

  function groupSort(group) {
    return group === "no_reply" || group === "needs_reply" ? oldestTouchFirst : peopleSort;
  }

  // Date helpers for the Later presets: ISO date n days from today, and the
  // next Monday (a week ahead when today is Monday).
  function isoPlusDays(n) {
    var d = startOfToday();
    d.setDate(d.getDate() + n);
    return isoOf(d);
  }

  function isoNextMonday() {
    var d = startOfToday();
    var delta = (8 - d.getDay()) % 7 || 7;
    d.setDate(d.getDate() + delta);
    return isoOf(d);
  }

  function isoOf(d) {
    var m = d.getMonth() + 1, day = d.getDate();
    return d.getFullYear() + "-" + (m < 10 ? "0" : "") + m + "-" + (day < 10 ? "0" : "") + day;
  }

  function todayIso() {
    var d = new Date();
    var m = d.getMonth() + 1, day = d.getDate();
    return d.getFullYear() + "-" + (m < 10 ? "0" : "") + m + "-" + (day < 10 ? "0" : "") + day;
  }

  function storageGet(key) {
    try { return window.localStorage.getItem(key); } catch (e) { return null; }
  }

  function storageSet(key, value) {
    try {
      if (value == null || value === "") window.localStorage.removeItem(key);
      else window.localStorage.setItem(key, value);
      return true;
    } catch (e) {
      return false;
    }
  }

  function toast(message, isError) {
    el.toast.textContent = message;
    el.toast.className = "toast" + (isError ? " error" : "");
    el.toast.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.toast.hidden = true; }, isError ? 12000 : 7000);
  }

  // ------------------------------------------------------------------
  // Loading
  // ------------------------------------------------------------------

  function loadData() {
    return store.loadAll();
  }

  function showError(message) {
    el.error.innerHTML = "<strong>Could not load your tracker.</strong> " + escapeHtml(message);
    el.error.hidden = false;
    el.meta.textContent = "Data failed to load.";
  }

  // ------------------------------------------------------------------
  // Rendering
  // ------------------------------------------------------------------

  function renderMeta() {
    var parts = [];
    var active = people().filter(function (c) { return c.stage !== "closed"; }).length;
    parts.push(plural(active, "active person").replace("persons", "people"));
    var openQuestions = state.questions.filter(function (q) { return questionState(q) === "open"; }).length;
    if (openQuestions) parts.push(plural(openQuestions, "question") + " waiting");
    if (state.examples) parts.push("example data");
    else if (state.lastSync) parts.push("last sync " + formatDate(state.lastSync));
    else parts.push("not synced yet");
    el.meta.textContent = parts.join(" · ");
  }

  function renderCounts() {
    var mine = state.todos.filter(function (t) { return t.status === "open" && !isLinkedAgentTodo(t); });
    el.todosOpenCount.textContent = mine.length;
    el.todosOpenCount.hidden = mine.length === 0;
  }

  function todoSort(a, b) {
    if (a.status !== b.status) return a.status === "open" ? -1 : 1;
    var pa = PRIORITY_RANK[a.priority], pb = PRIORITY_RANK[b.priority];
    pa = pa == null ? 9 : pa;
    pb = pb == null ? 9 : pb;
    if (pa !== pb) return pa - pb;
    var da = parseDate(a.due), db = parseDate(b.due);
    if (da && db && da.getTime() !== db.getTime()) return da.getTime() - db.getTime();
    if (da && !db) return -1;
    if (!da && db) return 1;
    return String(a.id).localeCompare(String(b.id));
  }

  function todoHtml(t, kind) {
    var isOther = kind.name === "other";
    var contact = !isOther && t.contact_id ? state.contactsById[t.contact_id] : null;
    var due;
    if (t.status === "done") {
      due = { text: t.completed ? "done " + formatDate(t.completed) : "done", cls: "done" };
    } else {
      due = relativeDue(t.due, "due date");
    }
    var bits = [];
    bits.push('<span class="pill priority-' + escapeHtml(t.priority) + '">' + escapeHtml(t.priority) + "</span>");
    bits.push('<span class="due ' + due.cls + '">' + escapeHtml(due.text) + "</span>");
    if (isOther && t.category) bits.push('<span class="pill cat">' + escapeHtml(CATEGORY_LABELS[t.category] || t.category) + "</span>");
    if (isOther && t.sender) bits.push("<span>" + escapeHtml(t.sender) + "</span>");
    if (!isOther && t.company) bits.push("<span>" + escapeHtml(t.company) + "</span>");
    if (contact) bits.push('<button type="button" class="link-btn" data-action="open-person" data-id="' + escapeHtml(contact.id) + '" title="Open the thread, the last message and notes">' + escapeHtml(contact.name) + "</button>");
    if (isMailbox(contact)) bits.push('<span class="own-tag mail-tag" title="A company mailbox, not a person">company mail</span>');
    if (t.source_thread_url) bits.push(link(t.source_thread_url, "Gmail thread"));
    if (t.source === "dashboard") bits.push('<span class="own-tag" title="Added by you on this page. A sync never changes it.">mine</span>');
    var laterOpen = !!state.laterOpen[t.id];
    var action = t.status === "open"
      ? '<button type="button" class="btn btn-small btn-quiet" data-action="later" data-id="' + escapeHtml(t.id) + '" aria-expanded="' + laterOpen + '" title="Move the due date">Later</button>' +
        '<button type="button" class="btn btn-small" data-action="done" data-id="' + escapeHtml(t.id) + '" title="Mark done" aria-label="Mark done">Mark done</button>'
      : '<button type="button" class="btn btn-small btn-quiet" data-action="open" data-id="' + escapeHtml(t.id) + '" title="Done. Click to reopen" aria-label="Reopen">Reopen</button>';
    var later = "";
    if (t.status === "open" && laterOpen) {
      later = '<form class="later-row" data-form="todo-due" data-id="' + escapeHtml(t.id) + '">' +
        '<span class="rewrite-label">Remind me</span>' +
        '<button type="button" class="chip" data-action="snooze" data-id="' + escapeHtml(t.id) + '" data-date="' + isoPlusDays(1) + '">Tomorrow</button>' +
        '<button type="button" class="chip" data-action="snooze" data-id="' + escapeHtml(t.id) + '" data-date="' + isoPlusDays(3) + '">In 3 days</button>' +
        '<button type="button" class="chip" data-action="snooze" data-id="' + escapeHtml(t.id) + '" data-date="' + isoNextMonday() + '">Next Monday</button>' +
        '<button type="button" class="chip" data-action="snooze" data-id="' + escapeHtml(t.id) + '" data-date="' + isoPlusDays(7) + '">In a week</button>' +
        '<label>or on <input type="date" name="due" value="' + escapeHtml(t.due || "") + '"></label>' +
        '<button type="submit" class="btn btn-small">Save date</button>' +
        "</form>";
    }
    return (
      '<li class="todo status-' + escapeHtml(t.status) + " priority-" + escapeHtml(t.priority) + (isSample(t) ? " sample" : "") + '" data-id="' + escapeHtml(t.id) + '">' +
      '<div class="todo-row">' +
      '<div class="todo-main">' +
      '<div class="todo-title">' + escapeHtml(t.title) + sampleTag(t) + "</div>" +
      '<div class="todo-meta">' + bits.join('<span class="sep">|</span>') + "</div>" +
      (t.notes ? '<div class="todo-notes" title="Click to show all">' + escapeHtml(t.notes) + "</div>" : "") +
      later +
      "</div>" +
      '<div class="todo-actions">' + action + "</div>" +
      "</div>" +
      "</li>"
    );
  }

  // A todo the agent linked to a person repeats that person's next action in
  // the People panel. Hidden here unless Show all is on. The owner's own
  // todos always show: nothing else on the page carries them.
  function isLinkedAgentTodo(t) {
    return !!t.contact_id && t.source !== "dashboard" && !isMailbox(state.contactsById[t.contact_id]);
  }

  function renderTodos() {
    var status = el.todoStatus.value;
    var priority = el.todoPriority.value;
    var hidden = 0;
    var rows = state.todos.filter(function (t) {
      if (status !== "all" && t.status !== status) return false;
      if (priority !== "all" && t.priority !== priority) return false;
      if (!state.showLinked && isLinkedAgentTodo(t)) { hidden++; return false; }
      return true;
    }).sort(todoSort);
    el.todoShowLinked.checked = state.showLinked;
    el.todoCount.textContent = rows.length + " of " + state.todos.length;
    el.todoHiddenNote.hidden = hidden === 0;
    el.todoHiddenNote.textContent = plural(hidden, "todo") + " linked to people " + (hidden === 1 ? "is" : "are") + " hidden. Each one shows as that person's next action. Switch on Show all to see them here.";
    el.todoList.innerHTML = rows.map(function (t) { return todoHtml(t, KINDS.recruiting); }).join("");
    el.todoEmpty.hidden = rows.length > 0;
    renderCompanyMail();
  }

  // Company mailboxes, for reference: who they are and what they last sent.
  // What needs doing about them is in the todo list above.
  function renderCompanyMail() {
    var boxes = state.contacts.filter(isMailbox).sort(function (a, b) {
      var ac = a.stage === "closed" ? 1 : 0, bc = b.stage === "closed" ? 1 : 0;
      if (ac !== bc) return ac - bc;
      return String(b.last_touch || "").localeCompare(String(a.last_touch || ""));
    });
    el.mailPanel.hidden = boxes.length === 0;
    el.mailCount.textContent = boxes.length;
    el.mailList.innerHTML = boxes.map(function (c) {
      var openTodos = state.todos.filter(function (t) { return t.contact_id === c.id && t.status === "open"; }).length;
      var line = c.stage === "closed" ? "Closed" : (c.next_action || (c.last_message && c.last_message.excerpt) || STAGE_LABELS[c.stage] || c.stage);
      return '<button type="button" class="co-person mail-row' + (c.stage === "closed" ? " is-closed" : "") + '" data-action="open-person" data-id="' + escapeHtml(c.id) + '">' +
        '<span class="logo logo-small" aria-hidden="true">' + escapeHtml(String(c.company || c.name).charAt(0).toUpperCase()) + "</span>" +
        '<span class="co-main">' +
        '<span class="co-line"><span class="co-name">' + escapeHtml(c.name) + "</span>" +
        (openTodos ? '<span class="own-tag mail-tag">' + plural(openTodos, "open todo") + "</span>" : "") +
        '<span class="co-ago">' + escapeHtml(touchText(c).replace(/ by (me|them)$/, "")) + "</span></span>" +
        '<span class="co-next">' + escapeHtml(line) + "</span>" +
        "</span></button>";
    }).join("");
  }

  // Due within the next 7 days, today included.
  function isDueThisWeek(t) {
    var n = daysFromToday(t.due);
    return n !== null && n >= 0 && n <= 7;
  }

  function isOverdue(t) {
    var n = daysFromToday(t.due);
    return n !== null && n < 0;
  }

  function renderOtherTiles() {
    var open = state.other.filter(function (t) { return t.status === "open"; });
    byId("tile-other-open").textContent = open.length;
    byId("tile-other-overdue").textContent = open.filter(isOverdue).length;
    byId("tile-other-week").textContent = open.filter(isDueThisWeek).length;
    byId("tile-other-high").textContent = open.filter(function (t) { return t.priority === "high"; }).length;
    el.otherOpenCount.textContent = open.length;
    el.otherOpenCount.hidden = open.length === 0;
  }

  function renderOtherCategoryOptions() {
    var inUse = {};
    state.other.forEach(function (t) { if (t.category) inUse[t.category] = true; });
    var all = OTHER_CATEGORIES.slice();
    Object.keys(inUse).forEach(function (c) { if (all.indexOf(c) === -1) all.push(c); });
    var current = el.otherCategory.value || "all";
    el.otherCategory.innerHTML = '<option value="all">All</option>' + all.map(function (c) {
      return '<option value="' + escapeHtml(c) + '">' + escapeHtml(CATEGORY_LABELS[c] || c) + "</option>";
    }).join("");
    el.otherCategory.value = all.indexOf(current) !== -1 || current === "all" ? current : "all";
    var chosen = el.addOtherCategory.value;
    el.addOtherCategory.innerHTML = OTHER_CATEGORIES.map(function (c) {
      return '<option value="' + escapeHtml(c) + '"' + (c === "other" && !chosen ? " selected" : "") + ">" + escapeHtml(CATEGORY_LABELS[c] || c) + "</option>";
    }).join("");
    if (chosen) el.addOtherCategory.value = chosen;
  }

  function renderOther() {
    var status = el.otherStatus.value;
    var priority = el.otherPriority.value;
    var category = el.otherCategory.value;
    var filter = state.otherFilter || null;
    var rows = state.other.filter(function (t) {
      if (status !== "all" && t.status !== status) return false;
      if (priority !== "all" && t.priority !== priority) return false;
      if (category !== "all" && t.category !== category) return false;
      if (filter === "overdue" && !isOverdue(t)) return false;
      if (filter === "week" && !isDueThisWeek(t)) return false;
      return true;
    }).sort(todoSort);
    el.otherCount.textContent = rows.length + " of " + state.other.length + (filter ? (filter === "overdue" ? ", overdue only" : ", due this week only") : "");
    el.otherList.innerHTML = rows.map(function (t) { return todoHtml(t, KINDS.other); }).join("");
    el.otherEmpty.hidden = rows.length > 0 || state.otherMissing;
    el.otherMissing.hidden = !state.otherMissing;
    renderOtherTiles();
  }

  function peopleSort(a, b) {
    // Soonest next action first, then most recently touched, then name.
    var na = parseDate(a.next_action_date), nb = parseDate(b.next_action_date);
    if (na && nb && na.getTime() !== nb.getTime()) return na.getTime() - nb.getTime();
    if (na && !nb) return -1;
    if (!na && nb) return 1;
    var la = parseDate(a.last_touch), lb = parseDate(b.last_touch);
    if (la && lb && la.getTime() !== lb.getTime()) return lb.getTime() - la.getTime();
    if (la && !lb) return -1;
    if (!la && lb) return 1;
    return String(a.name || "").localeCompare(String(b.name || ""));
  }

  function planHtml(c) {
    var notes = Array.isArray(c.owner_notes) ? c.owner_notes : [];
    var noteItems = notes.map(function (n) {
      return '<li><span class="note-date">' + escapeHtml(formatDate(n.date)) + "</span>" + escapeHtml(n.text) + "</li>";
    }).join("");
    var respond = c.respond_on || "";
    var snoozed = isSnoozed(c);
    return (
      '<div class="details-block details-plan">' +
      '<div class="details-title">My plan and notes</div>' +
      '<form class="plan-form" data-form="respond-on" data-id="' + escapeHtml(c.id) + '">' +
      "<label>Respond on " +
      '<input type="date" name="respond_on" value="' + escapeHtml(respond) + '">' +
      "</label>" +
      '<button type="submit" class="btn btn-small">Save date</button>' +
      (respond ? '<button type="button" class="btn btn-small btn-quiet" data-action="clear-respond-on" data-id="' + escapeHtml(c.id) + '">Clear</button>' : "") +
      (snoozed ? '<span class="plan-state">Snoozed until ' + escapeHtml(formatDate(respond)) + ", nothing is due before then</span>" : "") +
      "</form>" +
      (noteItems ? '<ul class="notes-list">' + noteItems + "</ul>" : "") +
      '<form class="note-form" data-form="note" data-id="' + escapeHtml(c.id) + '">' +
      '<textarea name="note" rows="2" maxlength="1000" placeholder="A note only you write. It is read when drafting and never changed."></textarea>' +
      '<button type="submit" class="btn btn-small">Add note</button>' +
      "</form>" +
      "</div>"
    );
  }

  // Quick phrases the owner can drop into a rewrite request with one click.
  var REWRITE_CHIPS = [
    "Shorter.",
    "Less formal, more like how I actually write.",
    "More direct, lead with the ask.",
    "Propose two or three times for a call.",
    "Ask what the next steps and timeline are.",
    "Decline politely and keep the door open.",
    "Thank them and confirm the details they gave."
  ];

  // The draft block: the agent's current draft, if any, plus the owner's
  // rewrite request. The request is an owner-only field; the agent reads it
  // on its next run, re-reads the whole thread, rewrites the draft and clears
  // the request. The page never calls a model itself.
  function draftHtml(c) {
    var req = c.draft_request && c.draft_request.instructions ? c.draft_request : null;
    var html = '<div class="details-block details-draft">' +
      '<div class="details-title">Draft reply' +
      '<span class="details-actions">' +
      (c.draft_reply ? '<button type="button" class="btn btn-small" data-action="copy-draft" data-id="' + escapeHtml(c.id) + '">Copy</button>' : "") +
      (c.thread_url ? link(c.thread_url, "Open thread") : "") +
      "</span></div>";
    if (c.draft_reply) {
      html += '<pre class="details-text">' + escapeHtml(c.draft_reply) + "</pre>" +
        '<div class="details-note">Nothing is sent from here. Copy it, paste it into Gmail, adjust, send.</div>';
    } else {
      html += '<div class="details-note">No draft yet.</div>';
    }
    if (req) {
      html += '<div class="request-state" data-id="' + escapeHtml(c.id) + '">' +
        '<div class="request-state-title">Rewrite requested ' + escapeHtml(formatDate(req.date)) +
        '<button type="button" class="btn btn-small btn-quiet" data-action="withdraw-rewrite" data-id="' + escapeHtml(c.id) + '">Withdraw</button></div>' +
        '<pre class="details-text request-text">' + escapeHtml(req.instructions) + "</pre>" +
        '<div class="details-note">Claude rewrites the draft from the whole thread, your notes and these instructions. If it has not appeared in a minute, press Sync and it is written then.</div>' +
        "</div>";
    } else {
      var chips = REWRITE_CHIPS.map(function (text) {
        return '<button type="button" class="chip" data-action="rewrite-chip" data-text="' + escapeHtml(text) + '">' + escapeHtml(text.replace(/\.$/, "")) + "</button>";
      }).join("");
      html += '<details class="rewrite"><summary>' + (c.draft_reply ? "Request a rewrite" : "Request a draft") + "</summary>" +
        '<form class="note-form rewrite-form" data-form="rewrite" data-id="' + escapeHtml(c.id) + '">' +
        '<div class="rewrite-label">' + (c.draft_reply ? "Say what to change." : "What should the reply do?") + "</div>" +
        '<div class="chips">' + chips + "</div>" +
        '<textarea name="instructions" rows="3" maxlength="2000" placeholder="Anything the thread does not say: what you want from this person, what you already agreed on a call, the tone, what to leave out. Claude reads the whole email thread plus this."></textarea>' +
        '<button type="submit" class="btn btn-small">' + (c.draft_reply ? "Request rewrite" : "Request a draft") + "</button>" +
        "</form></details>";
    }
    return html + "</div>";
  }

  function initials(name) {
    return String(name || "?").split(/\s+/).filter(Boolean).slice(0, 2).map(function (w) { return w.charAt(0).toUpperCase(); }).join("") || "?";
  }

  function touchText(c) {
    var since = daysSince(c.last_touch);
    if (since === null) return "No contact yet";
    var when = since === 0 ? "today" : since === 1 ? "yesterday" : since < 0 ? "in " + plural(-since, "day") : plural(since, "day") + " ago";
    return when + (c.last_touch_by ? " by " + c.last_touch_by : "");
  }

  function matchesSearch(c, q) {
    if (!q) return true;
    var hay = [c.name, c.email, c.company, c.role, c.next_action, c.notes, c.source, STAGE_LABELS[c.stage]].join(" ").toLowerCase();
    return hay.indexOf(q) !== -1;
  }

  // The side panel for one person: who they are, what is next, the last
  // message, the draft and the owner's own plan and notes.
  function drawerHtml(c) {
    var who = [c.company, c.role].filter(Boolean).join(" \u00b7 ");
    var nextDate = c.next_action_date ? relativeDue(c.next_action_date, "date") : null;
    var stageButton = c.stage === "closed"
      ? '<button type="button" class="btn btn-small" data-action="reopen-contact" data-id="' + escapeHtml(c.id) + '">Reopen</button>'
      : '<button type="button" class="btn btn-small btn-quiet btn-muted" data-action="close-contact" data-id="' + escapeHtml(c.id) + '" title="Mark this closed; only you can do that">' + (isMailbox(c) ? "Close" : "Close person") + "</button>";
    var kindButton = isMailbox(c)
      ? '<button type="button" class="btn btn-small btn-quiet btn-muted" data-action="set-kind" data-kind="person" data-id="' + escapeHtml(c.id) + '" title="Move this to People">This is a person</button>'
      : '<button type="button" class="btn btn-small btn-quiet btn-muted" data-action="set-kind" data-kind="mailbox" data-id="' + escapeHtml(c.id) + '" title="A company mailbox or automated sender: move it out of People, into Todos">Not a person</button>';
    var html = '<div class="drawer-head">' +
      '<span class="av av-large">' + escapeHtml(initials(c.name)) + "</span>" +
      '<div class="drawer-who"><h2 title="' + escapeHtml(c.name) + '">' + escapeHtml(c.name) + sampleTag(c) + "</h2>" +
      (who ? '<div class="secondary" title="' + escapeHtml(who) + '">' + escapeHtml(who) + "</div>" : "") + "</div>" +
      '<button type="button" class="drawer-close" data-action="close-drawer" aria-label="Close panel" title="Close">\u00d7</button>' +
      "</div>" +
      '<div class="drawer-meta"><span class="pill stage-' + escapeHtml(c.stage) + '">' + escapeHtml(STAGE_LABELS[c.stage] || c.stage) + "</span>" +
      (isMailbox(c) ? '<span class="own-tag mail-tag">company mail</span>' : "") +
      "<span>" + escapeHtml(touchText(c)) + "</span>" +
      (c.email ? '<a class="link" href="mailto:' + escapeHtml(c.email) + '">' + escapeHtml(c.email) + "</a>" : "") + "</div>" +
      '<div class="drawer-actions">' + (c.thread_url ? '<a class="btn btn-small" href="' + escapeHtml(c.thread_url) + '" target="_blank" rel="noopener">Open thread</a>' : "") + stageButton + kindButton + "</div>";
    html += '<div class="details-block details-next"><div class="details-title">Next</div>' +
      '<div class="next-text">' + (c.next_action ? escapeHtml(c.next_action) : '<span class="muted">No next action</span>') + "</div>" +
      (isSnoozed(c)
        ? '<div class="secondary due later">respond on ' + escapeHtml(formatDate(c.respond_on)) + "</div>"
        : (nextDate ? '<div class="secondary due ' + nextDate.cls + '">' + escapeHtml(nextDate.text) + "</div>" : "")) + "</div>";
    if (c.last_message && c.last_message.excerpt) {
      var lm = c.last_message;
      var from = lm.from === "me" ? "from me" : "from " + (lm.sender || "them");
      html += '<div class="details-block">' +
        '<div class="details-title">Last message, ' + escapeHtml(formatDate(lm.date)) + ", " + escapeHtml(from) + "</div>" +
        '<pre class="details-text">' + escapeHtml(lm.excerpt) + "</pre></div>";
    }
    return html + draftHtml(c) + planHtml(c);
  }

  function renderDrawer() {
    var c = state.selected ? state.contactsById[state.selected] : null;
    if (!c) state.selected = null;
    el.drawer.hidden = !c;
    document.body.classList.toggle("drawer-open", !!c);
    if (c) el.drawerPanel.innerHTML = drawerHtml(c);
  }

  function openPerson(id) {
    state.selected = id;
    renderDrawer();
    el.drawerPanel.scrollTop = 0;
  }

  function closeDrawer() {
    state.selected = null;
    renderDrawer();
  }

  // ------------------------------------------------------------------
  // Companies: the main view. One card per company, its people inside.
  // ------------------------------------------------------------------

  var COMPANY_FILTERS = {
    active: function (c) { return c.stage !== "closed"; },
    reply: function (c) { return isAwaitingMyReply(c); },
    follow: function (c) { return c.stage === "follow_up_needed" && !isSnoozed(c); },
    calls: function (c) { return c.stage === "call_scheduled"; },
    closed: function (c) { return c.stage === "closed"; }
  };
  var COMPANY_PREVIEW = 4;

  // Within a company: who needs me first, then calls, follow-ups, the rest.
  function personRank(c) {
    if (isAwaitingMyReply(c)) return 0;
    if (c.stage === "call_scheduled") return 1;
    if (c.stage === "follow_up_needed") return 2;
    if (c.stage === "emailed") return 3;
    return 4;
  }

  function companyPersonHtml(c) {
    var line = c.next_action || STAGE_LABELS[c.stage] || c.stage;
    return '<button type="button" class="co-person" data-action="open-person" data-id="' + escapeHtml(c.id) + '">' +
      '<span class="sdot stage-' + escapeHtml(c.stage) + '" title="' + escapeHtml(STAGE_LABELS[c.stage] || c.stage) + '"></span>' +
      '<span class="co-main">' +
      '<span class="co-line"><span class="co-name">' + escapeHtml(c.name) + sampleTag(c) + "</span>" +
      '<span class="co-ago">' + escapeHtml(touchText(c).replace(/ by (me|them)$/, "")) + "</span></span>" +
      '<span class="co-next">' + escapeHtml(line) + "</span>" +
      "</span></button>";
  }

  function renderCompanies() {
    var filter = COMPANY_FILTERS[state.companyFilter] ? state.companyFilter : "active";
    var q = el.peopleSearch.value.trim().toLowerCase();
    var everyone = people();
    el.companyFilters.forEach(function (button) {
      var name = button.getAttribute("data-filter");
      button.setAttribute("aria-selected", String(name === filter));
      var count = button.querySelector(".seg-count");
      if (count) count.textContent = everyone.filter(COMPANY_FILTERS[name]).length;
    });
    var groups = {};
    var order = [];
    everyone.forEach(function (c) {
      if (!COMPANY_FILTERS[filter](c) || !matchesSearch(c, q)) return;
      var name = c.company || "No company";
      if (!groups[name]) { groups[name] = []; order.push(name); }
      groups[name].push(c);
    });
    function score(list) {
      var replies = 0, calls = 0, follows = 0;
      list.forEach(function (c) {
        if (isAwaitingMyReply(c)) replies++;
        else if (c.stage === "call_scheduled") calls++;
        else if (c.stage === "follow_up_needed") follows++;
      });
      return replies * 10000 + calls * 100 + follows;
    }
    order.sort(function (a, b) {
      return score(groups[b]) - score(groups[a]) || groups[b].length - groups[a].length || a.localeCompare(b);
    });
    el.companies.innerHTML = order.map(function (name) {
      var list = groups[name].slice().sort(function (a, b) { return personRank(a) - personRank(b) || oldestTouchFirst(a, b); });
      var replies = list.filter(isAwaitingMyReply).length;
      var open = !!state.companyOpen[name] || !!q;
      var shown = open ? list : list.slice(0, COMPANY_PREVIEW);
      var more = list.length - shown.length;
      return '<section class="co" data-company="' + escapeHtml(name) + '">' +
        '<header class="co-head"><span class="logo" aria-hidden="true">' + escapeHtml(name.charAt(0).toUpperCase()) + "</span>" +
        '<div class="co-title"><h3 title="' + escapeHtml(name) + '">' + escapeHtml(name) + "</h3>" +
        '<div class="co-sub">' + escapeHtml(plural(list.length, "person").replace("persons", "people")) +
        (replies ? ' \u00b7 <span class="co-reply">' + replies + " to reply</span>" : "") + "</div></div></header>" +
        shown.map(companyPersonHtml).join("") +
        (more > 0 ? '<button type="button" class="co-more" data-action="company-more" data-company="' + escapeHtml(name) + '">' + more + " more</button>" : "") +
        (open && !q && list.length > COMPANY_PREVIEW ? '<button type="button" class="co-more" data-action="company-less" data-company="' + escapeHtml(name) + '">Show fewer</button>' : "") +
        "</section>";
    }).join("");
    el.companiesEmpty.hidden = order.length > 0;
  }

  function onCompaniesClick(event) {
    var button = event.target.closest ? event.target.closest("button[data-action]") : null;
    if (!button) return;
    var action = button.getAttribute("data-action");
    if (action === "open-person") {
      openPerson(button.getAttribute("data-id"));
    } else if (action === "company-more" || action === "company-less") {
      var name = button.getAttribute("data-company");
      if (action === "company-more") state.companyOpen[name] = true;
      else delete state.companyOpen[name];
      renderCompanies();
    }
  }

  function personHtml(c) {
    var nextDate = c.next_action_date ? relativeDue(c.next_action_date, "date") : null;
    var detailsButton = '<button type="button" class="btn btn-small btn-quiet details-toggle" data-action="open-person" data-id="' + escapeHtml(c.id) + '">Details' +
      (c.draft_request ? '<span class="draft-dot request-dot" title="Rewrite requested"></span>' : (c.draft_reply ? '<span class="draft-dot" title="Draft reply ready"></span>' : "")) + "</button>";
    var stageButton = c.stage === "closed"
      ? '<button type="button" class="btn btn-small btn-quiet" data-action="reopen-contact" data-id="' + escapeHtml(c.id) + '">Reopen</button>'
      : '<button type="button" class="btn btn-small btn-quiet" data-action="close-contact" data-id="' + escapeHtml(c.id) + '" title="Mark this person closed; only you can do that">Close</button>';
    var who = [c.company, c.role].filter(Boolean).join(" \u00b7 ");
    return (
      "<tr" + (isSample(c) ? ' class="sample"' : "") + ' data-id="' + escapeHtml(c.id) + '">' +
      '<td><div class="primary" title="' + escapeHtml(c.name + (c.email ? " <" + c.email + ">" : "")) + '">' + escapeHtml(c.name) + sampleTag(c) + "</div>" +
      (who ? '<div class="secondary" title="' + escapeHtml(who) + '">' + escapeHtml(who) + "</div>" : "") + "</td>" +
      '<td><span class="pill stage-' + escapeHtml(c.stage) + '">' + escapeHtml(STAGE_LABELS[c.stage] || c.stage) + "</span>" +
      '<div class="secondary">' + escapeHtml(touchText(c)) + "</div></td>" +
      '<td><div class="primary"' + (c.next_action ? ' title="' + escapeHtml(c.next_action) + '"' : "") + ">" + (c.next_action ? escapeHtml(c.next_action) : '<span class="muted">No next action</span>') + "</div>" +
      (isSnoozed(c)
        ? '<div class="secondary due later">respond on ' + escapeHtml(formatDate(c.respond_on)) + "</div>"
        : (nextDate ? '<div class="secondary due ' + nextDate.cls + '">' + escapeHtml(nextDate.text) + "</div>" : "")) + "</td>" +
      '<td class="thread-cell"><div class="row-actions">' + (c.thread_url ? link(c.thread_url, "Open") : "") + detailsButton + stageButton + "</div></td>" +
      "</tr>"
    );
  }

  function renderPeople() {
    var everyone = people();
    var counts = { needs_reply: 0, no_reply: 0, in_conversation: 0, closed: 0, all: everyone.length };
    everyone.forEach(function (c) { counts[groupOf(c)]++; });
    if (!state.peopleGroup) {
      // First render: open the group that has something to do in it.
      state.peopleGroup = counts.needs_reply ? "needs_reply" : counts.no_reply ? "no_reply" : counts.in_conversation ? "in_conversation" : "needs_reply";
    }
    var group = state.peopleGroup;
    var stageFilter = state.peopleStage;
    el.peopleSegments.forEach(function (seg) {
      var name = seg.getAttribute("data-group");
      seg.setAttribute("aria-selected", String(name === group));
      var count = seg.querySelector(".seg-count");
      if (count) count.textContent = counts[name];
    });
    el.peopleGroupNote.textContent = GROUP_NOTES[group] || "";
    el.peopleStageChip.hidden = !stageFilter;
    if (stageFilter) el.peopleStageChip.textContent = "Stage: " + (STAGE_LABELS[stageFilter] || stageFilter) + "  \u00d7";
    var q = el.peopleSearch.value.trim().toLowerCase();
    var rows = everyone.filter(function (c) {
      if (group !== "all" && groupOf(c) !== group) return false;
      if (stageFilter && c.stage !== stageFilter) return false;
      return matchesSearch(c, q);
    }).sort(groupSort(group));
    el.peopleCount.textContent = rows.length + " of " + everyone.length;
    el.peopleBody.innerHTML = rows.map(personHtml).join("");
    el.peopleEmpty.hidden = rows.length > 0;
  }

  function setShowLinked(on) {
    state.showLinked = !!on;
    storageSet(KEY_SHOW_LINKED, state.showLinked ? "1" : null);
    renderTodos();
  }

  function setPeopleGroup(group, stageFilter) {
    state.peopleGroup = GROUPS.indexOf(group) === -1 ? "all" : group;
    state.peopleStage = stageFilter || null;
    renderPeople();
  }

  function render() {
    renderMeta();
    renderCounts();
    renderCompanies();
    renderTodos();
    renderTodoContactOptions();
    renderOtherCategoryOptions();
    renderOther();
    renderAsk();
    renderPeople();
    renderDrawer();
  }

  // ------------------------------------------------------------------
  // Ask me: the agent's open questions, answered here, acted on next run
  // ------------------------------------------------------------------

  function questionState(q) {
    if (q.status === "resolved") return "resolved";
    return q.answer ? "answered" : "open";
  }

  function questionHtml(q) {
    var st = questionState(q);
    var head = [];
    if (q.company) head.push("<span>" + escapeHtml(q.company) + "</span>");
    head.push("<span>asked " + escapeHtml(formatDate(q.asked_on)) + "</span>");
    if (q.kind && QUESTION_KIND_LABELS[q.kind]) head.push("<span>" + escapeHtml(QUESTION_KIND_LABELS[q.kind]) + "</span>");
    if (q.thread_url) head.push(link(q.thread_url, "Gmail thread"));
    var body;
    if (st === "resolved") {
      body = '<div class="q-answer">Resolved ' + escapeHtml(formatDate(q.resolved_on)) + (q.answer ? ", you said: " + escapeHtml(ANSWER_LABELS[q.answer] || q.answer) : "") + (q.result ? ". " + escapeHtml(q.result) : "") + "</div>";
    } else if (st === "answered") {
      body = '<div class="q-answer">You answered: ' + escapeHtml(ANSWER_LABELS[q.answer] || q.answer) + " on " + escapeHtml(formatDate(q.answered_on)) + ". Your next sync acts on it." +
        '<button type="button" class="btn btn-small btn-quiet" data-action="unanswer" data-id="' + escapeHtml(q.id) + '">Change</button></div>';
    } else {
      body = '<div class="q-actions">' +
        '<button type="button" class="btn btn-small btn-primary" data-action="answer" data-answer="track" data-id="' + escapeHtml(q.id) + '">Track as recruiting</button>' +
        '<button type="button" class="btn btn-small" data-action="answer" data-answer="skip" data-id="' + escapeHtml(q.id) + '">Not recruiting</button>' +
        '<button type="button" class="btn btn-small btn-quiet" data-action="answer" data-answer="other_todo" data-id="' + escapeHtml(q.id) + '">Make it an Other todo</button>' +
        "</div>";
    }
    return '<li class="todo question ' + st + '" data-id="' + escapeHtml(q.id) + '">' +
      '<div class="todo-main">' +
      '<div class="todo-title">' + escapeHtml(q.sender || "Unknown sender") + (q.subject ? ': <span class="muted">' + escapeHtml(q.subject) + "</span>" : "") + "</div>" +
      '<div class="todo-meta">' + head.join('<span class="sep">|</span>') + "</div>" +
      (q.why ? '<div class="q-why">' + escapeHtml(q.why) + "</div>" : "") +
      body +
      "</div></li>";
  }

  function renderAsk() {
    var want = el.askStatus.value;
    var open = state.questions.filter(function (q) { return questionState(q) === "open"; });
    el.askOpenCount.textContent = open.length;
    el.askOpenCount.hidden = open.length === 0;
    var rows = state.questions.filter(function (q) { return want === "all" || questionState(q) === want; });
    rows.sort(function (a, b) { return String(b.asked_on || "").localeCompare(String(a.asked_on || "")) || String(b.id).localeCompare(String(a.id)); });
    el.askCount.textContent = rows.length + " of " + state.questions.length;
    el.askList.innerHTML = rows.map(questionHtml).join("");
    el.askEmpty.hidden = rows.length > 0 || state.questionsMissing;
    el.askMissing.hidden = !state.questionsMissing;
  }

  function answerQuestion(id, answer, button) {
    if (!requireToken(function () { answerQuestion(id, answer, null); })) return;
    setBusy(button, true);
    var message = "update: " + id + (answer ? " answered " + answer : " answer cleared") + " (dashboard)";
    saveRecord(QUESTIONS_URL, "questions", id, function (q, today) {
      q.answer = answer || null;
      q.answered_on = answer ? today : null;
    }, message).then(function (saved) {
      var local = findTodo(state.questions, id);
      if (local) { local.answer = saved.answer; local.answered_on = saved.answered_on; local.updated_at = saved.updated_at; }
      state.questionsUpdated = saved.updated_at;
      state.live = true;
      render();
      toast(answer ? "Saved. Your next sync acts on this." : "Answer cleared.");
    }).catch(function (err) {
      setBusy(button, false);
      toast(err && err.message ? err.message : String(err), true);
    });
  }

  function onAskClick(event) {
    var button = event.target.closest ? event.target.closest("button[data-action]") : null;
    if (!button || button.disabled) return;
    var id = button.getAttribute("data-id");
    if (button.getAttribute("data-action") === "answer") answerQuestion(id, button.getAttribute("data-answer"), button);
    else if (button.getAttribute("data-action") === "unanswer") answerQuestion(id, "", button);
  }

  // ------------------------------------------------------------------
  // Tabs
  // ------------------------------------------------------------------

  function setTab(name, pushHash) {
    if (TABS.indexOf(name) === -1) name = "companies";
    state.tab = name;
    el.tabs.forEach(function (tab) {
      var active = tab.getAttribute("data-tab") === name;
      tab.setAttribute("aria-selected", String(active));
    });
    TABS.forEach(function (tab) { el.views[tab].hidden = tab !== name; });
    if (pushHash !== false) {
      var hash = name === "companies" ? "" : "#" + name;
      if (window.location.hash !== hash) {
        try { history.replaceState(null, "", window.location.pathname + window.location.search + hash); } catch (e) { /* ignore */ }
      }
    }
  }

  function tabFromHash() {
    var name = window.location.hash.replace(/^#/, "");
    return TABS.indexOf(name) === -1 ? "companies" : name;
  }

  // ------------------------------------------------------------------
  // Saving
  // ------------------------------------------------------------------

  function findTodo(list, id) {
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return null;
  }

  function setBusy(button, busy) {
    if (!button) return;
    button.disabled = busy;
    if (busy) {
      button.setAttribute("data-label", button.textContent);
      button.textContent = "Saving...";
    } else if (button.getAttribute("data-label")) {
      button.textContent = button.getAttribute("data-label");
      button.removeAttribute("data-label");
    }
  }

  // Read a list fresh from storage, let mutateList change it, and write back
  // the records it returns. mutateList(list, today) returns the records it
  // changed or added; an empty result means nothing is written. The last
  // argument described the change in the tool this page grew out of and is
  // not used here.
  function saveFile(filePath, listKey, mutateList) {
    return store.saveList(filePath, mutateList);
  }

  function saveRecord(filePath, listKey, id, mutate, message) {
    return saveFile(filePath, listKey, function (list, today) {
      var record = findTodo(list, id);
      if (!record) throw new Error(id + " is no longer in your saved data. Reload the page.");
      mutate(record, today);
      return [record];
    }, message).then(function (changed) { return changed[0]; });
  }

  // Nothing can be saved while the stored data cannot be reached: a write
  // made on top of a partial read could overwrite what is there.
  function requireToken() {
    if (store.state !== "unreachable") return true;
    toast("Your saved data could not be reached, so nothing can be saved right now. Reload the page.", true);
    return false;
  }

  function copyContactFields(id, saved) {
    var local = state.contactsById[id];
    if (!local) return;
    ["stage", "next_action", "next_action_date", "draft_reply", "draft_request", "history", "respond_on", "owner_notes", "first_reply", "kind", "updated_at"].forEach(function (key) {
      if (key in saved) local[key] = saved[key];
    });
  }

  // A follow-up or reply todo marked done means the owner sent it. The same
  // rule the agent follows in chat ("mark the Google follow-up done"): the
  // contact's last touch becomes today by me, the stage follows, the draft
  // is cleared, and a history line records it.
  var SENT_TITLE_RE = /^(follow up|follow-up|reply|respond|send (a )?(follow|reply|thank))/i;

  function markSentOnContact(todo, today) {
    var contactId = todo.contact_id;
    if (!contactId || !SENT_TITLE_RE.test(todo.title || "")) return Promise.resolve(null);
    var isFollowUp = /^follow/i.test(todo.title || "");
    return saveRecord(CONTACTS_URL, "contacts", contactId, function (contact) {
      if (contact.stage === "closed") return;
      contact.last_touch = today;
      contact.last_touch_by = "me";
      if (contact.stage !== "call_scheduled") contact.stage = "emailed";
      contact.draft_reply = null;
      var first = String(contact.name || "").split(" ")[0];
      contact.next_action = "Wait for " + (first || "them") + " to reply, follow up again after " + formatDate(isoPlusDays(4));
      contact.next_action_date = isoPlusDays(4);
      if (!Array.isArray(contact.history)) contact.history = [];
      contact.history.push({ date: today, event: (isFollowUp ? "Sent follow-up" : "Sent reply") + " (" + todo.id + " marked done on the dashboard)" });
      if (contact.respond_on) {
        contact.respond_on = null;
        contact.history.push({ date: today, event: "Owner replied, planned respond date cleared" });
      }
    }, "update: " + contactId + (isFollowUp ? " follow-up sent" : " reply sent") + " (dashboard)").then(function (saved) {
      if (saved && saved.stage !== "closed") {
        var local = state.contactsById[contactId];
        if (local) {
          ["last_touch", "last_touch_by", "stage", "draft_reply", "next_action", "next_action_date", "history", "respond_on", "updated_at"].forEach(function (k) { local[k] = saved[k]; });
        }
        state.contactsUpdated = saved.updated_at;
      }
      return saved;
    });
  }

  function setTodoStatus(kind, id, status, button) {
    if (!requireToken(function () { setTodoStatus(kind, id, status, null); })) return;
    setBusy(button, true);
    var savedTodo = null;
    saveRecord(kind.url, "todos", id, function (todo, today) {
      todo.status = status;
      todo.completed = status === "done" ? today : null;
    }, "update: " + id + (status === "done" ? " done" : " reopened") + " (dashboard)").then(function (saved) {
      savedTodo = saved;
      var local = findTodo(state[kind.stateKey], id);
      if (local) {
        local.status = saved.status;
        local.completed = saved.completed;
        local.updated_at = saved.updated_at;
      }
      state[kind.updatedKey] = saved.updated_at;
      state.live = true;
      if (kind.name === "recruiting" && status === "done") return markSentOnContact(saved, todayIso());
      return null;
    }).then(function (contact) {
      render();
      toast("Saved " + id + "." + (contact ? " " + (contact.name || "The person") + " now shows as written to today." : ""));
    }).catch(function (err) {
      setBusy(button, false);
      toast(err && err.message ? err.message : String(err), true);
    });
  }

  // The stage a reopened contact gets, following the derivation rules the
  // agent uses: who touched last, and how long ago.
  function derivedStage(contact, today) {
    if (contact.last_touch_by === "them") return "response_received";
    if (contact.last_touch_by === "me" && contact.last_touch) {
      var days = -daysFromToday(contact.last_touch);
      return days >= 4 ? "follow_up_needed" : "emailed";
    }
    return "to_reach_out";
  }

  function setContactStage(id, action, button) {
    if (!requireToken(function () { setContactStage(id, action, el.peopleBody.querySelector('button[data-action][data-id="' + id + '"]')); })) return;
    setBusy(button, true);
    var closing = action === "close";
    saveRecord(CONTACTS_URL, "contacts", id, function (contact, today) {
      if (!Array.isArray(contact.history)) contact.history = [];
      if (closing) {
        contact.stage = "closed";
        contact.next_action = null;
        contact.next_action_date = null;
        contact.draft_reply = null;
        contact.history.push({ date: today, event: "Closed from the dashboard" });
      } else {
        contact.stage = derivedStage(contact, today);
        contact.history.push({ date: today, event: "Reopened from the dashboard" });
      }
    }, "update: " + id + (closing ? " closed" : " reopened") + " (dashboard)").then(function (saved) {
      copyContactFields(id, saved);
      state.contactsUpdated = saved.updated_at;
      state.live = true;
      if (!closing) return [];
      // A closed person's open todos go with them, so nothing dangles.
      return saveFile(TODOS_URL, "todos", function (list, today) {
        return list.filter(function (t) { return t.contact_id === id && t.status === "open"; })
          .map(function (t) { t.status = "done"; t.completed = today; t.notes = ((t.notes || "") + " Closed with the contact on the dashboard.").trim(); return t; });
      }, "update: todos for " + id + " done with close (dashboard)");
    }).then(function (changedTodos) {
      (changedTodos || []).forEach(function (t) {
        var local = findTodo(state.todos, t.id);
        if (local) { local.status = t.status; local.completed = t.completed; local.notes = t.notes; local.updated_at = t.updated_at; }
      });
      render();
      toast((closing ? "Closed " : "Reopened ") + id + "." + (changedTodos && changedTodos.length ? " " + plural(changedTodos.length, "open todo") + " marked done with it." : ""));
    }).catch(function (err) {
      setBusy(button, false);
      toast(err && err.message ? err.message : String(err), true);
    });
  }

  // Person or company mailbox: the owner's call. Moving someone to company
  // mail takes them out of People; if they are waiting on the owner and have
  // no open todo, one is added so the mail does not drop out of sight.
  function setContactKind(id, kind, button) {
    if (kind !== "mailbox" && kind !== "person") return;
    if (!requireToken(function () { setContactKind(id, kind, null); })) return;
    setBusy(button, true);
    var toMailbox = kind === "mailbox";
    var added = null;
    saveRecord(CONTACTS_URL, "contacts", id, function (contact, today) {
      if (!Array.isArray(contact.history)) contact.history = [];
      contact.kind = kind;
      contact.history.push({ date: today, event: toMailbox ? "Marked as a company mailbox by the owner (dashboard)" : "Marked as a person by the owner (dashboard)" });
    }, "update: " + id + (toMailbox ? " marked company mail" : " marked a person") + " (dashboard)").then(function (saved) {
      copyContactFields(id, saved);
      state.contactsUpdated = saved.updated_at;
      state.live = true;
      var contact = state.contactsById[id];
      if (!toMailbox || !contact || !isAwaitingMyReply(contact)) return [];
      return saveFile(TODOS_URL, "todos", function (list, today) {
        if (list.some(function (t) { return t.contact_id === id && t.status === "open"; })) return [];
        added = {
          id: newTodoId(list, KINDS.recruiting.prefix),
          title: "Review the latest mail from " + contact.name,
          priority: "low",
          status: "open",
          due: null,
          contact_id: id,
          company: contact.company || null,
          source_thread_url: contact.thread_url || null,
          created: today,
          completed: null,
          notes: "Company mail, not a person. Mark this done once you have seen it.",
          updated_at: today
        };
        list.push(added);
        return [added];
      }, function (changed) { return "update: " + (changed[0] ? changed[0].id : "todos") + " added for " + id + " (dashboard)"; });
    }).then(function (changed) {
      if (changed && changed[0]) { state.todos.push(changed[0]); state.todosUpdated = changed[0].updated_at; }
      render();
      toast(toMailbox
        ? "Moved to company mail." + (changed && changed[0] ? " Todo " + changed[0].id + " added so it stays in view." : " Its todos show on the Todos tab.")
        : "Moved to People.");
    }).catch(function (err) {
      setBusy(button, false);
      toast(err && err.message ? err.message : String(err), true);
    });
  }

  // "I will respond on this date": owner-only field. Also moves the due date
  // of the contact's open todos to that day so the list agrees.
  function setRespondOn(id, dateStr, button) {
    if (!requireToken(function () { setRespondOn(id, dateStr, null); })) return;
    setBusy(button, true);
    var message = "update: " + id + (dateStr ? " respond on " + dateStr : " respond date cleared") + " (dashboard)";
    saveRecord(CONTACTS_URL, "contacts", id, function (contact) {
      contact.respond_on = dateStr || null;
    }, message).then(function (saved) {
      copyContactFields(id, saved);
      state.contactsUpdated = saved.updated_at;
      if (!dateStr) return [];
      return saveFile(TODOS_URL, "todos", function (list) {
        return list.filter(function (t) { return t.contact_id === id && t.status === "open" && t.due !== dateStr; })
          .map(function (t) { t.due = dateStr; return t; });
      }, "update: todos for " + id + " due " + dateStr + " (dashboard)");
    }).then(function (changedTodos) {
      (changedTodos || []).forEach(function (t) {
        var local = findTodo(state.todos, t.id);
        if (local) { local.due = t.due; local.updated_at = t.updated_at; }
      });
      state.live = true;
      render();
      toast(dateStr ? "Saved: respond on " + formatDate(dateStr) + "." : "Respond date cleared.");
    }).catch(function (err) {
      setBusy(button, false);
      toast(err && err.message ? err.message : String(err), true);
    });
  }

  // Append-only notes from the owner. The agent reads them, never edits them.
  function addOwnerNote(id, text, button) {
    if (!requireToken(function () { addOwnerNote(id, text, null); })) return;
    setBusy(button, true);
    saveRecord(CONTACTS_URL, "contacts", id, function (contact, today) {
      if (!Array.isArray(contact.owner_notes)) contact.owner_notes = [];
      contact.owner_notes.push({ date: today, text: text });
    }, "update: " + id + " note (dashboard)").then(function (saved) {
      copyContactFields(id, saved);
      state.contactsUpdated = saved.updated_at;
      state.live = true;
      render();
      toast("Note saved.");
    }).catch(function (err) {
      setBusy(button, false);
      toast(err && err.message ? err.message : String(err), true);
    });
  }

  // Owner-only rewrite request for the draft reply. The agent fulfils it on
  // its next run and sets the field back to null.
  function setDraftRequest(id, instructions, button) {
    if (!requireToken(function () { setDraftRequest(id, instructions, null); })) return;
    setBusy(button, true);
    var withdrawing = !instructions;
    var message = "update: " + id + (withdrawing ? " draft rewrite withdrawn" : " draft rewrite requested") + " (dashboard)";
    saveRecord(CONTACTS_URL, "contacts", id, function (contact, today) {
      contact.draft_request = withdrawing ? null : { date: today, instructions: instructions };
    }, message).then(function (saved) {
      copyContactFields(id, saved);
      state.contactsUpdated = saved.updated_at;
      state.live = true;
      render();
      toast(withdrawing ? "Rewrite request withdrawn." : (state.examples ? "Saved on the example. Sync your own mail to get real drafts." : "Saved. Claude is rewriting the draft now."));
      if (!withdrawing && !state.examples) document.dispatchEvent(new CustomEvent("tracker:rewrite", { detail: { id: id } }));
    }).catch(function (err) {
      setBusy(button, false);
      toast(err && err.message ? err.message : String(err), true);
    });
  }

  // Move a todo's due date: the "remind me later" action. Works on any open
  // todo in either list, the owner's own or the agent's.
  function setTodoDue(kind, id, dateStr, button) {
    if (!requireToken(function () { setTodoDue(kind, id, dateStr, null); })) return;
    setBusy(button, true);
    saveRecord(kind.url, "todos", id, function (todo) {
      todo.due = dateStr;
    }, "update: " + id + " due " + dateStr + " (dashboard)").then(function (saved) {
      var local = findTodo(state[kind.stateKey], id);
      if (local) { local.due = saved.due; local.updated_at = saved.updated_at; }
      state[kind.updatedKey] = saved.updated_at;
      state.live = true;
      delete state.laterOpen[id];
      render();
      toast("Moved " + id + " to " + formatDate(dateStr) + ".");
    }).catch(function (err) {
      setBusy(button, false);
      toast(err && err.message ? err.message : String(err), true);
    });
  }

  // Ids follow the schema in CLAUDE.md: the list's prefix plus four digits,
  // max existing plus one, never reused.
  function newTodoId(list, prefix) {
    var max = 0;
    var re = new RegExp("^" + prefix + "(\\d{4})$");
    list.forEach(function (t) {
      var m = re.exec(String(t.id || ""));
      if (m && parseInt(m[1], 10) > max) max = parseInt(m[1], 10);
    });
    var next = String(max + 1);
    while (next.length < 4) next = "0" + next;
    return prefix + next;
  }

  // A todo the owner types in, not derived from mail. Marked source
  // "dashboard" so the agent leaves it alone.
  function addTodo(kind, fields, form, button) {
    if (!requireToken(function () { addTodo(kind, fields, form, null); })) return;
    setBusy(button, true);
    var contact = kind.name === "recruiting" && fields.contact_id ? state.contactsById[fields.contact_id] : null;
    var created = null;
    saveFile(kind.url, "todos", function (list, today) {
      created = kind.name === "other"
        ? {
          id: newTodoId(list, kind.prefix),
          title: fields.title,
          priority: fields.priority,
          status: "open",
          due: fields.due || null,
          sender: null,
          category: fields.category || "other",
          source: "dashboard",
          source_thread_url: null,
          created: today,
          completed: null,
          notes: fields.notes || null,
          updated_at: today
        }
        : {
          id: newTodoId(list, kind.prefix),
          title: fields.title,
          priority: fields.priority,
          status: "open",
          due: fields.due || null,
          contact_id: contact ? contact.id : null,
          company: contact && contact.company ? contact.company : null,
          source_thread_url: contact && contact.thread_url ? contact.thread_url : null,
          created: today,
          completed: null,
          notes: fields.notes || null,
          source: "dashboard",
          updated_at: today
        };
      list.push(created);
      return [created];
    }, function (changed) { return "update: " + changed[0].id + " added (dashboard)"; }).then(function (changed) {
      var saved = changed[0] || created;
      state[kind.stateKey].push(saved);
      state[kind.updatedKey] = saved.updated_at;
      state.live = true;
      form.reset();
      form.hidden = true;
      var toggle = document.querySelector('[data-action="toggle-add"][aria-controls="' + form.id + '"]');
      if (toggle) toggle.setAttribute("aria-expanded", "false");
      setBusy(button, false);
      render();
      toast("Added " + saved.id + ".");
    }).catch(function (err) {
      setBusy(button, false);
      toast(err && err.message ? err.message : String(err), true);
    });
  }

  // ------------------------------------------------------------------
  // Events
  // ------------------------------------------------------------------

  function onTileClick(event) {
    var tile = event.currentTarget.getAttribute("data-tile");
    if (tile.indexOf("other-") !== 0) return;
    el.otherStatus.value = "open";
    el.otherPriority.value = tile === "other-high" ? "high" : "all";
    state.otherFilter = tile === "other-overdue" ? "overdue" : tile === "other-week" ? "week" : null;
    renderOther();
    byId("other-panel").scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function kindOfList(list) {
    return KINDS[list.getAttribute("data-kind")] || KINDS.recruiting;
  }

  function onTodoListClick(event) {
    var button = event.target.closest ? event.target.closest("button[data-action]") : null;
    if (!button || button.disabled) return;
    var kind = kindOfList(event.currentTarget);
    var id = button.getAttribute("data-id");
    var action = button.getAttribute("data-action");
    if (action === "open-person") {
      openPerson(id);
    } else if (action === "later") {
      if (state.laterOpen[id]) delete state.laterOpen[id];
      else state.laterOpen[id] = true;
      if (kind.name === "other") renderOther(); else renderTodos();
      var input = event.currentTarget.querySelector('form[data-form="todo-due"][data-id="' + id + '"] input[name="due"]');
      if (input) input.focus();
    } else if (action === "snooze") {
      setTodoDue(kind, id, button.getAttribute("data-date"), button);
    } else {
      setTodoStatus(kind, id, action === "done" ? "done" : "open", button);
    }
  }

  function onTodoListSubmit(event) {
    var form = event.target;
    if (!form || form.getAttribute("data-form") !== "todo-due") return;
    event.preventDefault();
    var dateStr = form.querySelector('input[name="due"]').value.trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) { toast("Pick a date first.", true); return; }
    setTodoDue(kindOfList(event.currentTarget), form.getAttribute("data-id"), dateStr, form.querySelector('button[type="submit"]'));
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(text);
    return new Promise(function (resolve, reject) {
      var area = document.createElement("textarea");
      area.value = text;
      area.setAttribute("readonly", "");
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.select();
      var ok = false;
      try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
      document.body.removeChild(area);
      ok ? resolve() : reject(new Error("copy failed"));
    });
  }

  function onPeopleClick(event) {
    var button = event.target.closest ? event.target.closest("button[data-action]") : null;
    if (!button || button.disabled) return;
    var id = button.getAttribute("data-id");
    var action = button.getAttribute("data-action");
    if (action === "close-contact") {
      setContactStage(id, "close", button);
    } else if (action === "reopen-contact") {
      setContactStage(id, "reopen", button);
    } else if (action === "clear-respond-on") {
      setRespondOn(id, "", button);
    } else if (action === "withdraw-rewrite") {
      setDraftRequest(id, "", button);
    } else if (action === "rewrite-chip") {
      var form = button.closest("form");
      var area = form ? form.querySelector("textarea") : null;
      if (!area) return;
      var text = button.getAttribute("data-text") || "";
      area.value = (area.value.trim() ? area.value.replace(/\s+$/, "") + " " : "") + text;
      area.focus();
    } else if (action === "set-kind") {
      setContactKind(id, button.getAttribute("data-kind"), button);
    } else if (action === "open-person") {
      openPerson(id);
    } else if (action === "close-drawer") {
      closeDrawer();
    } else if (action === "copy-draft") {
      var contact = state.contactsById[id];
      if (!contact || !contact.draft_reply) return;
      copyText(contact.draft_reply).then(function () {
        toast("Draft copied. Paste it into Gmail, adjust, and send.");
      }, function () {
        toast("Could not copy automatically; select the text and copy it.", true);
      });
    }
  }

  function onPeopleSubmit(event) {
    var form = event.target;
    if (!form || !form.getAttribute) return;
    var kind = form.getAttribute("data-form");
    if (!kind) return;
    event.preventDefault();
    var id = form.getAttribute("data-id");
    var button = form.querySelector('button[type="submit"]');
    if (kind === "respond-on") {
      var dateStr = form.querySelector('input[name="respond_on"]').value.trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) { toast("Pick a date first.", true); return; }
      setRespondOn(id, dateStr, button);
    } else if (kind === "note") {
      var text = form.querySelector('textarea[name="note"]').value.trim();
      if (!text) { toast("Write the note first.", true); return; }
      addOwnerNote(id, text, button);
    } else if (kind === "rewrite") {
      var instructions = form.querySelector('textarea[name="instructions"]').value.trim();
      if (!instructions) { toast("Say what you want changed first.", true); return; }
      setDraftRequest(id, instructions, button);
    }
  }

  // Add-todo forms: one per tab, told apart by data-kind. The toggle button
  // names its form in aria-controls; Cancel sits inside the form.
  function onAddControls(event) {
    var button = event.target.closest ? event.target.closest('button[data-action="toggle-add"], button[data-action="cancel-add"]') : null;
    if (!button) return;
    var form = button.getAttribute("data-action") === "toggle-add"
      ? byId(button.getAttribute("aria-controls"))
      : button.closest("form");
    if (!form) return;
    var toggle = document.querySelector('[data-action="toggle-add"][aria-controls="' + form.id + '"]');
    var open = form.hidden;
    if (button.getAttribute("data-action") === "cancel-add") { form.reset(); open = false; }
    form.hidden = !open;
    if (toggle) toggle.setAttribute("aria-expanded", String(open));
    if (open) {
      var first = form.querySelector('input[name="title"]');
      if (first) first.focus();
    }
  }

  function onAddSubmit(event) {
    var form = event.target;
    if (!form || !form.classList.contains("add-todo-form")) return;
    event.preventDefault();
    var kind = KINDS[form.getAttribute("data-kind")] || KINDS.recruiting;
    var f = form.elements;
    var title = (f.title.value || "").trim();
    if (!title) { toast("Give the todo a title first.", true); return; }
    var due = (f.due.value || "").trim();
    if (due && !/^\d{4}-\d{2}-\d{2}$/.test(due)) { toast("The due date does not look right.", true); return; }
    addTodo(kind, {
      title: title,
      priority: f.priority.value || "medium",
      due: due,
      contact_id: f.contact_id ? f.contact_id.value : "",
      category: f.category ? f.category.value : "",
      notes: (f.notes.value || "").trim()
    }, form, form.querySelector('button[type="submit"]'));
  }

  // The person dropdown on the add-todo form: active people first, then
  // closed ones, so a todo can still hang off someone who has been closed.
  function renderTodoContactOptions() {
    var current = el.addTodoContact.value;
    var people = state.contacts.slice().sort(function (a, b) {
      var ca = a.stage === "closed" ? 1 : 0, cb = b.stage === "closed" ? 1 : 0;
      if (ca !== cb) return ca - cb;
      return String(a.name || "").localeCompare(String(b.name || ""));
    });
    var html = '<option value="">No one in particular</option>' + people.map(function (c) {
      var label = c.name + (c.company ? ", " + c.company : "") + (c.stage === "closed" ? " (closed)" : "");
      return '<option value="' + escapeHtml(c.id) + '">' + escapeHtml(label) + "</option>";
    }).join("");
    el.addTodoContact.innerHTML = html;
    el.addTodoContact.value = current;
  }

  function bind() {
    el.todoStatus.addEventListener("change", renderTodos);
    el.todoShowLinked.addEventListener("change", function () { setShowLinked(el.todoShowLinked.checked); });
    el.todoPriority.addEventListener("change", renderTodos);
    el.peopleSegments.forEach(function (seg) {
      seg.addEventListener("click", function () { setPeopleGroup(seg.getAttribute("data-group"), null); });
    });
    el.peopleStageChip.addEventListener("click", function () { setPeopleGroup(state.peopleGroup, null); });
    el.peopleSearch.addEventListener("input", function () {
      // The search box is shared: it filters people wherever they are listed.
      if (state.tab !== "companies" && state.tab !== "people") setTab("companies");
      renderCompanies();
      renderPeople();
    });
    el.companyFilters.forEach(function (button) {
      button.addEventListener("click", function () {
        state.companyFilter = button.getAttribute("data-filter");
        renderCompanies();
      });
    });
    el.companies.addEventListener("click", onCompaniesClick);
    el.mailList.addEventListener("click", onCompaniesClick);
    el.drawerPanel.addEventListener("click", onPeopleClick);
    el.drawerPanel.addEventListener("submit", onPeopleSubmit);
    el.drawerBackdrop.addEventListener("click", closeDrawer);
    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape" && state.selected) closeDrawer();
    });
    el.todoList.addEventListener("click", onTodoListClick);
    el.todoList.addEventListener("submit", onTodoListSubmit);
    el.otherList.addEventListener("click", onTodoListClick);
    el.otherList.addEventListener("submit", onTodoListSubmit);
    el.otherStatus.addEventListener("change", function () { state.otherFilter = null; renderOther(); });
    el.otherPriority.addEventListener("change", function () { state.otherFilter = null; renderOther(); });
    el.otherCategory.addEventListener("change", function () { state.otherFilter = null; renderOther(); });
    el.askStatus.addEventListener("change", renderAsk);
    el.askList.addEventListener("click", onAskClick);
    el.tabs.forEach(function (tab) {
      tab.addEventListener("click", function () { setTab(tab.getAttribute("data-tab")); });
    });
    window.addEventListener("hashchange", function () { setTab(tabFromHash(), false); });
    el.peopleBody.addEventListener("click", onPeopleClick);
    el.peopleBody.addEventListener("submit", onPeopleSubmit);
    document.addEventListener("click", onAddControls);
    document.addEventListener("click", function (event) {
      var notes = event.target.closest ? event.target.closest(".todo-notes") : null;
      if (notes) notes.classList.toggle("open");
    });
    el.addTodoForm.addEventListener("submit", onAddSubmit);
    el.addOtherForm.addEventListener("submit", onAddSubmit);
    var tiles = document.querySelectorAll(".tile[data-tile]");
    for (var i = 0; i < tiles.length; i++) tiles[i].addEventListener("click", onTileClick);
  }

  // ------------------------------------------------------------------
  // Init
  // ------------------------------------------------------------------

  function init() {
    el.error = byId("error");
    el.meta = byId("meta");
    el.todoStatus = byId("todo-status");
    el.todoPriority = byId("todo-priority");
    el.todoList = byId("todo-list");
    el.todoEmpty = byId("todo-empty");
    el.todoCount = byId("todo-count");
    el.todoShowLinked = byId("todo-show-linked");
    el.todoHiddenNote = byId("todo-hidden-note");
    state.showLinked = storageGet(KEY_SHOW_LINKED) === "1";
    el.peopleSegments = Array.prototype.slice.call(document.querySelectorAll("#people-groups .seg[data-group]"));
    el.peopleGroupNote = byId("people-group-note");
    el.peopleStageChip = byId("people-stage-chip");
    el.peopleSearch = byId("people-search");
    el.peopleBody = byId("people-body");
    el.peopleEmpty = byId("people-empty");
    el.peopleCount = byId("people-count");
    el.toast = byId("toast");
    el.addTodoForm = byId("add-todo-form");
    el.addTodoContact = byId("add-todo-contact");
    el.addOtherForm = byId("add-other-form");
    el.addOtherCategory = byId("add-other-category");
    el.otherList = byId("other-list");
    el.otherEmpty = byId("other-empty");
    el.otherMissing = byId("other-missing");
    el.otherCount = byId("other-count");
    el.otherStatus = byId("other-status");
    el.otherPriority = byId("other-priority");
    el.otherCategory = byId("other-category");
    el.otherOpenCount = byId("other-open-count");
    el.views = {};
    TABS.forEach(function (tab) { el.views[tab] = byId("view-" + tab); });
    el.todosOpenCount = byId("todos-open-count");
    el.mailPanel = byId("mail-panel");
    el.mailList = byId("mail-list");
    el.mailCount = byId("mail-count");
    el.companies = byId("companies");
    el.companiesEmpty = byId("companies-empty");
    el.companyFilters = Array.prototype.slice.call(document.querySelectorAll("#company-filters [data-filter]"));
    el.drawer = byId("drawer");
    el.drawerPanel = byId("drawer-panel");
    el.drawerBackdrop = byId("drawer-backdrop");
    el.askList = byId("ask-list");
    el.askEmpty = byId("ask-empty");
    el.askMissing = byId("ask-missing");
    el.askCount = byId("ask-count");
    el.askStatus = byId("ask-status");
    el.askOpenCount = byId("ask-open-count");
    el.tabs = Array.prototype.slice.call(document.querySelectorAll(".tab[data-tab]"));
    setTab(tabFromHash(), false);
    bind();
    store.init().then(loadAndRender);
  }

  function loadAndRender() {
    return loadData()
      .then(function (loaded) {
        state.examples = !!loaded.examples;
        state.meta = loaded.meta || null;
        state.lastSync = loaded.meta && loaded.meta.last_sync ? loaded.meta.last_sync : null;
        state.questions = loaded.questions;
        state.questionsMissing = false;
        state.contacts = loaded.contacts;
        state.todos = loaded.todos;
        state.other = loaded.other;
        state.otherMissing = false;
        state.live = !loaded.examples;
        state.contactsById = {};
        state.contacts.forEach(function (c) { state.contactsById[c.id] = c; });
        if (state.selected && !state.contactsById[state.selected]) state.selected = null;
        el.error.hidden = true;
        render();
        document.body.setAttribute("data-loaded", "true");
        window.TrackerApp.loaded = { examples: state.examples, meta: state.meta, storeState: store.state, reason: store.reason };
        document.dispatchEvent(new CustomEvent("tracker:loaded", { detail: window.TrackerApp.loaded }));
      })
      .catch(function (err) {
        showError(err && err.message ? err.message : String(err));
      });
  }

  // What the sync and the page chrome need from the dashboard.
  window.TrackerApp = {
    loaded: null,
    reload: loadAndRender,
    toast: toast,
    state: state,
    snapshot: function () { return { tab: state.tab, selected: state.selected }; },
    restore: function (saved) {
      if (!saved) return;
      if (saved.tab && TABS.indexOf(saved.tab) !== -1) setTab(saved.tab, false);
      if (saved.selected && state.contactsById[saved.selected]) openPerson(saved.selected);
    }
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
