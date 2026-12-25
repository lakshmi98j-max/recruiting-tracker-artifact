/* Storage for the tracker.
 *
 * Everything is kept in this artifact's own database, inside the signed-in
 * viewer's private area (data/users/<their id>/...). Nobody else who opens
 * the page can read it. One document per contact, todo, other todo and
 * question, so two devices never overwrite each other's whole list.
 *
 * Until a first sync has written something, the page shows example people
 * that live in memory only: changes to them are not saved.
 */
(function () {
  "use strict";

  var LISTS = ["contacts", "todos", "other", "questions"];
  var db = null;
  var base = null;
  var examples = null;

  var store = {
    // "loading" until init settles, then "own" (the viewer's saved data),
    // "examples" (nothing saved yet, or no database in this view) or
    // "unreachable" (the database did not answer in full).
    state: "loading",
    canSave: false,
    reason: ""
  };

  function pad(n) { return (n < 10 ? "0" : "") + n; }

  function isoOf(d) { return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); }

  function todayIso() { return isoOf(new Date()); }

  function isoPlus(days) {
    var d = new Date();
    d.setDate(d.getDate() + days);
    return isoOf(d);
  }

  function clone(value) { return JSON.parse(JSON.stringify(value)); }

  function delay(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); }

  function withTimeout(promise, ms) {
    return Promise.race([promise, delay(ms).then(function () { return "timeout"; })]);
  }

  // What to tell the viewer for each database failure.
  function friendly(err) {
    var code = err && err.code;
    if (code === "quota_exceeded") return "This tracker's storage is full. Delete old data to save more.";
    if (code === "resource_exhausted") return "Saving too fast. Wait a moment and try again.";
    if (code === "revoked" || code === "not_granted" || code === "capability_disabled" || code === "capability_removed") {
      return "This view can no longer save. Reload the page.";
    }
    if (code === "invalid_argument") return "That change could not be saved (" + (err.message || "invalid") + ").";
    if (code === "unavailable") return "Your saved data could not be reached. Try again in a moment.";
    return err && err.message ? err.message : String(err);
  }

  function fail(err) {
    var e = new Error(friendly(err));
    e.code = err && err.code;
    throw e;
  }

  // One retry for the two transient codes, nothing else.
  function once(run) {
    return run().catch(function (err) {
      var code = err && err.code;
      if (code !== "unavailable" && code !== "resource_exhausted") throw err;
      return delay(900 + Math.floor(Math.random() * 600)).then(run);
    });
  }

  function listPath(name) { return base + "/lists/" + name; }

  function readCollection(path) {
    function get() { return once(function () { return db.collection(path).limit(1000).get(); }); }
    return get().then(function (snap) {
      if (snap.metadata && snap.metadata.fromCache) return delay(1200).then(get);
      return snap;
    }).then(function (snap) {
      var rows = [];
      snap.docs.forEach(function (doc) {
        var data = doc.data();
        if (data) rows.push(clone(data));
      });
      return { rows: rows, confirmed: !(snap.metadata && snap.metadata.fromCache) };
    });
  }

  function writeDoc(path, record) {
    return once(function () { return db.doc(path).set(clone(record)); });
  }

  // ------------------------------------------------------------------
  // Startup
  // ------------------------------------------------------------------

  store.init = function () {
    if (!window.claude || typeof window.claude.use !== "function") {
      store.state = "examples";
      store.reason = "outside";
      return Promise.resolve(store);
    }
    var both = Promise.all([window.claude.use("db"), window.claude.use("user")]);
    return withTimeout(both, 15000).then(function (pair) {
      if (pair === "timeout" || !pair[0] || !pair[1]) {
        store.state = "examples";
        store.reason = pair === "timeout" ? "slow" : "unavailable";
        return store;
      }
      db = pair[0];
      return Promise.resolve(pair[1].id()).then(function (id) {
        if (!id) {
          store.state = "examples";
          store.reason = "unavailable";
          return store;
        }
        base = "data/users/" + id;
        store.canSave = true;
        return store;
      });
    }).catch(function () {
      store.state = "examples";
      store.reason = "unavailable";
      return store;
    });
  };

  // ------------------------------------------------------------------
  // Reading
  // ------------------------------------------------------------------

  store.getMeta = function () {
    if (!db) return Promise.resolve({ meta: null, confirmed: true });
    return once(function () { return db.doc(base + "/meta").get(); }).then(function (snap) {
      return { meta: snap.exists ? clone(snap.data()) : null, confirmed: !(snap.metadata && snap.metadata.fromCache) };
    });
  };

  store.setMeta = function (meta) {
    if (!db) return Promise.resolve();
    return writeDoc(base + "/meta", meta).catch(fail);
  };

  store.readList = function (name) {
    if (!db || store.state === "examples") return Promise.resolve({ rows: clone((examples || {})[name] || []), confirmed: true });
    return readCollection(listPath(name));
  };

  // Everything the dashboard needs, in one call. Decides whether the viewer
  // sees their own data or the examples.
  store.loadAll = function () {
    if (!db) {
      examples = buildExamples();
      return Promise.resolve(shape(clone(examples), null, true));
    }
    return Promise.all([store.getMeta()].concat(LISTS.map(function (name) { return readCollection(listPath(name)); }))).then(function (results) {
      var meta = results[0];
      var lists = {};
      var confirmed = meta.confirmed;
      var total = 0;
      LISTS.forEach(function (name, i) {
        lists[name] = results[i + 1].rows;
        total += lists[name].length;
        if (!results[i + 1].confirmed) confirmed = false;
      });
      if (!meta.meta && total === 0) {
        if (!confirmed) {
          store.state = "unreachable";
          return shape(lists, null, false);
        }
        store.state = "examples";
        store.reason = "empty";
        examples = buildExamples();
        return shape(clone(examples), null, true);
      }
      store.state = confirmed ? "own" : "unreachable";
      return shape(lists, meta.meta, false);
    }, function (err) {
      store.state = "unreachable";
      store.reason = friendly(err);
      return shape({ contacts: [], todos: [], other: [], questions: [] }, null, false);
    });
  };

  function shape(lists, meta, isExample) {
    return {
      contacts: lists.contacts || [],
      todos: lists.todos || [],
      other: lists.other || [],
      questions: lists.questions || [],
      meta: meta,
      examples: isExample
    };
  }

  // ------------------------------------------------------------------
  // Writing
  // ------------------------------------------------------------------

  // Read the list fresh, let mutateList change it, write back the records it
  // returns. Same contract the dashboard used with its data files:
  // mutateList(list, today) returns the records it changed or added.
  store.saveList = function (name, mutateList) {
    var today = todayIso();
    if (store.state === "examples") {
      var changedExamples = mutateList(examples[name], today) || [];
      changedExamples.forEach(function (record) { record.updated_at = today; });
      return Promise.resolve(clone(changedExamples));
    }
    if (!db) return Promise.reject(new Error("This view cannot save changes."));
    return readCollection(listPath(name)).then(function (fresh) {
      if (!fresh.confirmed) throw new Error("Your saved data could not be reached. Try again in a moment.");
      var changed = mutateList(fresh.rows, today) || [];
      var chain = Promise.resolve();
      changed.forEach(function (record) {
        record.updated_at = today;
        chain = chain.then(function () { return writeDoc(listPath(name) + "/" + record.id, record); });
      });
      return chain.then(function () { return changed; });
    }).catch(fail);
  };

  // Write records the sync produced, one after another.
  store.writeRecords = function (name, records) {
    if (!db) return Promise.reject(new Error("This view cannot save changes."));
    var chain = Promise.resolve();
    records.forEach(function (record) {
      chain = chain.then(function () { return writeDoc(listPath(name) + "/" + record.id, record); });
    });
    return chain.catch(fail);
  };

  // The record of threads already sorted, kept in a few bucket documents so
  // it never grows into thousands of documents.
  store.readSeen = function () {
    if (!db) return Promise.resolve({});
    return readCollection(listPath("seen")).then(function (result) {
      var buckets = {};
      result.rows.forEach(function (row) { if (row && row.id) buckets[row.id] = row; });
      return buckets;
    });
  };

  store.writeSeenBucket = function (bucket) {
    if (!db) return Promise.resolve();
    return writeDoc(listPath("seen") + "/" + bucket.id, bucket).catch(fail);
  };

  store.deleteSeenBucket = function (id) {
    if (!db) return Promise.resolve();
    return once(function () { return db.doc(listPath("seen") + "/" + id).delete(); }).catch(fail);
  };

  // What a sync from the Claude desktop app saved for the page to apply:
  // documents under the viewer's private area, oldest run first.
  store.readInbox = function () {
    if (!db) return Promise.resolve([]);
    return readCollection(listPath("inbox")).then(function (result) {
      return result.rows.filter(function (row) { return row && row.id; })
        .sort(function (a, b) { return a.id < b.id ? -1 : (a.id > b.id ? 1 : 0); });
    });
  };

  store.deleteInboxDoc = function (id) {
    if (!db) return Promise.resolve();
    return once(function () { return db.doc(listPath("inbox") + "/" + id).delete(); }).catch(fail);
  };

  // Remove everything this viewer saved. Used by "Delete my tracker data".
  store.deleteAll = function () {
    if (!db) return Promise.resolve(0);
    var removed = 0;
    var chain = Promise.resolve();
    LISTS.concat(["seen", "inbox"]).forEach(function (name) {
      chain = chain.then(function () {
        return once(function () { return db.collection(listPath(name)).limit(1000).get(); });
      }).then(function (snap) {
        var inner = Promise.resolve();
        snap.docs.forEach(function (doc) {
          inner = inner.then(function () {
            removed += 1;
            return once(function () { return db.doc(listPath(name) + "/" + doc.id).delete(); });
          });
        });
        return inner;
      });
    });
    return chain.then(function () {
      return once(function () { return db.doc(base + "/meta").delete(); });
    }).then(function () { return removed; }).catch(fail);
  };

  // Called by the sync before its first write: from here on the viewer has
  // data of their own and the examples are gone.
  store.leaveExamples = function () {
    if (!db) return false;
    examples = null;
    store.state = "own";
    store.reason = "";
    return true;
  };

  // ------------------------------------------------------------------
  // Example data: invented people, shown only until the first sync
  // ------------------------------------------------------------------

  function buildExamples() {
    var today = todayIso();
    function contact(id, fields) {
      var c = {
        id: id, name: "", email: null, company: "", role: null, kind: "person", stage: "emailed", source: null,
        first_contact: isoPlus(-12), last_touch: null, last_touch_by: null, first_reply: null,
        next_action: null, next_action_date: null, thread_id: null, thread_url: null, notes: null,
        history: [], last_message: null, draft_reply: null, respond_on: null, draft_request: null,
        owner_notes: [], example: true, updated_at: today
      };
      Object.keys(fields).forEach(function (key) { c[key] = fields[key]; });
      return c;
    }
    function todo(id, fields) {
      var t = {
        id: id, title: "", priority: "medium", status: "open", due: null, contact_id: null, company: null,
        source_thread_url: null, created: isoPlus(-2), completed: null, notes: null, example: true, updated_at: today
      };
      Object.keys(fields).forEach(function (key) { t[key] = fields[key]; });
      return t;
    }
    return {
      contacts: [
        contact("c_0001", {
          name: "Maya Okafor", email: "maya.okafor@example.com", company: "Northwind Labs", role: "Senior Recruiter",
          stage: "response_received", source: "inbound recruiter", last_touch: isoPlus(-1), last_touch_by: "them",
          first_reply: isoPlus(-1), next_action: "Reply to Maya with two times for a call", next_action_date: today,
          history: [{ date: isoPlus(-3), event: "I applied for the Product Manager role" }, { date: isoPlus(-1), event: "Maya asked for my availability next week" }],
          last_message: { date: isoPlus(-1), from: "them", sender: "Maya Okafor", excerpt: "Thanks for applying. I would like to set up a 30 minute intro call. Could you share a few times that work next week?" },
          draft_reply: "Hi Maya,\n\nThank you for getting back to me. I would be glad to talk. I am free [Tuesday 2 pm] or [Thursday 10 am], and I can adjust if another time suits you better.\n\nBest,\n[Your name]"
        }),
        contact("c_0002", {
          name: "Daniel Reyes", email: "daniel.reyes@example.com", company: "Northwind Labs", role: "Product Lead",
          stage: "call_scheduled", source: "referral", last_touch: isoPlus(-2), last_touch_by: "them", first_reply: isoPlus(-6),
          next_action: "Prepare for the call with Daniel", next_action_date: isoPlus(2),
          history: [{ date: isoPlus(-6), event: "Daniel replied to my intro note" }, { date: isoPlus(-2), event: "Daniel accepted the invite for the call" }],
          last_message: { date: isoPlus(-2), from: "them", sender: "Daniel Reyes", excerpt: "Accepted: intro chat. See you then." }
        }),
        contact("c_0003", {
          name: "Priya Shah", email: "priya.shah@example.com", company: "Lakeside Health", role: "Alumna, Strategy Manager",
          stage: "follow_up_needed", source: "cold email", last_touch: isoPlus(-7), last_touch_by: "me",
          next_action: "Follow up with Priya", next_action_date: isoPlus(-3),
          history: [{ date: isoPlus(-7), event: "I asked Priya for 15 minutes to learn about her team" }],
          last_message: { date: isoPlus(-7), from: "me", sender: "Me", excerpt: "I am a second-year student interested in healthcare strategy. Would you have 15 minutes in the next two weeks?" },
          draft_reply: "Hi Priya,\n\nI wanted to follow up on my note from last week. I would still value 15 minutes of your time to hear about your path into strategy at Lakeside. Would any day next week work?\n\nBest,\n[Your name]"
        }),
        contact("c_0004", {
          name: "Tom Becker", email: "tom.becker@example.com", company: "Harbor Capital", role: "Associate",
          stage: "emailed", source: "career fair", last_touch: isoPlus(-1), last_touch_by: "me", first_reply: isoPlus(-5),
          next_action: "Wait for Tom to reply", next_action_date: isoPlus(3),
          history: [{ date: isoPlus(-5), event: "Tom shared what the summer program looks like" }, { date: isoPlus(-1), event: "I sent my resume" }],
          last_message: { date: isoPlus(-1), from: "me", sender: "Me", excerpt: "Thanks again for the overview. My resume is attached as you suggested." }
        }),
        contact("c_0005", {
          name: "Harbor Capital Recruiting", email: "recruiting@example.com", company: "Harbor Capital", role: null, kind: "mailbox",
          stage: "response_received", source: "application", last_touch: isoPlus(-2), last_touch_by: "them", first_reply: isoPlus(-2),
          next_action: "Complete the Harbor Capital online assessment", next_action_date: isoPlus(3),
          history: [{ date: isoPlus(-2), event: "Applied to Summer Associate via the careers site" }],
          last_message: { date: isoPlus(-2), from: "them", sender: "Harbor Capital Recruiting", excerpt: "Thank you for applying. Please complete the online assessment within five days." }
        })
      ],
      todos: [
        todo("t_0001", { title: "Reply to Maya Okafor (Northwind Labs)", priority: "high", due: today, contact_id: "c_0001", company: "Northwind Labs" }),
        todo("t_0002", { title: "Follow up with Priya Shah (Lakeside Health)", priority: "medium", due: isoPlus(-3), contact_id: "c_0003", company: "Lakeside Health" }),
        todo("t_0003", { title: "Complete the Harbor Capital online assessment", priority: "high", due: isoPlus(3), contact_id: "c_0005", company: "Harbor Capital", notes: "Company mail, not a person. The link is in the email." }),
        todo("t_0004", { title: "Update my resume with the fall project", priority: "medium", due: isoPlus(2), source: "dashboard" })
      ],
      other: [
        {
          id: "o_0001", title: "Submit the housing renewal form", priority: "high", status: "open", due: isoPlus(2), sender: "Housing Office",
          category: "housing", source: "email", source_thread_url: null, created: isoPlus(-1), completed: null,
          notes: "The form is linked in the email.", example: true, updated_at: today
        }
      ],
      questions: [
        {
          id: "q_0001", kind: "recruiting_or_not", asked_on: isoPlus(-1), thread_id: null, thread_url: null, sender: "Elena Marsh",
          company: "Brightline", subject: "Great meeting you on Saturday", why: "A personal note from someone not tracked yet, with no recruiting words.",
          answer: null, answered_on: null, status: "open", resolved_on: null, result: null, example: true, updated_at: today
        }
      ]
    };
  }

  store.todayIso = todayIso;
  window.TrackerStore = store;
})();
