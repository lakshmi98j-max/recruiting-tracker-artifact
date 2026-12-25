/* The sync card: starting a sync, choosing where mail comes from, showing
 * progress and what the last run found. Also the rewrite-now action and
 * "Delete my tracker data".
 */
(function () {
  "use strict";

  var store = window.TrackerStore;
  var engine = window.TrackerEngine;
  var KEY_SOURCE = "tracker.sync.source";
  var KEY_DAYS = "tracker.sync.days";

  var el = {};
  var controller = null;
  var working = false;
  var inboxChecked = false; // the desktop inbox is looked at once per visit
  var noConnector = false; // this account has no Gmail connector for the page
  var blocked = false;    // this view cannot sync at all
  var chosen = false;     // has the viewer picked a mail source, now or before
  var available = null;   // what this view can do, once probed
  var lastLoad = null;

  function byId(id) { return document.getElementById(id); }

  function storageGet(key) { try { return window.localStorage.getItem(key); } catch (e) { return null; } }

  function storageSet(key, value) { try { window.localStorage.setItem(key, value); } catch (e) { /* not kept */ } }

  function app() { return window.TrackerApp; }

  function setCard(state, title, detail) {
    el.card.setAttribute("data-state", state);
    el.title.textContent = title;
    el.detail.textContent = detail || "";
  }

  // Where mail comes from: "connector" (the Gmail connector), "file" (the
  // viewer's computer fetches the mail into a file, chosen here) or "desktop"
  // (a session in the Claude desktop app saves it here).
  function source() { return el.sourceDesktop.checked ? "desktop" : (el.sourceFile.checked ? "file" : "connector"); }

  function setSource(name) {
    el.sourceDesktop.checked = name === "desktop";
    el.sourceFile.checked = name === "file";
    el.sourceConnector.checked = name !== "file" && name !== "desktop";
    reflectSource();
  }

  function reflectSource() {
    var from = source();
    el.fileRow.hidden = from !== "file";
    el.desktopRow.hidden = from !== "desktop";
    el.daysLabel.hidden = from !== "connector";
    labelButtons();
  }

  // Nothing of the viewer's own has been read yet.
  function isFirst() {
    return !lastLoad || !!lastLoad.examples || !(lastLoad.meta && lastLoad.meta.last_sync);
  }

  // Before a first sync there is one button, under the choice of how mail is
  // read. After it, the card has Sync and Options.
  function labelButtons() {
    var first = isFirst();
    var from = source();
    el.connect.textContent = from === "file" ? "Choose my mail file" : (from === "desktop" ? "Check for new mail" : "Connect my Gmail");
    el.button.textContent = from === "desktop" ? "Check for new mail" : "Sync";
    el.go.hidden = !first;
    el.button.hidden = first || working;
    el.optionsToggle.hidden = first;
    // Before the first sync there is one path: connect. The mail file is
    // behind a link, for accounts that cannot use connectors.
    el.sourceFieldset.hidden = first;
    el.alt.hidden = !first || noConnector;
    el.alt.textContent = from === "connector" ? "My Claude account cannot use connectors" : "Use the Gmail connector instead";
  }

  // The mailbox the tracker reads, once it is known.
  function accountOf(meta) {
    if (!meta) return "";
    return meta.account || (Array.isArray(meta.my_addresses) && meta.my_addresses[0]) || "";
  }

  function openOptions(open) {
    el.options.hidden = !open;
    el.optionsToggle.setAttribute("aria-expanded", open ? "true" : "false");
  }

  function setWorking(on) {
    working = on;
    el.stop.hidden = !on;
    el.optionsToggle.disabled = on;
    el.connect.disabled = on || blocked;
    labelButtons();
  }

  // ------------------------------------------------------------------
  // The resting state of the card
  // ------------------------------------------------------------------

  function plural(n, word) { return n + " " + word + (n === 1 ? "" : "s"); }

  function formatDay(day) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(day || ""));
    if (!m) return String(day || "");
    return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  }

  // "2:41 AM" for a moment today, "Dec 24, 2:41 AM" for another day.
  function formatMoment(iso) {
    var when = new Date(iso);
    if (isNaN(when.getTime())) return "";
    var time = when.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
    var sameDay = when.toDateString() === new Date().toDateString();
    return sameDay ? time : when.toLocaleDateString(undefined, { month: "short", day: "numeric" }) + ", " + time;
  }

  function restingState(detail) {
    lastLoad = detail || lastLoad || {};
    var meta = lastLoad.meta;
    var state = lastLoad.storeState;
    el.badge.hidden = !lastLoad.examples;
    var account = lastLoad.examples ? "" : accountOf(meta);
    el.account.textContent = account;
    el.account.hidden = !account;
    blocked = false;
    labelButtons();
    el.storeState.textContent = state === "own" ? "Saved in your Claude account" : (state === "unreachable" ? "Saved data not reached" : "Changes to the examples are not saved");
    if (state === "unreachable") {
      setCard("error", "Your saved data could not be reached", "The page loaded, but the stored tracker did not answer in full. Reload the page. Nothing can be saved until it does.");
      setBlocked(true);
      openOptions(false);
      return;
    }
    setBlocked(false);
    if (lastLoad.examples) {
      if (!store.canSave) {
        var why = lastLoad.reason === "outside"
          ? "This page is open outside Claude, so it cannot read mail or save anything. Open your own copy in Claude to use it."
          : "This view cannot save data, so it shows examples only. Open your own copy of the page in Claude to use it with your mail.";
        setCard("examples", "Nothing here is yours: these people are made up", why);
        setBlocked(true);
        openOptions(false);
        return;
      }
      setCard("examples", "Nothing here is yours yet: these people are made up", noConnector
        ? "Your Claude account has no Gmail connector for this page. Your computer can fetch your mail instead, and Claude saves what is new here. The steps are below."
        : "Connect your Gmail and the page replaces them with the people in your own mail. Your mail is read and never changed, and what it finds is saved in your Claude account only.");
      // The choice of how mail is read is on the page from the start.
      chosen = true;
      openOptions(true);
      return;
    }
    if (meta && meta.last_summary) {
      var c = meta.last_summary.counts || {};
      var bits = [];
      if (c.tracked) bits.push(plural(c.tracked, "thread") + " tracked");
      if (c.other) bits.push(plural(c.other, "other todo"));
      if (c.asked) bits.push(plural(c.asked, "question") + " for you");
      if (c.left) bits.push(plural(c.left, "thread") + " still to read");
      var clock = meta.last_summary.at ? new Date(meta.last_summary.at) : null;
      var when = "Last sync " + formatDay(meta.last_summary.date) +
        (clock && !isNaN(clock.getTime()) ? " at " + clock.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }) : "");
      if (meta.last_summary.note) {
        setCard("error", when + " stopped early", meta.last_summary.note + (bits.length ? " Before that: " + bits.join(", ") + "." : ""));
      } else {
        var found = bits.length ? bits.join(", ") + "." : "Nothing new since the sync before.";
        if (account) setCard("ok", "Connected to " + account, when + ": " + found.charAt(0).toLowerCase() + found.slice(1));
        else setCard("ok", when, found);
      }
      renderSummary(meta.last_summary.lists, c, null, meta.last_summary.source, meta.last_summary.fetched);
    } else {
      setCard("ok", "Your mail is not connected yet", source() === "file" ? "Press the button and choose your mail file." : "Connect your Gmail to read your recent mail.");
      el.summary.hidden = true;
    }
    // Until a first sync has worked, the one button lives with the choices.
    if (isFirst()) openOptions(true);
  }

  // ------------------------------------------------------------------
  // What a sync found
  // ------------------------------------------------------------------

  function block(title, rows) {
    if (!rows || !rows.length) return null;
    var wrap = document.createElement("div");
    wrap.className = "sum-block";
    var h = document.createElement("h3");
    h.textContent = title + " (" + rows.length + ")";
    wrap.appendChild(h);
    var ul = document.createElement("ul");
    rows.slice(0, 8).forEach(function (row) {
      var li = document.createElement("li");
      var who = document.createElement("span");
      who.className = "sum-who";
      who.textContent = typeof row === "string" ? row : (row.who || "");
      li.appendChild(who);
      if (row && typeof row === "object" && row.what) {
        var what = document.createElement("span");
        what.className = "sum-what";
        what.textContent = (row.who ? ": " : "") + row.what;
        li.appendChild(what);
      }
      ul.appendChild(li);
    });
    if (rows.length > 8) {
      var more = document.createElement("li");
      more.className = "sum-more";
      more.textContent = "and " + (rows.length - 8) + " more";
      ul.appendChild(more);
    }
    wrap.appendChild(ul);
    return wrap;
  }

  function renderSummary(lists, counts, shape, from, fetched) {
    el.summary.textContent = "";
    lists = lists || {};
    var blocks = [
      block("Who wrote", lists.who_wrote),
      block("Reopened", lists.reopened),
      block("Company mail", lists.company_mail),
      block("Ask me", lists.asks),
      block("Other todos", lists.other),
      block("New people", lists.new_contacts)
    ].filter(Boolean);
    blocks.forEach(function (b) { el.summary.appendChild(b); });
    if (counts) {
      var line = document.createElement("div");
      line.className = "sum-counts";
      var parts = from === "desktop"
        ? [plural(counts.fresh || 0, "thread") + " from your computer", (counts.read || 0) + " read in full", (counts.skipped || 0) + " skipped"]
        : [plural(counts.listed || 0, "thread") + " listed", (counts.fresh || 0) + " new or changed", (counts.read || 0) + " read in full",
          (counts.skipped || 0) + " skipped", plural(counts.claude_calls || 0, "Claude call")];
      if (counts.drafts) parts.push(plural(counts.drafts, from === "desktop" ? "draft" : "follow-up draft"));
      if (counts.left) parts.push(counts.left + " left for the next sync");
      if (fetched && formatMoment(fetched)) parts.push("mail fetched " + formatMoment(fetched));
      line.textContent = parts.join(" · ");
      if (shape && !(counts.listed > 0)) line.textContent += " · mail answer shape: " + shape;
      el.summary.appendChild(line);
    }
    el.summary.hidden = !el.summary.childNodes.length;
  }

  // ------------------------------------------------------------------
  // Running a sync
  // ------------------------------------------------------------------

  function readFile(file) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () {
        try { resolve(JSON.parse(String(reader.result))); }
        catch (e) { reject(new Error("That file is not a mail file: it could not be read as JSON.")); }
      };
      reader.onerror = function () { reject(new Error("The file could not be read.")); };
      reader.readAsText(file);
    });
  }

  function setBlocked(on) {
    blocked = on;
    el.button.disabled = on;
    el.connect.disabled = on;
  }

  function startSync() {
    if (engine.busy || blocked) return;
    // The first time, the viewer chooses where the mail comes from.
    if (!chosen) {
      chosen = true;
      openOptions(true);
      if (available && !available.connector) setSource("desktop");
      setCard("ask", "How should this page read your mail?", "Choose below, then press the button again. You can change this later under Options.");
      el.options.scrollIntoView({ block: "nearest" });
      return;
    }
    var from = source();
    if (from === "desktop") { checkInbox(false); return; }
    var days = parseInt(el.days.value, 10) || 14;
    var filePromise = Promise.resolve(null);
    var fileMade = null; // when the chosen mail file was fetched
    if (from === "file") {
      var file = el.file.files && el.file.files[0];
      if (!file) {
        // One press opens the file chooser; choosing a file starts the sync.
        el.file.click();
        return;
      }
      filePromise = readFile(file).then(function (payload) {
        fileMade = payload && payload.generated_at ? Date.parse(payload.generated_at) : null;
        return payload;
      });
    }
    storageSet(KEY_SOURCE, from);
    storageSet(KEY_DAYS, String(days));
    controller = new AbortController();
    setWorking(true);
    openOptions(false);
    el.summary.hidden = true;
    setCard("working", "Syncing", "Getting ready");
    filePromise.then(function (payload) {
      return engine.sync({
        source: from,
        file: payload,
        days: days,
        signal: controller.signal,
        onProgress: function (text) { setCard("working", "Syncing", text); }
      });
    }).then(function (result) {
      setWorking(false);
      if (from === "file") el.file.value = "";
      return app().reload().then(function () {
        renderSummary(result.lists, result.counts, result.shape, from, result.fetched);
        if (result.counts.listed === 0) {
          setCard("ok", "No mail found", from === "file" ? "The mail file held no threads." : "Gmail returned no threads for that period. If that is wrong, the details below show what came back.");
        } else if (from === "file" && fileMade && Date.now() - fileMade > 36 * 3600 * 1000) {
          // An old file is read all the same, and the viewer is told.
          setCard("ask", "That mail file is from " + new Date(fileMade).toLocaleDateString(undefined, { month: "short", day: "numeric" }),
            "It was read, but newer mail is not in it. Your computer makes a fresh file each morning while it is on. To make one now, double-click \"Fetch mail now\" in your RecruitingTracker folder, then press Sync again.");
        }
      });
    }).catch(function (err) {
      setWorking(false);
      if (from === "file") el.file.value = "";
      var partial = err && err.partial;
      var message = err && err.message ? err.message : String(err);
      return app().reload().then(function () {
        setCard(err && err.code === "cancelled" ? "ok" : "error", err && err.code === "cancelled" ? "Sync stopped" : "The sync did not finish", message);
        if (partial && partial.lists) renderSummary(partial.lists, partial.counts, partial.shape);
      });
    });
  }

  // Mail saved by a sync in the Claude desktop app is applied here. It is
  // checked once when the page opens, and again when the viewer asks.
  function checkInbox(auto) {
    if (engine.busy || blocked) return Promise.resolve();
    if (!auto) {
      setWorking(true);
      el.summary.hidden = true;
      setCard("working", "Checking", "Looking for mail saved by your computer");
    }
    return engine.applyInbox({
      onProgress: function (text) {
        if (!working) setWorking(true);
        setCard("working", "Updating", text);
      }
    }).then(function (result) {
      setWorking(false);
      if (result.empty) {
        if (auto) return null;
        restingState(lastLoad);
        if (result.waiting) setCard("ask", "A sync is still arriving", "Part of a sync from your computer is here and the rest is on its way. Wait a moment and press the button again.");
        else setCard("ask", "Nothing new from your computer", "Open a Claude session in your RecruitingTracker folder, type /sync and allow the one save. Then press the button again.");
        if (isFirst()) openOptions(true);
        return null;
      }
      chosen = true;
      storageSet(KEY_SOURCE, "desktop");
      setSource("desktop");
      openOptions(false);
      return app().reload().then(function () { renderSummary(result.lists, result.counts, null, "desktop", result.fetched); });
    }).catch(function (err) {
      setWorking(false);
      var message = err && err.message ? err.message : String(err);
      return app().reload().then(function () { setCard("error", "The new mail was not applied", message); });
    });
  }

  function stopSync() {
    if (controller) controller.abort();
    setCard("working", "Stopping", "Saving what was finished");
  }

  // A rewrite request is fulfilled straight away.
  function onRewrite(event) {
    var id = event.detail && event.detail.id;
    if (!id) return;
    engine.redraft(id).then(function () {
      return app().reload().then(function () { app().toast("The draft is rewritten."); });
    }).catch(function (err) {
      app().toast((err && err.message ? err.message : String(err)) + " The request is kept and your next sync will try again.", true);
    });
  }

  // ------------------------------------------------------------------
  // Delete my tracker data
  // ------------------------------------------------------------------

  function deleteEverything() {
    el.deleteYes.disabled = true;
    store.deleteAll().then(function () {
      el.deleteConfirm.hidden = true;
      el.deleteYes.disabled = false;
      return app().reload();
    }).then(function () {
      app().toast("Everything saved here is deleted.");
    }).catch(function (err) {
      el.deleteYes.disabled = false;
      app().toast(err && err.message ? err.message : String(err), true);
    });
  }

  // ------------------------------------------------------------------
  // Startup
  // ------------------------------------------------------------------

  function init() {
    el.card = byId("sync-card");
    el.title = byId("sync-title");
    el.detail = byId("sync-detail");
    el.button = byId("sync-button");
    el.connect = byId("sync-connect");
    el.alt = byId("sync-alt");
    el.sourceFieldset = byId("sync-source");
    el.go = byId("sync-go");
    el.account = byId("account");
    el.stop = byId("sync-stop");
    el.options = byId("sync-options");
    el.optionsToggle = byId("sync-options-toggle");
    el.sourceConnector = byId("source-connector");
    el.sourceFile = byId("source-file");
    el.sourceDesktop = byId("source-desktop");
    el.desktopRow = byId("sync-desktop-row");
    el.connectorNote = byId("source-connector-note");
    el.days = byId("sync-days");
    el.daysLabel = byId("sync-days-row");
    el.info = byId("days-info");
    el.infoBtn = byId("days-info-btn");
    el.fileRow = byId("sync-file-row");
    el.file = byId("sync-file");
    el.summary = byId("sync-summary");
    el.storeState = byId("store-state");
    el.badge = byId("sync-badge");
    el.deleteData = byId("delete-data");
    el.deleteConfirm = byId("delete-confirm");
    el.deleteYes = byId("delete-yes");
    el.deleteNo = byId("delete-no");

    var savedSource = storageGet(KEY_SOURCE);
    var savedDays = storageGet(KEY_DAYS);
    if (savedSource === "file" || savedSource === "connector" || savedSource === "desktop") { chosen = true; setSource(savedSource); }
    if (savedDays && /^(3|7|14|30)$/.test(savedDays)) el.days.value = savedDays;
    reflectSource();

    el.button.addEventListener("click", startSync);
    el.connect.addEventListener("click", startSync);
    el.alt.addEventListener("click", function () {
      chosen = true;
      setSource(source() === "connector" ? "desktop" : "connector");
    });
    // Choosing a mail file starts the sync: no second button to press.
    el.file.addEventListener("change", function () {
      if (!el.file.files || !el.file.files[0]) return;
      if (engine.busy || blocked) { el.file.value = ""; return; }
      startSync();
    });
    byId("sync-use-file").addEventListener("click", function () { chosen = true; setSource("file"); });
    byId("sync-use-desktop").addEventListener("click", function () { chosen = true; setSource("desktop"); });
    el.sourceDesktop.addEventListener("change", function () { chosen = true; reflectSource(); });
    el.stop.addEventListener("click", stopSync);
    el.optionsToggle.addEventListener("click", function () { openOptions(el.options.hidden); });
    el.sourceConnector.addEventListener("change", function () { chosen = true; reflectSource(); });
    el.sourceFile.addEventListener("change", function () { chosen = true; reflectSource(); });
    el.options.addEventListener("submit", function (event) { event.preventDefault(); });
    // The explanation shows on hover and on keyboard focus; a click or tap
    // pins it open, for screens with no hover.
    function closeInfo() {
      el.info.classList.remove("open");
      el.infoBtn.setAttribute("aria-expanded", "false");
      // Focus alone would keep it showing.
      if (document.activeElement === el.infoBtn) el.infoBtn.blur();
    }
    el.infoBtn.addEventListener("click", function () {
      if (el.info.classList.contains("open")) { closeInfo(); return; }
      el.info.classList.add("open");
      el.infoBtn.setAttribute("aria-expanded", "true");
    });
    document.addEventListener("click", function (event) {
      if (!el.info.contains(event.target)) closeInfo();
    });
    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape") closeInfo();
    });
    el.deleteData.addEventListener("click", function () { el.deleteConfirm.hidden = false; });
    el.deleteNo.addEventListener("click", function () { el.deleteConfirm.hidden = true; });
    el.deleteYes.addEventListener("click", deleteEverything);

    document.addEventListener("tracker:loaded", function (event) {
      var detail = event.detail || {};
      // A source used on another device is remembered with the data.
      if (!chosen && detail.meta && (detail.meta.source === "file" || detail.meta.source === "connector" || detail.meta.source === "desktop")) {
        chosen = true;
        setSource(detail.meta.source);
        if (detail.meta.days && /^(3|7|14|30)$/.test(String(detail.meta.days))) el.days.value = String(detail.meta.days);
      }
      el.deleteData.hidden = detail.storeState !== "own";
      if (!working) restingState(detail);
      // Once per visit: pick up anything a desktop sync saved since last time.
      if (!inboxChecked && store.canSave && detail.storeState !== "unreachable") {
        inboxChecked = true;
        checkInbox(true);
      }
    });
    document.addEventListener("tracker:rewrite", onRewrite);
    // The data may have loaded before this script was ready to hear about it.
    if (app() && app().loaded) document.dispatchEvent(new CustomEvent("tracker:loaded", { detail: app().loaded }));

    // What this view offers, asked without prompting the viewer for anything.
    engine.probe().then(function (found) {
      available = found;
      if (found.inside && !found.connector) {
        noConnector = true;
        el.sourceConnector.disabled = true;
        el.connectorNote.textContent = "Not available here: your Claude account has no Gmail connector for this page. Use a mail file from your computer, or add the Gmail connector in Claude's settings and reload.";
        if (source() === "connector") setSource("desktop");
        if (!working && lastLoad) restingState(lastLoad);
      }
    });

    // Keep the open section and person across a new version of the page.
    var hot = window.claude && window.claude.hot;
    if (hot && typeof hot.snapshot === "function") {
      try { hot.snapshot(function () { return app().snapshot(); }); } catch (e) { /* optional */ }
    }
    if (hot && typeof hot.ready === "function") {
      try {
        hot.ready(function (saved) {
          document.addEventListener("tracker:loaded", function restoreOnce() {
            document.removeEventListener("tracker:loaded", restoreOnce);
            app().restore(saved);
          });
        });
      } catch (e) { /* optional */ }
    }
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
