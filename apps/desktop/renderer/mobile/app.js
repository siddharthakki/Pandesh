/*
 * Pandesh Mobile: the phone app. Plain JavaScript, no build step, no third-party code, served by the Pandesh desktop
 * host. Talks only to the server it came from. Nothing about the conversation is stored on the phone: the service
 * worker caches the app's own files, and localStorage keeps one preference (read replies aloud).
 */
(function () {
  'use strict';

  var L = window.PandeshMobileLib;
  var $ = function (id) { return document.getElementById(id); };

  /** Element builder: text always goes in as text nodes, never as HTML. */
  function h(tag, props) {
    var e = document.createElement(tag);
    if (props) {
      Object.keys(props).forEach(function (k) {
        var v = props[k];
        if (v == null || v === false) return;
        if (k === 'class') e.className = v;
        else if (k === 'text') e.textContent = v;
        else if (k.slice(0, 2) === 'on') e.addEventListener(k.slice(2), v);
        else e.setAttribute(k, v === true ? '' : String(v));
      });
    }
    for (var i = 2; i < arguments.length; i += 1) {
      var kid = arguments[i];
      if (kid == null || kid === false) continue;
      if (Array.isArray(kid)) kid.forEach(function (k) { if (k != null && k !== false) e.append(k); });
      else e.append(kid);
    }
    return e;
  }

  var SVG_NS = 'http://www.w3.org/2000/svg';
  var ICONS = {
    speaker: ['M11 5L6 9H3v6h3l5 4V5z', 'M15.5 8.5a5 5 0 0 1 0 7', 'M18.5 5.5a9 9 0 0 1 0 13'],
    stop: ['M7 7h10v10H7z'],
    copy: ['M9 9h11v11H9z', 'M5 15H4V4h11v1'],
    download: ['M12 4v11', 'M7 11l5 5 5-5', 'M5 20h14'],
    close: ['M6 6l12 12', 'M18 6L6 18'],
  };
  function icon(name) {
    var svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    (ICONS[name] || []).forEach(function (d) {
      var p = document.createElementNS(SVG_NS, 'path');
      p.setAttribute('d', d);
      svg.appendChild(p);
    });
    return svg;
  }

  // ------------------------------------------------------------------------------------------------------------
  // State

  var STALE_MS = 45000; // the PC sends a ping every 15 s; silence this long means the connection is gone
  var BACKOFF_MS = [1000, 2000, 4000, 8000, 15000];
  var ROUTED = {
    stopped: 'Stop requested.',
    queued: 'Queued behind the running task. It starts when that one finishes.',
    duplicate: 'Already running or queued, so it was not started twice.',
    steered: 'Added to the running task.',
    side_question: 'Answering alongside the running task.',
    corrected_queued: 'Corrected: your queued request now says this.',
    corrected_restarted: 'Corrected: it restarted with your correction.',
    corrected_steered: 'Corrected: the running task has your correction.',
    card_declined: 'Declined. That step is not done.',
    card_waits: 'One step waits for you: press the button on its card to allow it.',
  };

  var S = {
    phase: 'boot', // boot | pairing | connecting | live | reconnecting | offline
    everLive: false,
    device: null,
    secure: location.protocol === 'https:',
    st: null,
    conversationId: null,
    messages: [],
    receipts: null,
    outbox: [],
    streams: new Map(),
    lateAttempts: new Set(),
    voiceAttempts: new Set(),
    tab: 'chat',
    lastEventAt: 0,
    retry: 0,
    nextRetryAt: 0,
    justConnected: false,
    runningSince: 0,
    deciding: false,
    speaking: false,
    reviewTurn: null,
    readAloud: prefGet('readAloud', 'voice'),
    tasksNeedYou: 0,
    // Chats: what was typed and not sent stays with the chat it was typed in; chatsSupported says whether
    // the PC knows the chat addresses (an older PC leaves the title without a button).
    chatTitle: null,
    chatCurrentId: null,
    chatsSupported: null,
    drafts: new Map(), // chat -> { text, files }
    opening: null,
  };

  function prefGet(key, fallback) {
    try { var v = localStorage.getItem('pandesh.' + key); return v == null ? fallback : v; } catch (e) { return fallback; }
  }
  function prefSet(key, value) {
    try { localStorage.setItem('pandesh.' + key, value); } catch (e) { /* private mode */ }
  }
  try { localStorage.removeItem('kkd_mobile_token'); localStorage.removeItem('kkd_mobile_pin'); } catch (e) { /* ignore */ }

  // ------------------------------------------------------------------------------------------------------------
  // Network

  function api(path, opts) {
    opts = opts || {};
    var ctl = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctl) ctl.abort(); }, opts.timeout || 15000);
    var init = { method: opts.method || 'GET', headers: Object.assign({}, opts.headers || {}), credentials: 'same-origin', cache: 'no-store' };
    if (ctl) init.signal = ctl.signal;
    if (opts.json !== undefined) { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(opts.json); }
    else if (opts.body !== undefined) { init.headers['Content-Type'] = opts.type; init.body = opts.body; }
    return fetch(path, init).then(function (res) {
      var ct = res.headers.get('content-type') || '';
      var parse = ct.indexOf('application/json') >= 0 ? res.json().catch(function () { return null; }) : Promise.resolve(null);
      return parse.then(function (data) { return { ok: res.ok, status: res.status, data: data }; });
    }).finally(function () { clearTimeout(timer); });
  }

  function newId() {
    var bytes = new Uint8Array(12);
    crypto.getRandomValues(bytes);
    return Array.prototype.map.call(bytes, function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
  }

  // ------------------------------------------------------------------------------------------------------------
  // Connection: pairing check, live stream, reconnect with backoff, resync after every reconnect.

  var es = null;
  var staleTimer = 0;
  var retryTimer = 0;
  var countdownTimer = 0;

  function setPhase(phase) {
    S.phase = phase;
    if (phase === 'live') S.everLive = true;
    $('app').setAttribute('data-phase', phase);
    renderChrome();
    renderChatHead();
  }

  function takeCodeFromUrl() {
    var params = new URLSearchParams(location.search);
    if (!params.has('pair')) return '';
    var code = (params.get('pair') || '').trim();
    // The code is not kept in history, bookmarks or an installed app's start address.
    try { history.replaceState(null, '', location.pathname); } catch (e) { /* ignore */ }
    return code;
  }

  function boot() {
    var code = takeCodeFromUrl();
    if (code) {
      $('pair-code').value = L.formatCodeInput(code);
      S.pendingCode = code;
    }
    api('/api/session', { timeout: 8000 }).then(function (r) {
      if (r.status === 401) {
        showPair();
        return;
      }
      S.pendingCode = '';
      if (!r.ok) { goOffline(); return; }
      S.device = (r.data && r.data.device) || null;
      S.secure = Boolean(r.data && r.data.secure) || S.secure;
      setPhase('connecting');
      connect();
      renewAlerts();
    }).catch(function () { goOffline(); });
  }

  function connect() {
    closeStream();
    clearTimeout(retryTimer);
    if (S.phase !== 'live' && S.phase !== 'offline') setPhase(S.retry > 0 ? 'reconnecting' : 'connecting');
    try {
      es = new EventSource('/api/events');
    } catch (e) {
      scheduleRetry();
      return;
    }
    es.addEventListener('hello', function (e) {
      touch();
      S.retry = 0;
      var d = parse(e.data);
      if (d) {
        if (d.device) S.device = d.device;
        if (d.secure) S.secure = true;
      }
      takeShared(); takeGo();
      S.justConnected = true;
      // Words streamed while the phone was away are missing from any reply in progress: drop it and let the
      // conversation (reloaded now) and the next tokens tell the story.
      S.streams.clear();
      setPhase('live');
      resync();
    });
    es.addEventListener('state', function (e) { touch(); var d = parse(e.data); if (d) applyState(d); });
    es.addEventListener('ping', touch);
    es.addEventListener('token', function (e) { touch(); var d = parse(e.data); if (d) onToken(d); });
    es.addEventListener('activity', function (e) { touch(); var d = parse(e.data); if (d) onActivity(d); });
    es.onerror = function () {
      if (!es) return;
      closeStream();
      scheduleRetry();
    };
    armStale();
  }

  function closeStream() {
    if (es) {
      es.onerror = null;
      try { es.close(); } catch (e) { /* ignore */ }
      es = null;
    }
    clearTimeout(staleTimer);
  }

  function parse(text) {
    try { return JSON.parse(text); } catch (e) { return null; }
  }

  function touch() {
    S.lastEventAt = Date.now();
    armStale();
    renderSheetConnection();
  }

  function armStale() {
    clearTimeout(staleTimer);
    staleTimer = setTimeout(function () {
      if (S.phase === 'pairing') return;
      closeStream();
      scheduleRetry(true);
    }, STALE_MS);
  }

  function scheduleRetry(now) {
    clearTimeout(retryTimer);
    if (S.phase === 'pairing') return;
    if (S.phase === 'live' || S.phase === 'connecting' || S.phase === 'boot') setPhase('reconnecting');
    var delay = now ? 0 : BACKOFF_MS[Math.min(S.retry, BACKOFF_MS.length - 1)];
    S.retry += 1;
    S.nextRetryAt = Date.now() + delay;
    retryTimer = setTimeout(checkAndReconnect, delay);
    renderChrome();
  }

  function checkAndReconnect() {
    api('/api/session', { timeout: 8000 }).then(function (r) {
      if (r.status === 401) { lostPairing(); return; }
      if (r.ok) {
        if (r.data && r.data.device) S.device = r.data.device;
        if (r.data && r.data.secure) S.secure = true;
        connect();
        return;
      }
      afterFailedCheck();
    }).catch(afterFailedCheck);
  }

  function afterFailedCheck() {
    if (S.retry >= 3 && S.phase !== 'offline') setPhase('offline');
    scheduleRetry();
  }

  function goOffline() {
    setPhase('offline');
    scheduleRetry();
  }

  function retryNow() {
    S.retry = 0;
    closeStream();
    scheduleRetry(true);
  }

  /** The phone woke up, came back online or showed the page again: the old connection may be silently dead. */
  function wake() {
    if (S.phase === 'pairing' || S.phase === 'boot') return;
    var stale = Date.now() - S.lastEventAt > 20000;
    if (!es || es.readyState !== 1 || stale) {
      closeStream();
      S.retry = 0;
      scheduleRetry(true);
    } else {
      resync();
    }
  }

  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') wake(); });
  window.addEventListener('online', wake);
  window.addEventListener('pageshow', function (e) { if (e.persisted) wake(); });
  document.addEventListener('resume', wake);
  window.addEventListener('offline', function () {
    if (S.phase === 'pairing') return;
    closeStream();
    setPhase(S.everLive ? 'reconnecting' : 'offline');
    scheduleRetry();
  });

  var resyncing = null;
  function resync() {
    if (!resyncing) {
      resyncing = Promise.all([loadMessages(), loadState(), fetchChats()]).finally(function () { resyncing = null; });
    }
    return resyncing;
  }

  function loadState() {
    return api('/api/state').then(function (r) {
      if (r.status === 401) { lostPairing(); return; }
      if (r.ok && r.data) applyState(r.data);
    }).catch(function () { /* the stream reconnect handles it */ });
  }

  var messagesTimer = 0;
  function refreshMessagesSoon(ms) {
    clearTimeout(messagesTimer);
    messagesTimer = setTimeout(loadMessages, ms == null ? 250 : ms);
  }

  function loadMessages() {
    return api('/api/messages').then(function (r) {
      if (r.status === 401) { lostPairing(); return; }
      if (!r.ok || !r.data) return;
      var conversationChanged = (r.data.conversationId || null) !== S.conversationId;
      // The chat changed on the PC (a tap on the list, a new chat, or the PC itself): what was typed and not
      // sent stays with the chat it was typed in, and the title on top follows the PC.
      if (conversationChanged) { if (!S.conversationId && !S.opening) adoptNewChat(r.data.conversationId); else switchDrafts(r.data.conversationId || null); loadChatTitle(); scheduleLive(); }
      S.conversationId = r.data.conversationId || null;
      S.messages = Array.isArray(r.data.messages) ? r.data.messages : [];
      // The receipts belong to the conversation on the PC: a different one starts with a clean page until the refetch lands.
      if (conversationChanged) { S.receipts = null; receiptEls.clear(); S.confirmingUndoId = null; }
      reconcileOutbox();
      pruneStreams();
      renderMessages(conversationChanged);
      loadReceipts();
    }).catch(function () { /* retried on the next event or reconnect */ });
  }

  // ------------------------------------------------------------------------------------------------------------
  // Live updates

  // A new build on the PC brings a new page. An app that stayed open meanwhile loads it as soon as nothing would be lost:
  // no text in the box, no recording, no work running, nothing waiting for an answer.
  var shell = null;
  function updateWhenIdle(st) {
    if (typeof st.shell !== 'string' || !st.shell) return;
    if (shell === null) { shell = st.shell; return; }
    if (st.shell === shell || st.running || st.decision || input.value.trim() || S.drafts.size || S.outbox.length || !$('voice-line').hidden || !$('sheet').hidden || fileViewer || chatList || S.opening || liveOn()) return;
    shell = st.shell;
    location.reload();
  }

  function applyState(st) {
    var prev = S.st;
    S.st = st;
    renderInternet(st.internetOn);
    updateWhenIdle(st);
    if (st.running) {
      if (S.justConnected && st.attemptId) S.lateAttempts.add(st.attemptId);
      if (!prev || !prev.running || prev.attemptId !== st.attemptId) S.runningSince = S.justConnected ? 0 : Date.now();
      // An approval resumes work under a new attempt id: a voice turn stays a voice turn.
      if (prev && prev.attemptId && st.attemptId && prev.attemptId !== st.attemptId && S.voiceAttempts.has(prev.attemptId)) S.voiceAttempts.add(st.attemptId);
    } else {
      S.runningSince = 0;
      // Nothing runs on the PC: no reply is still being written, even if its end was missed.
      S.streams.forEach(function (s) { if (!s.done) { s.done = true; s.doneAt = Date.now(); } });
      scheduleLive();
    }
    S.justConnected = false;
    if ((st.conversationId || null) !== S.conversationId) refreshMessagesSoon(60);
    else if (prev && prev.running && !st.running) refreshMessagesSoon(200);
    Talk.card(Boolean(st.decision));
    if (prev && prev.running && !st.running) Talk.turnOver();
    renderDecision();
    renderStatus();
    renderPlan();
    renderChrome();
    renderPcAssistant();
    renderChatHead();
  }

  function onToken(d) {
    if (!d.attemptId || typeof d.text !== 'string' || !d.text) return;
    var s = S.streams.get(d.attemptId);
    if (!s) {
      s = { text: '', done: false, doneAt: 0, late: S.lateAttempts.has(d.attemptId), knownIds: knownAssistantIds(), conv: d.conversationId || S.conversationId };
      S.streams.set(d.attemptId, s);
    }
    s.text += d.text;
    // A token means the reply is still being written, whatever an earlier (stale) state said.
    s.done = false;
    scheduleLive();
  }

  function onActivity(e) {
    if (e.kind === 'result' || e.kind === 'cancelled' || e.kind === 'error') {
      var s = e.attemptId ? S.streams.get(e.attemptId) : null;
      if (s) { s.done = true; s.doneAt = Date.now(); }
      if (liveOn()) {
        if (e.kind === 'result') liveAnswer(typeof e.text === 'string' ? e.text : '');
        else { liveSay(e.kind === 'cancelled' ? 'Stopped.' : 'That did not work. It is written in the chat.'); Talk.failed(); }
      } else if (e.kind === 'result' && typeof e.text === 'string' && e.text.trim()) maybeSpeak(e.attemptId, e.text);
      refreshMessagesSoon(150);
      scheduleLive();
    } else if (e.kind === 'conversation_message') {
      refreshMessagesSoon(150);
    }
  }

  function knownAssistantIds() {
    var ids = new Set();
    S.messages.forEach(function (m) { if (m && m.role === 'assistant') ids.add(m.id); });
    return ids;
  }

  /** A finished stream gives way once its reply is in the conversation (or after a while, whatever happened). */
  function pruneStreams() {
    S.streams.forEach(function (s, id) {
      if (!s.done) return;
      var arrived = S.messages.some(function (m) { return m && m.role === 'assistant' && !s.knownIds.has(m.id); });
      if (arrived || Date.now() - s.doneAt > 15000) S.streams.delete(id);
    });
  }

  // ------------------------------------------------------------------------------------------------------------
  // Conversation rendering

  var msgEls = new Map();
  var receiptEls = new Map();
  var focusConfirm = false;
  // The confirm button that must take focus once its block is back in the page: a detached element ignores
  // .focus(), so the Undo tap hands the button over here and the insertion below focuses it (mission step 6).
  var pendingFocus = null;
  function focusPending() {
    if (!pendingFocus) return;
    var el = pendingFocus;
    pendingFocus = null;
    el.focus();
  }
  var transcript = $('transcript');
  var pinned = true;

  transcript.addEventListener('scroll', function () {
    pinned = transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < 120;
    if (pinned) $('jump').hidden = true;
  }, { passive: true });

  function stickToBottom(force) {
    if (force || pinned) {
      $('jump').hidden = true;
      requestAnimationFrame(function () { transcript.scrollTop = transcript.scrollHeight; });
    } else if (S.tab === 'chat') {
      $('jump').hidden = false;
    }
  }

  $('jump').addEventListener('click', function () { pinned = true; stickToBottom(true); });

  function isMarker(text) {
    return /^\s*\[(?:earlier message )?truncated\]\s*$/i.test(String(text || ''));
  }

  function renderMessages(reset) {
    var list = $('messages');
    if (reset) { list.replaceChildren(); msgEls.clear(); receiptEls.clear(); }
    var seen = new Set();
    var prev = null;
    S.messages.forEach(function (m) {
      if (!m || !m.id || (m.role !== 'user' && m.role !== 'assistant') || isMarker(m.content)) return;
      seen.add(m.id);
      var rec = msgEls.get(m.id);
      var key = m.content + (m.choices ? '\n>> ' + m.choices.join(' | ') : '');
      if (!rec || rec.content !== key) {
        var fresh = messageEl(m);
        if (rec) rec.el.replaceWith(fresh);
        rec = { el: fresh, content: key };
        msgEls.set(m.id, rec);
      }
      var expected = prev ? prev.nextSibling : list.firstChild;
      if (rec.el !== expected) list.insertBefore(rec.el, expected);
      prev = rec.el;
      // The files an answer changed sit right under it, as their own block.
      var rel = placeReceipt(m, rec.el);
      if (rel) prev = rel;
    });
    msgEls.forEach(function (rec, id) { if (!seen.has(id)) { rec.el.remove(); var rel = receiptEls.get(id); if (rel) rel.remove(); receiptEls.delete(id); msgEls.delete(id); } });
    renderOutbox();
    renderLive();
    updateHero();
    stickToBottom(reset);
  }

  // ------------------------------------------------------------------------------------------------------------
  // The files an answer changed, and the Undo the PC can still do. The PC lists them at
  // GET /api/receipts, scoped to the conversation it is showing; a block sits under the answer that made them,
  // with the file's own name, a plain-words change, and the Undo the PC can still do. Every tap, fetch and
  // re-render goes through this section's state, so reconnects, new messages and a fresh page bring the same
  // blocks back. An older PC (or an answer that changed no files) leaves the page exactly as it was.

  var CHANGE_WORDS = { created: 'New', changed: 'Changed', moved: 'Moved' };
  var receiptOpen = new Map();   // messageId -> the person opened its file list
  var undoState = new Map();     // undoId -> { stage: 'confirm' | 'sending' | 'result', message }
  var undoSaid = new Map();      // answer and row -> what the PC said: once a change is taken back the PC offers no undo id for it any more

  function receiptFor(messageId) {
    if (!S.receipts || !Array.isArray(S.receipts) || !messageId) return null;
    for (var i = 0; i < S.receipts.length; i += 1) {
      var r = S.receipts[i];
      if (r && r.messageId === messageId && Array.isArray(r.files)) return r;
    }
    return null;
  }

  function loadReceipts() {
    return api('/api/receipts').then(function (r) {
      // An older PC, or a quiet moment: the page simply shows no file changes, without an error.
      if (!r.ok || !r.data || !Array.isArray(r.data.receipts)) { S.receipts = null; syncReceipts(); return; }
      S.receipts = r.data.receipts;
      syncReceipts();
    }).catch(function () { /* whatever is on the page stays until the next fetch */ });
  }

  /** Places each answer's receipt block right under it, and removes the ones that no longer belong. */
  function syncReceipts() {
    S.messages.forEach(function (m) {
      if (!m || !m.id) return;
      var rec = msgEls.get(m.id);
      if (rec) placeReceipt(m, rec.el);
    });
    receiptEls.forEach(function (el, id) { if (!msgEls.has(id)) { el.remove(); receiptEls.delete(id); } });
  }

  /** The receipt block of one answer, right below it; removed when the answer no longer has one. */
  function placeReceipt(m, afterEl) {
    var relEl = receiptEls.get(m.id);
    var rc = m.role === 'assistant' ? receiptFor(m.id) : null;
    var files = rc ? (rc.files || []).filter(function (f) { return f && typeof f.name === 'string' && f.name; }) : [];
    if (!rc || !files.length) {
      if (relEl) { relEl.remove(); receiptEls.delete(m.id); }
      return null;
    }
    if (!relEl) {
      relEl = h('div', { class: 'receipt', role: 'group', 'aria-label': 'Files this answer changed' });
      receiptEls.set(m.id, relEl);
    }
    renderReceiptBlock(relEl, rc, files);
    if (afterEl.nextSibling !== relEl && afterEl.parentNode) afterEl.parentNode.insertBefore(relEl, afterEl.nextSibling);
    focusPending();
    return relEl;
  }

  function renderReceiptBlock(el, rc, files) {
    el.replaceChildren();
    var open = receiptOpen.has(rc.messageId);
    var summary = h('button', { type: 'button', class: 'receipt-summary', 'aria-expanded': open ? 'true' : 'false' });
    summary.append(h('span', { class: 'receipt-count', text: files.length === 1 ? '1 file changed' : files.length + ' files changed' }));
    var listEl = h('ul', { class: 'receipt-files' });
    if (!open) listEl.hidden = true;
    summary.addEventListener('click', function () {
      var nowOpen = listEl.hidden;
      listEl.hidden = !nowOpen;
      summary.setAttribute('aria-expanded', nowOpen ? 'true' : 'false');
      if (nowOpen) receiptOpen.set(rc.messageId, true); else receiptOpen.delete(rc.messageId);
    });
    files.forEach(function (f, i) { listEl.append(receiptFileRow(rc, f, i, rc.attemptId + '#' + i)); });
    el.append(summary, listEl);
  }

  function receiptFileRow(rc, f, index, row) {
    var li = h('li', { class: 'receipt-file' });
    // The name is a button: a tap opens the file in its own view over the page (see openFileViewer below).
    li.append(h('button', {
      type: 'button', class: 'receipt-name receipt-open', text: f.name,
      'aria-haspopup': 'dialog',
      'aria-label': 'Open ' + f.name,
      'data-file': row,
      onclick: function () { openFileViewer(rc, f, index); },
    }));
    li.append(h('span', { class: 'receipt-change', 'data-change': String(f.change || ''), text: CHANGE_WORDS[f.change] || 'Changed' }));
    var slot = h('span', { class: 'receipt-slot' });
    renderUndoSlot(slot, rc, f, row);
    li.append(slot);
    return li;
  }

  /** The Undo of one file: a plain button, then the in-page question, then the PC's own answer in its place. */
  function renderUndoSlot(slot, rc, f, row) {
    var undoId = typeof f.undoId === 'string' && f.undoId ? f.undoId : null;
    if (!undoId) {
      if (undoSaid.has(row)) slot.append(h('span', { class: 'receipt-result', text: undoSaid.get(row) }));
      return;
    }
    var st = undoState.get(undoId);
    if (st && st.stage === 'result') {
      slot.append(h('span', { class: 'receipt-result', role: 'status', text: st.message || '' }));
      return;
    }
    if (st && st.stage === 'sending') {
      slot.append(h('button', { type: 'button', class: 'receipt-undo', disabled: true, text: 'Undo…', 'aria-label': 'Undoing the change to ' + f.name }));
      return;
    }
    if (st && st.stage === 'confirm') {
      var yes = h('button', { type: 'button', class: 'receipt-confirm-yes', text: 'Take back', onclick: function () { startUndo(rc, f, undoId, row); } });
      var no = h('button', { type: 'button', class: 'receipt-confirm-no', text: 'Keep it', onclick: function () { if (undoState.get(undoId) === st) { undoState.delete(undoId); rerenderReceipt(rc.messageId); } } });
      var box = h('div', { class: 'receipt-confirm', role: 'group', 'aria-label': 'Take back the change to ' + f.name + '?' },
        h('span', { class: 'receipt-confirm-q', text: 'Take back the change to ' + f.name + '?' }), yes, no);
      slot.append(box);
      // Focus lands after the block is inserted (focusPending): this row is built while still detached.
      if (focusConfirm) { focusConfirm = false; pendingFocus = yes; }
      return;
    }
    slot.append(h('button', {
      type: 'button', class: 'receipt-undo', text: 'Undo',
      'aria-label': 'Undo the change to ' + f.name,
      onclick: function () {
        if (undoState.has(undoId)) return; // already asking, running or answered: a second tap does nothing
        undoState.set(undoId, { stage: 'confirm' });
        focusConfirm = true;
        rerenderReceipt(rc.messageId);
      },
    }));
  }

  function rerenderReceipt(messageId) {
    var receipt = receiptFor(messageId);
    if (!receipt) return;
    var files = (receipt.files || []).filter(function (f) { return f && typeof f.name === 'string' && f.name; });
    if (!files.length) return;
    var old = receiptEls.get(messageId);
    if (!old) return;
    var el = h('div', { class: 'receipt', role: 'group', 'aria-label': 'Files this answer changed' });
    receiptEls.set(messageId, el);
    renderReceiptBlock(el, receipt, files);
    if (old.parentNode) old.replaceWith(el);
    focusPending();
  }

  function startUndo(rc, f, undoId, row) {
    var st = undoState.get(undoId);
    if (!st || st.stage !== 'confirm') return; // one undo at a time, and never twice
    st.stage = 'sending';
    rerenderReceipt(rc.messageId);
    api('/api/undo', { method: 'POST', json: { attemptId: rc.attemptId, undoId: undoId } }).then(function (r) {
      var message = r && r.ok && r.data && typeof r.data.message === 'string' && r.data.message
        ? r.data.message
        : 'Pandesh could not undo that on the PC.';
      if (r && r.ok && r.data && r.data.ok === true) undoSaid.set(row, message);
      undoState.set(undoId, { stage: 'result', message: message });
      rerenderReceipt(rc.messageId);
    }).catch(function () {
      // The order may have arrived and only its answer was lost: nothing is claimed.
      undoState.set(undoId, { stage: 'result', message: 'The connection was lost. Look at the file on your PC to see whether it was taken back.' });
      rerenderReceipt(rc.messageId);
    });
  }

  // ------------------------------------------------------------------------------------------------------------
  // The view of one file of an answer: a dialog over the page, fed by the PC at
  // GET /api/receipts/<answer id>/files/<number> — the answer's id and the file's number in its list, never a
  // path. Pictures show as pictures, PDFs get an open button, text shows as text (never run, never rendered as
  // HTML), and anything else says so in plain words. Closing — the button, Escape or the phone's back — returns
  // to the chat where the list is still open. An older PC that cannot answer is said so in words too.

  var RASTER_MIMES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
  var fileViewer = null; // { el, body, from, pushed, blobUrl } while the view is open

  function openFileViewer(rc, f, index) {
    if (fileViewer) closeFileViewer();
    var name = f && typeof f.name === 'string' && f.name ? f.name : 'File';
    var fv = { el: null, body: null, from: rc.attemptId + '#' + index, pushed: false, blobUrl: null };
    var body = h('div', { class: 'file-view-body' }, h('p', { class: 'file-view-status', role: 'status', text: 'Loading…' }));
    var closeBtn = h('button', { type: 'button', class: 'icon-btn file-view-close', 'aria-label': 'Close', onclick: function () { closeFileViewer(); } }, icon('close'));
    var dialog = h('section', { class: 'file-view', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'file-view-title' },
      h('div', { class: 'file-view-head' },
        h('h2', { class: 'file-view-title', id: 'file-view-title', text: name }),
        closeBtn),
      body);
    var el = h('div', { class: 'file-view-backdrop' }, dialog);
    fv.el = el; fv.body = body;
    fileViewer = fv;
    document.body.append(el);
    // One step in the phone's history, so its back button closes the view instead of leaving the page.
    try { history.pushState({ fileViewer: true }, ''); fv.pushed = true; } catch (e) { /* the back button may do without */ }
    el.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { e.preventDefault(); closeFileViewer(); return; }
      if (e.key === 'Tab') trapFileViewerTab(e, dialog);
    });
    closeBtn.focus();
    fetchFileContent(rc, index).then(function (payload) {
      if (fileViewer === fv) renderFilePayload(body, payload, name, fileAddress(rc, index));
    }).catch(function (err) {
      if (fileViewer === fv) body.replaceChildren(h('p', { class: 'file-view-status', role: 'status', text: fileViewerErrorText(err) }));
    });
  }

  function closeFileViewer(fromPop) {
    if (!fileViewer) return;
    var fv = fileViewer;
    fileViewer = null;
    fv.el.remove();
    if (fv.blobUrl) { try { URL.revokeObjectURL(fv.blobUrl); } catch (e) { /* none was made */ } }
    if (fv.pushed && !fromPop) { try { history.back(); } catch (e) { /* nothing to go back to */ } }
    // Back to the name it was opened from. The list may have been drawn anew meanwhile, so the button is looked up.
    var name = Array.prototype.filter.call(document.querySelectorAll('.receipt-open'), function (b) { return b.getAttribute('data-file') === fv.from; })[0];
    if (name) name.focus();
  }

  // The phone's back button closes the view; the page stays where it was.
  window.addEventListener('popstate', function () { if (fileViewer) closeFileViewer(true); });

  // ------------------------------------------------------------------------------------------------------------
  // Chats: the title of the chat on top, and the list of them over the page. The addresses are the session's
  // own (listConversations, searchConversations, openConversation, newConversation); an older PC that does not
  // know them leaves the title without a button. What was typed and not sent stays with the chat it was typed
  // in, and a reply still being written when the chat changes goes on there and never shows in another chat.

  /** A message on its way or an answer being written that belongs here; without a number it is of the new chat that is just beginning. */
  function inThisChat(x) { return !x.conv || x.conv === S.conversationId; }

  function draftKey() { return S.conversationId || '__new'; }

  /** The new chat got its number with the first message: what belongs to it, and what is being typed, stays. */
  function adoptNewChat(id) {
    S.drafts.delete('__new');
    S.outbox.forEach(function (x) { if (!x.conv) x.conv = id; });
    S.streams.forEach(function (s) { if (!s.conv) s.conv = id; });
  }

  /** What was typed and attached and not sent stays with the chat it was meant for. */
  function switchDrafts(nextId) {
    S.drafts.set(draftKey(), { text: input.value, files: Files });
    var kept = S.drafts.get(nextId || '__new') || { text: '', files: [] };
    S.drafts.delete(nextId || '__new');
    input.value = kept.text;
    Files = kept.files;
    S.reviewTurn = null;
    setComposerNote('');
    renderFiles();
    autoGrow();
    updateSend();
  }

  function renderChatHead() {
    var btn = $('chat-title-btn');
    // An older PC (chatsSupported false) simply has no button; before the first answer there is none either.
    var show = S.phase === 'live' && S.chatsSupported === true;
    btn.hidden = !show;
    $('chat-head').hidden = !show;
    // In sight without opening the list (nobody found it in there, 29 Dec 2026); an empty new chat needs no other.
    $('chat-start-btn').hidden = !show || !S.conversationId;
    if (!show) return;
    var title = S.chatTitle || (S.conversationId ? 'Chat' : 'New chat');
    $('chat-title-text').textContent = title;
    btn.setAttribute('aria-label', 'Chats. This one: ' + title);
  }

  var chatTitleTimer = 0;
  function loadChatTitle() {
    clearTimeout(chatTitleTimer);
    chatTitleTimer = setTimeout(fetchChats, 0);
  }

  function fetchChats() {
    return api('/api/chats?limit=1').then(function (r) {
      if (r.status === 401) { lostPairing(); return; }
      if (r.status === 404) { S.chatsSupported = false; renderChatHead(); return; }
      if (!r.ok || !r.data) return;
      S.chatsSupported = true;
      S.chatTitle = typeof r.data.currentTitle === 'string' ? r.data.currentTitle : null;
      S.chatCurrentId = r.data.currentId || null;
      renderChatHead();
    }).catch(function () { /* the next resync asks again */ });
  }

  var chatLimit = 50;
  var chatList = null; // { el, list, status, search, more, pushed } while the list is open over the page

  $('chat-title-btn').addEventListener('click', function () {
    if (chatList) closeChatList();
    else openChatList();
  });
  $('chat-start-btn').addEventListener('click', function () { startNewChat(); });
  // The phone's back button closes the list; the page stays where it was.
  window.addEventListener('popstate', function () { if (chatList) closeChatList(true); });

  function openChatList() {
    if (chatList) return;
    var cl = { el: null, list: null, status: null, search: null, more: null, pushed: false };
    var titleId = 'chat-list-title';
    var search = h('input', { type: 'search', class: 'chat-search', placeholder: 'Search chats', 'aria-label': 'Search your chats' });
    var status = h('p', { class: 'chat-list-status', role: 'status', text: 'Loading…' });
    var list = h('div', { class: 'chat-list' });
    var more = h('button', { type: 'button', class: 'btn block chat-more', hidden: true, text: 'More chats' });
    var dialog = h('section', { class: 'chat-list-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId },
      h('div', { class: 'chat-list-head' },
        h('h2', { class: 'chat-list-title', id: titleId, text: 'Your chats' }),
        h('button', { type: 'button', class: 'icon-btn chat-list-close', 'aria-label': 'Close', onclick: function () { closeChatList(); } }, icon('close'))),
      h('div', { class: 'chat-list-tools' },
        search,
        h('button', { type: 'button', class: 'btn primary chat-new', text: 'New chat', onclick: function () { startNewChat(); } })),
      status,
      list,
      more);
    var el = h('div', { class: 'chat-list-backdrop' }, dialog);
    cl.el = el; cl.list = list; cl.status = status; cl.search = search; cl.more = more;
    chatList = cl;
    document.body.append(el);
    // One step in the phone's history, so its back button closes the list instead of leaving the page.
    try { history.pushState({ chatList: true }, ''); cl.pushed = true; } catch (e) { /* the back button may do without */ }
    el.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { e.preventDefault(); closeChatList(); return; }
      if (e.key === 'Tab') trapChatListTab(e, dialog);
    });
    var searchTimer = 0; // one question at a time, and only the answer to the last one is shown
    search.addEventListener('input', function () {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(function () { runChatSearch(search.value); }, 250);
    });
    more.addEventListener('click', function () { var at = cl.list.querySelectorAll('.chat-row').length; chatLimit += 50; showChatList(at); });
    chatLimit = 50;
    // On a phone the keyboard would cover half of the list: there it comes with a tap into the search box.
    (coarse ? el.querySelector('.chat-list-close') : search).focus();
    showChatList();
  }

  function closeChatList(fromPop) {
    if (!chatList) return;
    var cl = chatList;
    chatList = null;
    cl.el.remove();
    if (cl.pushed && !fromPop) { try { history.back(); } catch (e) { /* nothing to go back to */ } }
    // The focus comes back to the title the list was opened from.
    var btn = $('chat-title-btn');
    if (btn && !btn.hidden) btn.focus();
  }

  /** Tab stays inside the open list: the first control wraps to the last and back. */
  function trapChatListTab(e, dialog) {
    var items = Array.prototype.slice.call(dialog.querySelectorAll('button:not([disabled]), input:not([disabled]), [tabindex="0"]'));
    if (!items.length) { e.preventDefault(); return; }
    var first = items[0], last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }

  /** `from`: the rows that are there already stay while more are fetched, and the focus goes to the first new one. */
  function showChatList(from) {
    var cl = chatList;
    if (!cl) return;
    var ask = cl.ask = (cl.ask || 0) + 1;
    cl.status.hidden = false;
    cl.status.textContent = 'Loading…';
    if (!from) { cl.list.replaceChildren(); cl.more.hidden = true; }
    api('/api/chats?limit=' + chatLimit).then(function (r) {
      if (chatList !== cl || cl.ask !== ask) return;
      if (r.status === 401) { lostPairing(); closeChatList(); return; }
      if (!r.ok || !r.data) { cl.status.textContent = 'Could not reach your PC.'; return; }
      renderChats(cl, r.data);
      if (from) { var row = cl.list.querySelectorAll('.chat-row')[from]; if (row) row.focus(); }
    }).catch(function () {
      if (chatList === cl && cl.ask === ask) cl.status.textContent = 'Could not reach your PC.';
    });
  }

  var DAY_GROUPS = ['Today', 'Yesterday', 'This week', 'Older'];

  function dayGroup(iso) {
    var t = Date.parse(iso);
    if (!Number.isFinite(t)) return 'Older';
    var now = new Date();
    var today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    var d = new Date(t);
    var that = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    var days = Math.round((today - that) / 86400000);
    if (days <= 0) return 'Today';
    if (days === 1) return 'Yesterday';
    if (days < 7) return 'This week';
    return 'Older';
  }

  /** When a chat was last used, in the words of the group it sits in. */
  function chatWhen(iso) {
    var t = Date.parse(iso);
    if (!Number.isFinite(t)) return '';
    var d = new Date(t);
    var group = dayGroup(iso);
    if (group === 'Today') return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    if (group === 'Yesterday') return 'Yesterday';
    if (group === 'This week') return d.toLocaleDateString([], { weekday: 'short' });
    return d.toLocaleDateString([], { day: 'numeric', month: 'short' });
  }

  function chatRow(c, snippet) {
    var current = S.chatCurrentId != null && c.id === S.chatCurrentId;
    return h('button', {
      type: 'button', class: 'chat-row', 'data-id': c.id,
      'aria-current': current ? 'true' : null,
      onclick: function () { openChatConversation(c.id); },
    },
      h('span', { class: 'chat-row-text' },
        h('span', { class: 'chat-row-title', text: c.title || 'Untitled chat' }),
        snippet ? h('span', { class: 'chat-row-snippet', text: snippet }) : null),
      h('span', { class: 'chat-row-side' },
        c.pinnedAt ? h('span', { class: 'chat-row-pin', text: 'Pinned' }) : null,
        h('span', { class: 'chat-row-when', text: chatWhen(c.updatedAt) }),
        current ? h('span', { class: 'chat-row-current', text: '✓', 'aria-label': 'This chat' }) : null));
  }

  /** The list: pinned first, then the rest grouped by day in plain words; archived ones are never in it. */
  function renderChats(cl, data) {
    var chats = Array.isArray(data.chats) ? data.chats : [];
    S.chatCurrentId = data.currentId || null;
    cl.list.replaceChildren();
    cl.more.hidden = !data.hasMore;
    if (!chats.length) {
      cl.status.hidden = false;
      cl.status.textContent = 'You have no chats yet.';
      return;
    }
    cl.status.hidden = true;
    var addGroup = function (name, items) {
      if (!items.length) return;
      var sec = h('div', { class: 'chat-group' });
      if (name) sec.append(h('h3', { class: 'chat-group-name', text: name }));
      items.forEach(function (c) { sec.append(chatRow(c)); });
      cl.list.append(sec);
    };
    addGroup('Pinned', chats.filter(function (c) { return c.pinnedAt; }));
    var groups = new Map();
    chats.filter(function (c) { return !c.pinnedAt; }).forEach(function (c) {
      var g = dayGroup(c.updatedAt);
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push(c);
    });
    DAY_GROUPS.forEach(function (name) { addGroup(name, groups.get(name) || []); });
  }

  /** The search box: titles and what was said, with the line where it was found. */
  function runChatSearch(query) {
    var cl = chatList;
    if (!cl) return;
    var q = String(query || '').trim();
    if (!q) { showChatList(); return; }
    var ask = cl.ask = (cl.ask || 0) + 1;
    cl.status.hidden = false;
    cl.status.textContent = 'Searching…';
    cl.list.replaceChildren();
    cl.more.hidden = true;
    api('/api/chats/search?q=' + encodeURIComponent(q)).then(function (r) {
      if (chatList !== cl || cl.ask !== ask) return;
      if (r.status === 401) { lostPairing(); closeChatList(); return; }
      if (!r.ok || !r.data || !Array.isArray(r.data.results)) { cl.status.textContent = 'Could not reach your PC.'; return; }
      renderSearchResults(cl, r.data.results, q);
    }).catch(function () {
      if (chatList === cl && cl.ask === ask) cl.status.textContent = 'Could not reach your PC.';
    });
  }

  function renderSearchResults(cl, results, q) {
    cl.list.replaceChildren();
    if (!results.length) {
      cl.status.hidden = false;
      cl.status.textContent = 'No chats match "' + q + '".';
      return;
    }
    cl.status.hidden = true;
    var sec = h('div', { class: 'chat-group' });
    results.forEach(function (r) {
      sec.append(chatRow({ id: r.conversationId, title: r.title, updatedAt: r.updatedAt }, r.snippet));
    });
    cl.list.append(sec);
  }

  /** A tap on a chat opens it: the list closes, its messages come, the newest at the bottom, and what is
   *  written next goes into it. While it is fetched the page says so; if it cannot be opened (deleted on the
   *  PC meanwhile) the page says that and the phone stays where it is. */
  function openChatConversation(id) {
    if (!id || S.opening) return;
    closeChatList();
    S.opening = id;
    scheduleLive();
    api('/api/chats/open', { method: 'POST', json: { conversationId: id }, timeout: 30000 }).then(function (r) {
      if (r.status === 401) { lostPairing(); return; }
      if (!r.ok) {
        S.opening = null;
        toast(r.status === 404 ? ((r.data && r.data.error) || 'That chat is no longer on your PC.') : 'That chat could not be opened.');
        return;
      }
      // The PC shows that chat now; its messages come from the same place as always, and the drafts move with it.
      loadMessages().finally(function () { S.opening = null; scheduleLive(); });
      loadChatTitle();
    }).catch(function () {
      S.opening = null;
      toast('Could not reach your PC. The chat was not opened.');
    }).finally(function () { scheduleLive(); renderChatHead(); });
  }

  /** The button starts a new chat: the PC clears its selection, and the empty chat is there. */
  function startNewChat() {
    if (S.opening) return;
    closeChatList();
    S.opening = 'new';
    api('/api/chats/new', { method: 'POST', json: {} }).then(function (r) {
      if (r.status === 401) { lostPairing(); return; }
      if (!r.ok) { toast('The new chat could not be started.'); return; }
      loadChatTitle();
      return loadMessages();
    }).catch(function () { toast('Could not reach your PC. The new chat was not started.'); }).finally(function () { S.opening = null; scheduleLive(); input.focus(); });
  }

  /** Tab stays inside the open view: the first control wraps to the last and back. */
  function trapFileViewerTab(e, dialog) {
    var list = Array.prototype.slice.call(dialog.querySelectorAll('button:not([disabled]), a[href], [tabindex="0"]'));
    if (!list.length) { e.preventDefault(); return; }
    var first = list[0], last = list[list.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }

  function fileAddress(rc, index) { return '/api/receipts/' + encodeURIComponent(String(rc.attemptId || '')) + '/files/' + index; }

  function fetchFileContent(rc, index) {
    return fetch(fileAddress(rc, index), { credentials: 'same-origin', cache: 'no-store' }).then(function (res) {
      var ct = String(res.headers.get('content-type') || '');
      if (ct.indexOf('application/json') >= 0) {
        return res.json().catch(function () { return null; }).then(function (data) {
          if (!res.ok) throw { viewerFailed: true, status: res.status, data: data };
          return data;
        });
      }
      if (!res.ok) throw { viewerFailed: true, status: res.status, data: null };
      return res.blob().then(function (blob) { return { kind: 'bytes', mime: ct.split(';')[0].trim().toLowerCase(), blob: blob }; });
    });
  }

  /** Plain words for why the file cannot be shown: the PC's own sentence when it has one, never a path. */
  function fileViewerErrorText(err) {
    if (!err || !err.viewerFailed) return 'The connection to the PC was lost.';
    var msg = err.data && typeof err.data.error === 'string' ? err.data.error : '';
    if (!msg || msg === 'Not found') return err.status === 401 ? 'This phone is no longer paired with the PC.' : 'Pandesh could not read that file on the PC.';
    return msg;
  }

  function renderFilePayload(bodyEl, payload, name, address) {
    bodyEl.replaceChildren();
    var kind = payload && typeof payload.kind === 'string' ? payload.kind : '';
    if (kind === 'text') {
      // Text is shown as text: never run, never rendered as HTML. Long lines wrap (the page's CSS does it).
      bodyEl.append(h('pre', { class: 'file-view-text', tabindex: '0', text: String(payload.text == null ? '' : payload.text) }));
      if (payload.truncated) bodyEl.append(h('p', { class: 'file-view-status', role: 'status', text: 'That is the beginning of the file. There is more on the PC.' }));
      return;
    }
    if (kind === 'bytes' && payload.mime === 'application/pdf') {
      // A link to the PC, as for a finished document in the chat: a phone hands that to its own PDF app.
      bodyEl.append(h('div', { class: 'file-view-actions' },
        h('a', { class: 'btn primary', href: address, target: '_blank', rel: 'noopener', text: 'Open the PDF' }),
        h('p', { class: 'file-view-status', text: 'The PDF opens in a tab or in its own app.' })));
      return;
    }
    if (kind === 'bytes') {
      var url = null;
      try { url = URL.createObjectURL(payload.blob); } catch (e) { url = null; }
      if (!url) { bodyEl.append(h('p', { class: 'file-view-status', role: 'status', text: 'This file could not be shown here.' })); return; }
      if (fileViewer) fileViewer.blobUrl = url;
      if (RASTER_MIMES.indexOf(payload.mime) >= 0) {
        bodyEl.append(h('img', { class: 'file-view-image', src: url, alt: 'Picture ' + name }));
        return;
      }
    }
    bodyEl.append(h('p', { class: 'file-view-status', role: 'status', text: 'Pandesh cannot show this kind of file here.' }));
  }

  function timeLabel(iso) {
    var t = Date.parse(iso);
    if (!Number.isFinite(t)) return '';
    var d = new Date(t);
    var today = new Date();
    var sameDay = d.toDateString() === today.toDateString();
    return sameDay ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : d.toLocaleDateString([], { day: 'numeric', month: 'short' }) + ' ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  function messageEl(m) {
    if (m.role === 'user') {
      return h('div', { class: 'msg msg-user' }, h('div', { class: 'bubble', text: m.content }));
    }
    var body = h('div', { class: 'md' });
    body.append(markdown(L.plainStatus(m.content)));
    var speakBtn = h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Read this reply aloud', onclick: function () { speak(m.content, true); } }, icon('speaker'));
    var copyBtn = navigator.clipboard ? h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Copy this reply', onclick: function () { navigator.clipboard.writeText(L.plainStatus(m.content)).then(function () { toast('Copied.'); }).catch(function () { toast('This could not be copied.'); }); } }, icon('copy')) : null;
    var meta = h('div', { class: 'meta' }, h('span', { text: 'Pandesh' }), h('span', { text: timeLabel(m.createdAt) }), copyBtn, speakBtn);
    var el = h('div', { class: 'msg msg-assistant' }, body, meta);
    if (m.choices && m.choices.length) {
      var row = h('div', { class: 'choices', role: 'group', 'aria-label': 'Answers to choose from' });
      m.choices.forEach(function (c) { row.append(h('button', { type: 'button', class: 'choice', text: c, onclick: function () { row.remove(); sendText(c); } })); });
      el.append(row);
    }
    return el;
  }

  function inline(nodes, parent) {
    nodes.forEach(function (n) {
      if (n.t === 'text') parent.append(n.v);
      else if (n.t === 'br') parent.append(h('br'));
      else if (n.t === 'code') {
        // A long path by its last part; a tap shows the whole of it.
        var short = L.shortPath ? L.shortPath(n.v) : null;
        if (!short) { parent.append(h('code', { text: n.v })); return; }
        var name = h('button', { class: 'path-name', type: 'button', title: n.v, text: short }); var full = n.v;
        name.addEventListener('click', function () { name.textContent = name.textContent === full ? short : full; });
        parent.append(name);
      }
      else if (n.t === 'b') parent.append(inline(n.c, h('strong')));
      else if (n.t === 'i') parent.append(inline(n.c, h('em')));
      else if (n.t === 'a') parent.append(inline(n.c, h('a', { href: n.href, target: '_blank', rel: 'noopener noreferrer' })));
    });
    return parent;
  }

  function markdown(source) {
    var frag = document.createDocumentFragment();
    L.parseMarkdown(source).forEach(function (b) {
      if (b.t === 'p') frag.append(inline(b.inl, h('p')));
      else if (b.t === 'h') frag.append(inline(b.inl, h(b.level <= 1 ? 'h3' : b.level === 2 ? 'h4' : 'h5', { class: 'md-h' })));
      else if (b.t === 'ul' || b.t === 'ol') {
        var list = h(b.t, b.t === 'ol' && b.start !== 1 ? { start: b.start } : null);
        b.items.forEach(function (item) { list.append(inline(item, h('li'))); });
        frag.append(list);
      } else if (b.t === 'code') frag.append(h('pre', null, h('code', { text: b.text })));
      else if (b.t === 'quote') frag.append(inline(b.inl, h('blockquote')));
      else if (b.t === 'hr') frag.append(h('hr'));
      else if (b.t === 'img') frag.append(h('img', { class: 'md-img', src: '/api/artifacts/' + encodeURIComponent(b.id) + '/content', alt: b.alt || 'Image from Pandesh', loading: 'lazy' }));
      else if (b.t === 'doc') {
        var href = '/api/artifacts/' + encodeURIComponent(b.id) + '/content';
        var kind = (/\.([a-z0-9]{1,4})$/i.exec(b.name || '') || ['', 'file'])[1].toLowerCase();
        frag.append(h('div', { class: 'doc-card' },
          h('a', { class: 'doc-open', href: href, target: '_blank', rel: 'noopener' },
            h('span', { class: 'doc-kind', 'data-kind': kind, 'aria-hidden': 'true', text: kind.toUpperCase() }),
            h('span', { class: 'doc-text' }, h('span', { class: 'doc-name', text: b.name || 'Document' }), h('span', { class: 'doc-hint', text: 'Tap to open' }))),
          h('a', { class: 'doc-get', href: href + '?download=1', download: b.name || 'document', 'aria-label': 'Download ' + (b.name || 'document') }, icon('download'))));
      } else if (b.t === 'table') {
        var table = h('table');
        b.rows.forEach(function (row, i) {
          var tr = h('tr');
          row.forEach(function (cell) { tr.append(inline(L.parseInline(cell), h(i === 0 ? 'th' : 'td'))); });
          table.append(tr);
        });
        frag.append(h('div', { class: 'table-wrap' }, table));
      }
    });
    return frag;
  }

  function renderOutbox() {
    var box = $('outbox');
    box.replaceChildren();
    S.outbox.filter(inThisChat).forEach(function (item) {
      var failed = item.status === 'failed';
      var note = item.status === 'sending' ? 'Sending…'
        : item.status === 'retrying' ? 'Waiting for your PC…'
          : failed ? item.error || 'Not sent.'
            : item.note || '';
      var el = h('div', { class: 'msg msg-user' + (failed ? ' failed' : '') }, h('div', { class: 'bubble', text: item.text }));
      if (item.files && item.files.length) el.prepend(h('div', { class: 'msg-files', text: item.files.map(function (f) { return f.name; }).join(', ') }));
      if (note) el.append(h('div', { class: 'msg-note' + (failed ? ' error' : ''), text: note }));
      if (failed) {
        el.append(h('div', { class: 'msg-actions' },
          h('button', { type: 'button', class: 'btn small', text: 'Try again', onclick: function () { deliver(item, 0); } }),
          h('button', { type: 'button', class: 'btn small ghost', text: 'Remove', onclick: function () { S.outbox = S.outbox.filter(function (x) { return x !== item; }); renderOutbox(); updateHero(); } })));
      }
      box.append(el);
    });
  }

  function reconcileOutbox() {
    var norm = function (s) { return String(s || '').replace(/\s+/g, ' ').trim(); };
    S.outbox = S.outbox.filter(function (item) {
      if (item.status !== 'sent') return true;
      var listed = S.messages.some(function (m) { return m && m.role === 'user' && !item.knownIds.has(m.id) && norm(m.content) === norm(item.text); });
      if (listed) return false;
      var age = Date.now() - item.at;
      if (item.routed === 'queued' || item.routed === 'corrected_queued') return age < 30 * 60000;
      return age < 3 * 60000;
    });
  }

  var liveFrame = 0;
  function scheduleLive() {
    if (liveFrame) return;
    liveFrame = requestAnimationFrame(function () { liveFrame = 0; renderLive(); stickToBottom(); });
  }

  function renderLive() {
    var box = $('live');
    box.replaceChildren();
    if (S.opening && S.opening !== 'new') box.append(h('div', { class: 'msg msg-assistant', 'aria-busy': 'true' }, h('div', { class: 'md' }, h('p', { text: 'Opening the chat…' }))));
    S.streams.forEach(function (s) {
      // A reply still being written in another chat goes on there; none of it shows in the chat you are in.
      if (!inThisChat(s)) return;
      if (!s.text) return;
      var body = h('div', { class: 'md' });
      body.append(markdown((s.late ? '… ' : '') + s.text.replace(/\n[ \t]*>>?[^\n]*$/, '')));
      if (!s.done) {
        // The caret follows the last words, inside the paragraph or list item they are in.
        var caret = h('span', { class: 'caret', 'aria-hidden': 'true' });
        var target = body.lastElementChild;
        if (target && (target.tagName === 'UL' || target.tagName === 'OL')) target = target.lastElementChild;
        if (target && /^(?:P|LI|H3|H4|H5|BLOCKQUOTE)$/.test(target.tagName)) target.append(caret);
        else body.append(caret);
      }
      box.append(h('div', { class: 'msg msg-assistant', 'aria-busy': s.done ? 'false' : 'true' }, body));
    });
    updateHero();
  }

  function updateHero() {
    var streaming = false;
    S.streams.forEach(function (s) { if (inThisChat(s)) streaming = true; });
    var empty = !S.messages.length && !S.outbox.some(inThisChat) && !streaming && !S.opening && !(S.st && S.st.decision);
    $('hero').hidden = !empty;
    if (empty) {
      var now = new Date();
      var hour = now.getHours();
      $('hero-title').textContent = hour < 5 ? 'Good night.' : hour < 12 ? 'Good morning.' : hour < 18 ? 'Good afternoon.' : 'Good evening.';
      $('hero-date').textContent = now.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' });
    }
  }

  // ------------------------------------------------------------------------------------------------------------
  // The decision waiting for the owner (same wording as on the PC)

  function renderDecision() {
    var d = S.st && S.st.decision;
    var box = $('decision');
    if (!d) {
      box.hidden = true;
      box.replaceChildren();
      box.removeAttribute('data-id');
      updateBadges();
      updateHero();
      return;
    }
    if (box.getAttribute('data-id') === d.approvalId && !box.hidden) return;
    box.setAttribute('data-id', d.approvalId);
    var rows = h('dl', { class: 'kv' });
    (d.rows || []).forEach(function (r) { rows.append(h('dt', { text: r[0] }), h('dd', { text: r[1] })); });
    box.replaceChildren(
      h('div', { class: 'decision-tag', text: 'Needs your OK' }),
      h('h3', { class: 'decision-title', text: d.title }),
      rows,
      d.detail ? h('pre', { class: 'decision-detail', text: d.detail }) : null,
      h('div', { class: 'decision-actions' },
        h('button', { type: 'button', class: 'btn primary block', 'data-resolution': 'approved', text: d.allowLabel || 'Allow', onclick: function () { decide(d, 'approved'); } }),
        h('button', { type: 'button', class: 'btn block', 'data-resolution': 'rejected', text: 'Decline', onclick: function () { decide(d, 'rejected'); } })),
      h('p', { class: 'decision-msg', role: 'status' }));
    box.hidden = false;
    updateBadges();
    updateHero();
    stickToBottom(true);
    if (document.visibilityState === 'visible' && navigator.vibrate) { try { navigator.vibrate(20); } catch (e) { /* ignore */ } }
  }

  function decide(d, resolution) {
    if (S.deciding) return;
    S.deciding = true;
    var box = $('decision');
    var msg = box.querySelector('.decision-msg');
    box.querySelectorAll('button').forEach(function (b) { b.disabled = true; });
    if (msg) msg.textContent = 'Sending your answer…';
    api('/api/approval', { method: 'POST', json: { approvalId: d.approvalId, kind: d.kind, resolution: resolution } }).then(function (r) {
      if (r.status === 401) { lostPairing(); return; }
      if (r.ok) {
        toast(resolution === 'approved' ? 'Allowed: ' + d.title : 'Declined: ' + d.title);
        if (r.data && r.data.state) applyState(r.data.state);
      } else {
        if (msg) msg.textContent = (r.data && r.data.error) || 'Your answer was not accepted.';
        box.querySelectorAll('button').forEach(function (b) { b.disabled = false; });
        loadState();
      }
    }).catch(function () {
      if (msg) msg.textContent = 'Could not reach your PC. Your answer was not sent.';
      box.querySelectorAll('button').forEach(function (b) { b.disabled = false; });
    }).finally(function () { S.deciding = false; });
  }

  // ------------------------------------------------------------------------------------------------------------
  // Working line and Stop

  var statusTick = 0;
  function renderStatus() {
    var st = S.st;
    var line = $('status-line');
    var show = Boolean(st && st.running);
    line.hidden = !show;
    if (!show) {
      clearInterval(statusTick);
      statusTick = 0;
      return;
    }
    var waiting = Boolean(st.decision);
    // Step titles come from the PC's workspace activity (written for people); raw event names never show.
    var text = (st.runningElsewhere ? 'In another chat: ' : '') + (waiting ? 'waiting for your OK' : (st.activity && st.activity.title) || 'working…');
    text = text.charAt(0).toUpperCase() + text.slice(1);
    $('status-text').textContent = text;
    line.setAttribute('data-tone', waiting ? 'attention' : 'pulse');
    if (!statusTick) statusTick = setInterval(updateElapsed, 1000);
    updateElapsed();
  }

  function updateElapsed() {
    var el = $('status-time');
    if (!S.runningSince) { el.textContent = ''; return; }
    var s = Math.max(0, Math.floor((Date.now() - S.runningSince) / 1000));
    el.textContent = Math.floor(s / 60) + ':' + ('0' + (s % 60)).slice(-2);
  }

  $('stop-btn').addEventListener('click', function () {
    var btn = $('stop-btn');
    btn.disabled = true;
    api('/api/cancel', { method: 'POST', json: {} }).then(function (r) {
      if (r.status === 401) { lostPairing(); return; }
      toast(r.ok ? 'Stopping…' : (r.data && r.data.error) || 'Nothing to stop.');
      loadState();
    }).catch(function () { toast('Could not reach your PC.'); }).finally(function () { btn.disabled = false; });
  });

  // ------------------------------------------------------------------------------------------------------------
  // The plan of the running job: one line under the working line, and the whole checklist behind a tap.

  var planOpen = false;
  var planSig = '';

  /** The plan steps of the state, or null: with no plan nothing new is shown, and nothing jumps. */
  function planSteps() {
    var st = S.st;
    if (!st || !st.running || st.runningElsewhere || !Array.isArray(st.plan)) return null;
    var steps = st.plan.filter(function (s) { return s && typeof s.content === 'string' && s.content.trim(); }).slice(0, 20);
    return steps.length ? steps : null;
  }

  function renderPlan() {
    var wrap = $('plan-wrap');
    var btn = $('plan-btn');
    var list = $('plan-list');
    var steps = planSteps();
    if (!steps) {
      planSig = '';
      planOpen = false;
      wrap.hidden = true;
      btn.setAttribute('aria-expanded', 'false');
      list.replaceChildren();
      list.hidden = true;
      return;
    }
    wrap.hidden = false;
    // The step named is the one in progress; when none is in progress, the first one that is not finished.
    var current = -1;
    var done = 0;
    var i;
    for (i = 0; i < steps.length; i += 1) {
      if (steps[i].status === 'completed') done += 1;
      if (current < 0 && steps[i].status === 'in_progress') current = i;
    }
    if (current < 0) {
      for (i = 0; i < steps.length; i += 1) if (steps[i].status !== 'completed') { current = i; break; }
      if (current < 0) current = steps.length - 1;
    }
    $('plan-step').textContent = 'Step ' + (current + 1) + ' of ' + steps.length + ' · ' + steps[current].content.trim();
    btn.setAttribute('aria-expanded', planOpen ? 'true' : 'false');
    var bar = $('plan-bar');
    bar.setAttribute('aria-valuemax', String(steps.length));
    bar.setAttribute('aria-valuenow', String(done));
    $('plan-bar-fill').style.width = Math.round((done / steps.length) * 100) + '%';
    // The choice of open or closed stays while new states come in; only a changed plan redraws the checklist.
    list.hidden = !planOpen;
    var sig = steps.map(function (s) { return s.content + '|' + s.status; }).join('\n');
    if (sig === planSig) return;
    planSig = sig;
    list.replaceChildren();
    steps.forEach(function (s, idx) {
      var state = s.status === 'completed' || s.status === 'in_progress' ? s.status : 'pending';
      var li = h('li', { 'data-state': state });
      if (idx === current) li.setAttribute('aria-current', 'step');
      li.append(h('span', { class: 'plan-mark', 'aria-hidden': 'true', text: state === 'completed' ? '✓' : state === 'in_progress' ? '●' : '' }));
      li.append(h('span', { class: 'sr-only', text: state === 'completed' ? 'Done: ' : state === 'in_progress' ? 'In progress: ' : 'Not started: ' }));
      li.append(h('span', { class: 'plan-text', text: s.content.trim() }));
      list.append(li);
    });
  }

  $('plan-btn').addEventListener('click', function () {
    planOpen = !planOpen;
    renderPlan();
  });

  // ------------------------------------------------------------------------------------------------------------
  // Sending (each message has an id; a retry with the same id is never run twice by the PC)

  var input = $('input');
  var Files = []; // picked for the next message
  var coarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;

  function autoGrow() {
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 168) + 'px';
  }

  function updateSend() {
    var waiting = Files.some(function (f) { return f.state === 'sending'; });
    var ready = Files.some(function (f) { return f.state === 'ready'; });
    $('send-btn').disabled = waiting || !(input.value.trim() || ready);
  }

  // ------------------------------------------------------------------------------------------------------------
  // Photos and files. Each goes up to the PC when it is picked; the message then names them. A photo is made smaller here first:
  // that is faster on the road, and the place where it was taken does not travel with it.

  var MAX_FILES = 5, MAX_BYTES = 10 * 1024 * 1024, PHOTO_SIDE = 2400;

  function renderFiles() {
    var box = $('files');
    box.replaceChildren();
    Files.forEach(function (f) {
      var li = h('li', { 'data-state': f.state });
      if (f.preview) li.append(h('img', { src: f.preview, alt: '' }));
      li.append(h('span', { class: 'file-name', text: f.state === 'sending' ? 'Sending ' + f.name : f.name }));
      li.append(h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Remove ' + f.name, text: '✕', onclick: function () { removeFile(f); } }));
      box.append(li);
    });
    box.hidden = !Files.length;
    updateSend();
    if (S.sendWhenReady && Files.every(function (f) { return f.state === 'ready'; })) { S.sendWhenReady = false; submitComposer(); }
  }

  function removeFile(f) {
    Files = Files.filter(function (x) { return x !== f; });
    if (f.preview) URL.revokeObjectURL(f.preview);
    if (f.id) api('/api/attachment/remove', { method: 'POST', json: { id: f.id } }).catch(function () { /* it goes by itself after an hour */ });
    renderFiles();
  }

  function smallerPhoto(file) {
    if (!/^image\/(jpeg|png|webp|heic|heif)$/i.test(file.type) || typeof createImageBitmap !== 'function') return Promise.resolve(file);
    return createImageBitmap(file, { imageOrientation: 'from-image' }).then(function (bmp) {
      var k = Math.min(1, PHOTO_SIDE / Math.max(bmp.width, bmp.height));
      // A small PNG is a screenshot: its letters stay sharp.
      if (k === 1 && file.type === 'image/png' && file.size < 3 * 1024 * 1024) return file;
      var c = document.createElement('canvas');
      c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
      c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
      return new Promise(function (done) { c.toBlob(function (b) { done(b || file); }, 'image/jpeg', 0.88); });
    }).catch(function () { return file; });
  }

  /** What could not be attached is said above the message box; a chip for it would sit out of sight. */
  function notAttached(f, why) {
    Files = Files.filter(function (x) { return x !== f; });
    if (f.preview) URL.revokeObjectURL(f.preview);
    S.sendWhenReady = false; // a question about a picture makes no sense without it: the person decides
    renderFiles();
    setComposerNote(why, true);
  }

  function addFiles(list) {
    setComposerNote('');
    Array.prototype.slice.call(list).forEach(function (file) {
      if (Files.length >= MAX_FILES) { setComposerNote('Up to ' + MAX_FILES + ' files go with one message.', true); return; }
      var f = { name: file.name || 'photo.jpg', state: 'sending', id: null, preview: /^image\//.test(file.type) ? URL.createObjectURL(file) : null };
      Files.push(f);
      smallerPhoto(file).then(function (blob) {
        if (blob !== file) f.name = f.name.replace(/\.[^.]*$/, '') + '.jpg';
        if (blob.size > MAX_BYTES) { notAttached(f, f.name + ' is larger than 10 MB.'); return; }
        return api('/api/attachment', { method: 'POST', body: blob, type: 'application/octet-stream', headers: { 'X-File-Name': encodeURIComponent(f.name) }, timeout: 180000 }).then(function (r) {
          if (r.status === 401) { lostPairing(); return; }
          if (r.ok && r.data && r.data.id) { f.id = r.data.id; f.name = r.data.name || f.name; f.state = 'ready'; } else { notAttached(f, (r.data && r.data.error) || f.name + ' was not attached (' + r.status + ').'); return; }
          if (Files.indexOf(f) < 0 && f.id) { api('/api/attachment/remove', { method: 'POST', json: { id: f.id } }).catch(function () { /* see above */ }); }
          renderFiles();
        });
      }).catch(function () { notAttached(f, f.name + ' was not attached: your PC could not be reached.'); });
    });
    renderFiles();
  }

  $('attach-btn').addEventListener('click', function () { $('file-input').click(); });
  $('file-input').addEventListener('change', function () { addFiles(this.files); this.value = ''; });
  input.addEventListener('paste', function (e) { var fl = e.clipboardData && e.clipboardData.files; if (fl && fl.length) { e.preventDefault(); addFiles(fl); } });

  function setComposerNote(text, isError) {
    if (text && liveOn()) liveSay(text);
    var note = $('composer-note');
    note.textContent = text || '';
    note.className = 'composer-note' + (isError ? ' error' : '');
    note.hidden = !text;
  }

  input.addEventListener('input', function () {
    autoGrow();
    updateSend();
    if (S.reviewTurn && input.value.trim() !== S.reviewTurn.text) { S.reviewTurn = null; setComposerNote(''); }
  });
  input.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && !e.shiftKey && !coarse && !e.isComposing) { e.preventDefault(); submitComposer(); }
  });
  input.addEventListener('focus', function () { $('app').classList.add('typing'); stickToBottom(); });
  input.addEventListener('blur', function () { setTimeout(function () { $('app').classList.remove('typing'); }, 150); });
  $('composer').addEventListener('submit', function (e) { e.preventDefault(); submitComposer(); });

  function submitComposer() {
    if ($('send-btn').disabled || S.opening) return; // while another chat is on its way nobody knows where it would go
    var ready = Files.filter(function (f) { return f.state === 'ready'; });
    var text = input.value.trim() || (ready.length ? 'Have a look at what I attached.' : '');
    if (!text) return;
    ready.forEach(function (f) { if (f.preview) URL.revokeObjectURL(f.preview); });
    Files = [];
    renderFiles();
    var voiceTurnId = S.reviewTurn && S.reviewTurn.text === text ? S.reviewTurn.id : null;
    S.reviewTurn = null;
    setComposerNote('');
    input.value = '';
    autoGrow();
    updateSend();
    sendText(text, voiceTurnId, ready);
  }

  function sendText(text, voiceTurnId, files) {
    var known = new Set();
    S.messages.forEach(function (m) { if (m && m.role === 'user') known.add(m.id); });
    var item = { id: newId(), text: text, at: Date.now(), status: 'sending', voiceTurnId: voiceTurnId || null, files: (files || []).map(function (f) { return { id: f.id, name: f.name }; }), knownIds: known, note: '', error: '', conv: S.conversationId };
    S.outbox.push(item);
    pinned = true;
    renderOutbox();
    updateHero();
    stickToBottom(true);
    deliver(item, 0);
  }

  function phoneZone() { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined; } catch (e) { return undefined; } }

  function deliver(item, attempt) {
    item.status = attempt ? 'retrying' : 'sending';
    renderOutbox();
    api('/api/submit', { method: 'POST', json: { message: item.text, conversationId: item.conv || undefined, clientMessageId: item.id, voiceTurnId: item.voiceTurnId || undefined, timeZone: phoneZone(), files: item.files && item.files.length ? item.files.map(function (f) { return f.id; }) : undefined }, timeout: 45000 }).then(function (r) {
      if (r.status === 401) { lostPairing(); return; }
      if (r.ok && r.data && r.data.ok !== false) {
        item.status = 'sent';
        item.routed = r.data.routed || null;
        item.note = ROUTED[item.routed] || '';
        if (item.voiceTurnId && r.data.attemptId) S.voiceAttempts.add(r.data.attemptId);
        refreshMessagesSoon(400);
        loadState();
      } else {
        item.status = 'failed';
        item.error = (r.data && r.data.error) || 'Pandesh could not take this message (' + r.status + ').';
      }
      renderOutbox();
    }).catch(function () {
      if (attempt < 5 && document.visibilityState === 'visible') {
        item.status = 'retrying';
        renderOutbox();
        setTimeout(function () { deliver(item, attempt + 1); }, BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length - 1)]);
        return;
      }
      item.status = 'failed';
      item.error = 'Not sent: your PC could not be reached.';
      renderOutbox();
    });
  }

  // ------------------------------------------------------------------------------------------------------------
  // Voice: the phone records 16 kHz WAV, the PC's local Whisper transcribes it, and it is sent as a spoken turn.

  var Rec = { state: 'idle', ctx: null, stream: null, src: null, proc: null, sink: null, chunks: [], frames: 0, rate: 48000, speechMs: 0, silenceMs: 0, floor: 1, heard: false, turnId: '' };

  function micErrorText(err) {
    var name = err && err.name;
    if (name === 'NotAllowedError' || name === 'SecurityError') return 'The microphone is not allowed for this page. Allow it in the browser’s site settings, then try again.';
    if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'No microphone was found on this phone.';
    if (name === 'NotReadableError' || name === 'AbortError') return 'The microphone is busy in another app.';
    return 'The microphone could not be opened.';
  }

  function unlockSpeech() {
    // A first utterance inside a tap lets later replies speak without one (mobile browsers require it).
    try {
      if ('speechSynthesis' in window && !S.speechUnlocked) {
        var u = new SpeechSynthesisUtterance(' ');
        u.volume = 0;
        window.speechSynthesis.speak(u);
        S.speechUnlocked = true;
      }
    } catch (e) { /* ignore */ }
  }

  function startListening() {
    if (Rec.state !== 'idle') return;
    if (!window.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setComposerNote('Voice needs the secure link. Phones block the microphone on a plain http:// address. On your PC, open Connections → Phone and set up Tailscale, then use the https:// link.', true);
      Talk.failed();
      return;
    }
    stopSpeaking();
    unlockSpeech();
    Rec.state = 'starting';
    Rec.forTalk = liveOn();
    renderVoice();
    navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } }).then(function (stream) {
      if (Rec.state !== 'starting') { stream.getTracks().forEach(function (t) { t.stop(); }); return; }
      var AC = window.AudioContext || window.webkitAudioContext;
      Rec.stream = stream;
      Rec.ctx = new AC();
      var ready = Rec.ctx.state === 'suspended' ? Rec.ctx.resume() : Promise.resolve();
      return ready.then(function () {
        Rec.rate = Rec.ctx.sampleRate;
        Rec.chunks = []; Rec.frames = 0; Rec.speechMs = 0; Rec.silenceMs = 0; Rec.floor = 1; Rec.heard = false;
        Rec.turnId = newId().slice(0, 12);
        Rec.src = Rec.ctx.createMediaStreamSource(stream);
        Rec.proc = Rec.ctx.createScriptProcessor(4096, 1, 1);
        Rec.sink = Rec.ctx.createGain();
        Rec.sink.gain.value = 0;
        Rec.proc.onaudioprocess = onAudio;
        Rec.src.connect(Rec.proc);
        Rec.proc.connect(Rec.sink);
        Rec.sink.connect(Rec.ctx.destination);
        Rec.state = 'listening';
        setComposerNote('');
        renderVoice();
        if (navigator.vibrate) { try { navigator.vibrate(12); } catch (e) { /* ignore */ } }
      });
    }).catch(function (err) {
      teardownMic();
      Rec.state = 'idle';
      renderVoice();
      setComposerNote(micErrorText(err), true);
      Talk.failed();
    });
  }

  function onAudio(e) {
    if (Rec.state !== 'listening') return;
    var data = e.inputBuffer.getChannelData(0);
    Rec.chunks.push(new Float32Array(data));
    Rec.frames += data.length;
    var level = L.rms(data);
    var ms = (data.length / Rec.rate) * 1000;
    var elapsed = (Rec.frames / Rec.rate) * 1000;
    Rec.floor = Math.min(Rec.floor, Math.max(level, 0.0005));
    var threshold = Math.max(0.02, Rec.floor * 4);
    if (level >= threshold) {
      Rec.speechMs += ms;
      Rec.silenceMs = 0;
      if (Rec.speechMs >= 250) Rec.heard = true;
    } else if (Rec.heard && level < threshold * 0.7) {
      Rec.silenceMs += ms;
    }
    if (liveOn()) liveLevel(level / Math.max(threshold * 2.5, 0.05));
    $('meter-fill').style.width = Math.min(100, Math.round((level / Math.max(threshold * 2.5, 0.05)) * 100)) + '%';
    if (Rec.heard && Rec.silenceMs >= 1400) finishListening();
    else if (elapsed >= 45000) finishListening();
    else if (!Rec.heard && elapsed >= 10000) { cancelListening(liveOn() ? '' : 'No speech was heard. Tap the microphone and speak.'); Talk.heardNothing(); }
  }

  function teardownMic() {
    try { if (Rec.proc) { Rec.proc.onaudioprocess = null; Rec.proc.disconnect(); } } catch (e) { /* ignore */ }
    try { if (Rec.src) Rec.src.disconnect(); } catch (e) { /* ignore */ }
    try { if (Rec.sink) Rec.sink.disconnect(); } catch (e) { /* ignore */ }
    try { if (Rec.stream) Rec.stream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) { /* ignore */ }
    try { if (Rec.ctx) Rec.ctx.close(); } catch (e) { /* ignore */ }
    Rec.proc = Rec.src = Rec.sink = Rec.stream = Rec.ctx = null;
  }

  function cancelListening(reason) {
    if (Rec.state === 'idle' || Rec.state === 'transcribing') return;
    Rec.state = 'idle';
    teardownMic();
    Rec.chunks = [];
    renderVoice();
    if (reason) setComposerNote(reason);
  }

  function finishListening() {
    if (Rec.state !== 'listening') return;
    var chunks = Rec.chunks;
    var rate = Rec.rate;
    var seconds = Rec.frames / rate;
    var turnId = Rec.turnId;
    var heard = Rec.heard;
    Rec.chunks = [];
    teardownMic();
    if (!heard && seconds < 0.8) {
      Rec.state = 'idle';
      renderVoice();
      if (liveOn()) Talk.heardNothing(); else setComposerNote('Nothing was recorded. Tap the microphone and speak.');
      return;
    }
    Rec.state = 'transcribing';
    renderVoice();
    Talk.understanding();
    var wav = L.encodeWav(chunks, rate, 16000);
    api('/api/voice/transcribe', { method: 'POST', body: new Blob([wav], { type: 'audio/wav' }), type: 'audio/wav', headers: { 'X-Voice-Turn-Id': turnId }, timeout: 90000 }).then(function (r) {
      Rec.state = 'idle';
      renderVoice();
      if (r.status === 401) { lostPairing(); return; }
      if (!r.ok) { setComposerNote((r.data && r.data.error) || 'Pandesh could not understand the recording.', true); Talk.failed(); return; }
      var text = String((r.data && (r.data.transcript || r.data.text)) || '').trim();
      if (!text) { if (liveOn()) Talk.heardNothing(); else setComposerNote('Nothing was recognised. Try again, or type.'); return; }
      // The talk was ended while the PC was still listening to it: nothing is sent.
      if (Rec.forTalk && !liveOn()) return;
      if (r.data.review && r.data.review.required) {
        input.value = text;
        autoGrow();
        updateSend();
        S.reviewTurn = { id: turnId, text: text };
        if (liveOn()) endLive();
        setComposerNote('Check what Pandesh heard, then send.');
        return;
      }
      if (liveOn()) { liveSay(text, true); Talk.sent(); }
      sendText(text, turnId);
    }).catch(function () {
      Rec.state = 'idle';
      renderVoice();
      setComposerNote('Could not reach your PC to understand the recording.', true);
      Talk.failed();
    });
  }

  function renderVoice() {
    var mic = $('mic-btn');
    var line = $('voice-line');
    var listening = Rec.state === 'listening';
    mic.setAttribute('data-state', listening ? 'listening' : Rec.state === 'idle' ? 'idle' : 'busy');
    mic.setAttribute('aria-label', listening ? 'Stop and send what you said' : 'Speak to Pandesh');
    mic.disabled = Rec.state === 'starting' || Rec.state === 'transcribing';
    line.hidden = Rec.state === 'idle';
    $('voice-text').textContent = Rec.state === 'starting' ? 'Opening the microphone…'
      : listening ? 'Listening… tap the microphone when you are done'
        : Rec.state === 'transcribing' ? 'Understanding what you said…' : '';
    $('voice-cancel').hidden = Rec.state === 'transcribing';
    if (!listening) $('meter-fill').style.width = '0%';
  }

  // The globe: whether the next messages may use the internet. The same switch as on the PC; Core enforces "off".
  function renderInternet(on) {
    var b = $('net-btn');
    b.hidden = typeof on !== 'boolean';
    b.setAttribute('aria-pressed', on === false ? 'false' : 'true');
    b.title = on === false ? 'Internet is off' : 'Internet is on';
  }
  $('net-btn').addEventListener('click', function () {
    var on = $('net-btn').getAttribute('aria-pressed') !== 'true';
    $('net-btn').disabled = true;
    api('/api/internet', { method: 'POST', json: { on: on } }).then(function (r) {
      if (!r.ok || !r.data) { setComposerNote('The internet switch could not be changed.', true); return; }
      renderInternet(r.data.on);
      setComposerNote(r.data.on ? 'Internet is on: Pandesh may look things up online.' : 'Internet is off: your next messages stay on your PC.');
    }).catch(function () { setComposerNote('Could not reach the PC.', true); }).then(function () { $('net-btn').disabled = false; });
  });

  $('mic-btn').addEventListener('click', function () {
    if (Rec.state === 'listening') finishListening();
    else if (Rec.state === 'idle') startListening();
  });
  $('voice-cancel').addEventListener('click', function () { cancelListening('Stopped listening. Nothing was sent.'); });

  // Spoken replies: the phone's own voice, so the PC is not tied up playing audio.
  function maybeSpeak(attemptId, text) {
    if (S.readAloud === 'off') return;
    if (S.readAloud === 'voice' && !(attemptId && S.voiceAttempts.has(attemptId))) return;
    speak(text, false);
  }

  function speak(text, manual, done) {
    if (!('speechSynthesis' in window)) { if (manual) toast('This browser cannot read aloud.'); if (done) done(); return; }
    var plain = L.plainForSpeech(text);
    if (!plain) { if (done) done(); return; }
    try {
      window.speechSynthesis.cancel();
      var u = new SpeechSynthesisUtterance(plain);
      // Some phones never say that they are done: the talk goes on after the time the words take.
      var over = false; var finish = function () { if (over) return; over = true; clearTimeout(guard); S.speaking = false; if (done) done(); };
      var guard = done ? setTimeout(finish, 6000 + plain.length * 110) : 0;
      if (window.PandeshLive.isGerman(plain)) u.lang = 'de-DE';
      u.onend = u.onerror = finish;
      S.speaking = true;
      window.speechSynthesis.speak(u);
    } catch (e) { S.speaking = false; if (done) done(); }
  }

  function stopSpeaking() {
    try { if ('speechSynthesis' in window) window.speechSynthesis.cancel(); } catch (e) { /* ignore */ }
    S.speaking = false;
  }

  // ------------------------------------------------------------------------------------------------------------
  // Live: talking without touching the phone (live.js has the order of the talk and the picture)

  var LIVE_WORDS = { off: 'Tap the panda to talk', paused: 'Tap the panda to talk', listening: 'Listening…', understanding: 'Got it…', thinking: 'Thinking…', speaking: 'Speaking…', asking: 'I need your OK' };
  var ball = null; var screenLock = null; var bars = [];
  var Talk = window.PandeshLive.createTalk({
    listen: function () { startListening(); },
    stopListening: function () { cancelListening(''); },
    speak: function (text, done) { sayInLive(text, done); },
    stopSpeaking: function () { saying += 1; if (Sound.src) { try { Sound.src.stop(); } catch (e) { /* over already */ } Sound.src = null; } stopSpeaking(); },
    later: function (fn, ms) { setTimeout(fn, ms); },
    show: function (state) {
      $('view-live').setAttribute('data-state', state);
      setText('live-state', LIVE_WORDS[state]);
      $('live-ball').setAttribute('aria-label', state === 'speaking' ? 'Stop and listen to me' : state === 'listening' ? 'I am done, send it' : 'Start talking');
      $('live-mute').setAttribute('aria-pressed', state === 'paused' ? 'true' : 'false');
      $('live-mute').setAttribute('aria-label', state === 'paused' ? 'Listen again' : 'Pause listening');
      $('live-mute').disabled = state === 'off';
      $('live-card').hidden = state !== 'asking';
      if (ball) ball.set(state);
      if (state !== 'listening') liveLevel(0);
      keepAwake(state !== 'off' && state !== 'paused');
    },
  });
  function liveOn() { return Talk.state() !== 'off'; }

  // The PC's own voice, piece by piece; the phone's voice when the PC gives none, and for German.
  var Sound = { ctx: null, src: null, meter: null }; var saying = 0;
  function openSound() {
    var AC = window.AudioContext || window.webkitAudioContext; if (!AC) return;
    try { if (!Sound.ctx) { Sound.ctx = new AC(); Sound.meter = Sound.ctx.createAnalyser(); Sound.meter.fftSize = 512; Sound.meter.connect(Sound.ctx.destination); } if (Sound.ctx.state === 'suspended') Sound.ctx.resume(); } catch (e) { Sound.ctx = null; }
  }
  function soundOf(text) {
    var ctl = new AbortController(); var timer = setTimeout(function () { ctl.abort(); }, 12000);
    return fetch('/api/voice/speak', { method: 'POST', credentials: 'same-origin', cache: 'no-store', signal: ctl.signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: text }) }).then(function (r) {
      if (!r.ok || (r.headers.get('content-type') || '').indexOf('audio/') !== 0) throw new Error('no voice');
      return r.arrayBuffer();
    }).then(function (b) { return Sound.ctx.decodeAudioData(b); }).finally(function () { clearTimeout(timer); });
  }
  function play(buffer) {
    return new Promise(function (done) {
      var src = Sound.ctx.createBufferSource(); src.buffer = buffer; src.connect(Sound.meter); Sound.src = src;
      var data = new Uint8Array(Sound.meter.fftSize);
      var look = setInterval(function () { Sound.meter.getByteTimeDomainData(data); var top = 0; for (var i = 0; i < data.length; i += 4) top = Math.max(top, Math.abs(data[i] - 128)); if (ball) ball.level(Math.max(0.02, top / 90)); }, 60);
      var guard = setTimeout(end, buffer.duration * 1000 + 1500);
      function end() { clearInterval(look); clearTimeout(guard); done(); }
      src.onended = end; src.start();
    });
  }
  function sayInLive(text, done) {
    saying += 1; var mine = saying; var parts = window.PandeshLive.pieces(text);
    if (!Sound.ctx || !parts.length || window.PandeshLive.isGerman(text)) { speak(text, false, done); return; }
    var next = soundOf(parts[0]); next.catch(function () { /* handled where it is waited for */ });
    (function step(i) {
      if (mine !== saying) return;
      next.then(function (buffer) {
        if (mine !== saying) return;
        if (i + 1 < parts.length) { next = soundOf(parts[i + 1]); next.catch(function () { /* as above */ }); }
        return play(buffer).then(function () { if (mine !== saying) return; if (i + 1 < parts.length) step(i + 1); else done(); });
      }).catch(function () { if (mine === saying) speak(parts.slice(i).join(' '), false, done); });
    })(0);
  }
  function liveSay(text, quoted) { setText('live-said', quoted ? '“' + text + '”' : String(text || '').slice(0, 400)); }
  function liveAnswer(text) { var plain = L.plainForSpeech(L.plainStatus(text)); liveSay(plain); Talk.answer(plain); }
  function liveLevel(v) {
    var n = Math.max(0, Math.min(1, v)); if (ball) ball.level(n);
    bars.forEach(function (b, i) { var mid = 1 - Math.abs(i - (bars.length - 1) / 2) / (bars.length / 2); b.style.transform = 'scaleY(' + (0.12 + n * mid * (0.55 + 0.45 * Math.abs(Math.sin(i * 1.7 + Date.now() / 90)))).toFixed(2) + ')'; });
  }
  // The screen stays on while they talk, where the phone allows it.
  function keepAwake(on) {
    if (on && !screenLock && navigator.wakeLock) screenLock = navigator.wakeLock.request('screen').catch(function () { return null; });
    else if (!on && screenLock) { screenLock.then(function (l) { if (l) l.release().catch(function () { /* gone already */ }); }); screenLock = null; }
  }
  function showLive() {
    if (!ball) { ball = window.PandeshLive.createBall($('live-canvas')); for (var i = 0; i < 27; i += 1) { var b = h('i'); bars.push(b); $('live-wave').append(b); } liveLevel(0); }
    setText('live-where', (S.st && S.st.model ? S.st.model + ' · ' : '') + linkLabel());
    ball.set(Talk.state()); ball.start();
  }
  function hideLive() { if (ball) ball.stop(); Talk.end(); }
  function endLive() { Talk.end(); setTab('chat'); }
  $('live-ball').addEventListener('click', function () {
    if (Talk.state() === 'off') { liveSay(''); unlockSpeech(); openSound(); Talk.begin(); } else Talk.tap(function () { if (Rec.heard) finishListening(); });
  });
  $('live-mute').addEventListener('click', function () { if (Talk.state() === 'paused') Talk.tap(); else Talk.pause(); });
  $('live-end').addEventListener('click', endLive);
  $('live-type').addEventListener('click', function () { endLive(); input.focus(); });
  $('live-card').addEventListener('click', endLive);
  // Out of sight the microphone is closed.
  document.addEventListener('visibilitychange', function () { if (document.hidden && liveOn()) Talk.end(); });

  // ------------------------------------------------------------------------------------------------------------
  // Pairing

  var pairInput = $('pair-code');
  pairInput.addEventListener('input', function () {
    var formatted = L.formatCodeInput(pairInput.value);
    if (formatted !== pairInput.value) pairInput.value = formatted;
    setPairMsg('');
  });
  $('pair-form').addEventListener('submit', function (e) { e.preventDefault(); pair(pairInput.value); });

  function setPairMsg(text, isError) {
    var el = $('pair-msg');
    el.textContent = text || '';
    el.className = 'form-msg' + (isError ? ' error' : '');
  }

  function showPair(message) {
    closeStream();
    clearTimeout(retryTimer);
    setPhase('pairing');
    if (message) setPairMsg(message, false);
    // A code that came in the link (QR code) is used once, as soon as the PC is reachable.
    if (S.pendingCode) {
      var code = S.pendingCode;
      S.pendingCode = '';
      pair(code);
    }
  }

  function lostPairing() {
    var wasPaired = S.everLive || Boolean(S.device);
    S.device = null;
    S.st = null;
    S.messages = [];
    S.outbox = [];
    S.drafts.clear();
    S.chatsSupported = null;
    S.chatTitle = null;
    S.chatCurrentId = null;
    S.opening = null;
    S.streams.clear();
    S.receipts = null;
    msgEls.clear();
    receiptEls.clear();
    receiptOpen.clear();
    undoState.clear();
    undoSaid.clear();
    $('messages').replaceChildren();
    $('outbox').replaceChildren();
    $('live').replaceChildren();
    renderDecision();
    renderStatus();
    S.everLive = false;
    showPair(wasPaired ? 'This phone is not paired any more. Pair it again with a new code from your PC.' : '');
  }

  function pair(raw) {
    var code = L.normalizeCode(raw);
    if (!code) { setPairMsg('A code has 8 letters and digits, like ABCD-EFGH. Check it on your PC.', true); return; }
    var btn = $('pair-submit');
    btn.disabled = true;
    btn.textContent = 'Pairing…';
    setPairMsg('');
    api('/api/pair', { method: 'POST', json: { code: code }, timeout: 15000 }).then(function (r) {
      if (r.ok && r.data && r.data.ok) {
        S.device = r.data.device || null;
        pairInput.value = '';
        S.retry = 0;
        setPhase('connecting');
        connect();
        toast('Paired. This phone can now use Pandesh.');
        return;
      }
      setPairMsg((r.data && (r.data.message || r.data.error)) || 'Pairing did not work (' + r.status + ').', true);
    }).catch(function () {
      setPairMsg('This phone cannot reach your PC. Open “Can’t connect?” below.', true);
    }).finally(function () {
      btn.disabled = false;
      btn.textContent = 'Pair';
    });
  }

  // ------------------------------------------------------------------------------------------------------------
  // Tasks (Kandev development stories: their status and the decisions only a person can make)

  var allTasks = false;
  var tasksTimer = 0;
  var openTaskId = null;

  // Reminders and promises: what is late or due within two weeks; the rest on request.
  var openLater = false;
  function dueText(i) {
    var t = Date.parse(i.dueAt || '');
    if (!isFinite(t)) return 'no date';
    var d = new Date(t);
    return (i.overdue ? 'was due ' : '') + (d.toDateString() === new Date().toDateString() ? 'today' : d.toLocaleDateString([], { day: 'numeric', month: 'short', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' })) + ', ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  function closeOpenItem(i, how, button) {
    button.disabled = true;
    postTask('/api/open-items/close', { id: i.id, how: how }).then(function (r) {
      if (r && r.ok) { toast(how === 'done' ? 'Done.' : 'Cancelled.'); renderOpenItems(r.data.items || []); } else button.disabled = false;
    });
  }
  function openItemEl(i) {
    var word = i.kind === 'reminder' ? 'reminder' : 'promise';
    return h('li', { class: 'task' },
      h('h3', { class: 'task-title', text: i.title }),
      h('p', { class: 'task-meta', text: (i.kind === 'reminder' ? 'Reminder' : 'Promise') + ' · ' + dueText(i) }),
      i.detail && i.detail !== i.title ? h('p', { class: 'task-note', text: i.detail }) : null,
      h('div', { class: 'task-row' },
        h('button', { type: 'button', class: 'btn small primary', text: 'Done', onclick: function (e) { closeOpenItem(i, 'done', e.currentTarget); } }),
        h('button', { type: 'button', class: 'btn small', text: 'Cancel ' + word, onclick: function (e) { closeOpenItem(i, 'cancel', e.currentTarget); } })));
  }
  function renderOpenItems(items) {
    var later = items.filter(function (i) { var t = Date.parse(i.dueAt || ''); return isFinite(t) && t - Date.now() > 14 * 86400000; });
    var shown = openLater ? items : items.filter(function (i) { return later.indexOf(i) < 0; });
    $('open-items').hidden = items.length === 0;
    var more = $('open-later');
    more.hidden = later.length === 0;
    more.textContent = openLater ? 'Hide later ones' : later.length + ' later';
    more.onclick = function () { openLater = !openLater; renderOpenItems(items); };
    var list = $('open-list');
    list.replaceChildren.apply(list, shown.map(openItemEl));
  }
  function loadOpenItems() {
    return api('/api/open-items').then(function (r) { if (r.ok) renderOpenItems((r.data && r.data.items) || []); }).catch(function () { /* next time */ });
  }

  function startTasks() {
    loadOpenItems();
    loadTasks();
    clearInterval(tasksTimer);
    tasksTimer = setInterval(function () { if (document.visibilityState === 'visible') loadTasks(); }, 5000);
  }
  function stopTasks() {
    clearInterval(tasksTimer);
    // Off the tab, a slow check keeps the badge honest.
    tasksTimer = setInterval(function () { if (document.visibilityState === 'visible' && S.phase === 'live') loadTasks(); }, 30000);
  }

  function postTask(url, body) {
    return api(url, { method: 'POST', json: body || {} }).then(function (r) {
      if (r.status === 401) lostPairing();
      else if (!r.ok) toast((r.data && r.data.error) || 'That did not work.');
      return r;
    }).catch(function () { toast('Could not reach your PC.'); });
  }

  function loadTasks() {
    return api('/api/dev-stories' + (allTasks ? '?all=1' : '')).then(function (r) {
      if (r.status === 401) { lostPairing(); return; }
      if (r.ok) renderTasks(r.data || {});
    }).catch(function () { /* next poll */ });
  }

  function needsYou(s) {
    return Boolean((s.pendingApprovals && s.pendingApprovals.length) || s.status === 'delivery_approval' || (s.deviceVerification && s.deviceVerification.state === 'awaiting'));
  }

  function renderTasks(data) {
    var stories = Array.isArray(data.stories) ? data.stories : [];
    var running = (data.counts || {}).running || 0;
    $('tasks-counts').textContent = data.available === false
      ? 'Kandev, which runs development tasks, is not running on your PC.'
      : running ? running + ' running' : 'Nothing running.';
    var older = $('tasks-older');
    older.hidden = !data.older;
    older.textContent = allTasks ? 'Hide older ones' : data.older + ' older';
    older.onclick = function () { allTasks = !allTasks; loadTasks(); };
    $('tasks-empty').hidden = stories.length > 0;
    $('tasks-stop-all').hidden = !stories.some(function (s) { return s.status !== 'done'; });
    S.tasksNeedYou = stories.filter(needsYou).length;
    updateBadges();
    var list = $('tasks-list');
    list.replaceChildren.apply(list, stories.map(taskEl));
  }

  function taskEl(s) {
    var proof = { independent: 'independently verified', 'human-reviewed': 'reviewed by you', 'worker-only': 'worker tests only' }[s.verification] || '';
    var meta = [s.agent, s.status === 'done' ? 'completed' : s.phase, proof, s.commit].filter(Boolean).join(' · ');
    var li = h('li', { class: 'task' + (needsYou(s) ? ' needs-you' : '') },
      h('h3', { class: 'task-title', text: s.title }),
      h('p', { class: 'task-meta', text: meta }),
      s.waitingReason ? h('p', { class: 'task-note', text: s.waitingReason }) : null);
    var id = encodeURIComponent(s.id);
    (s.pendingApprovals || []).forEach(function (p) {
      li.append(h('div', { class: 'task-row' },
        h('span', { class: 'task-pending', text: p.what }),
        h('button', { type: 'button', class: 'btn small primary', text: 'Allow once', onclick: function (e) { e.currentTarget.disabled = true; postTask('/api/dev-stories/' + id + '/permissions/' + encodeURIComponent(p.pendingId), { allow: true }).then(loadTasks); } }),
        h('button', { type: 'button', class: 'btn small', text: 'Deny', onclick: function (e) { e.currentTarget.disabled = true; postTask('/api/dev-stories/' + id + '/permissions/' + encodeURIComponent(p.pendingId), { allow: false }).then(loadTasks); } })));
    });
    if (s.status === 'delivery_approval') {
      li.append(h('div', { class: 'task-row' }, h('button', { type: 'button', class: 'btn small primary', text: 'Approve after review', onclick: function (e) { e.currentTarget.disabled = true; postTask('/api/dev-stories/' + id + '/approve-review').then(loadTasks); } })));
    }
    if (s.status === 'blocked' || s.status === 'delivery_approval') {
      li.append(h('div', { class: 'task-row' }, h('button', { type: 'button', class: 'btn small', text: s.phase === 'stopped' ? 'Resume' : 'Retry', onclick: function (e) { e.currentTarget.disabled = true; postTask('/api/dev-stories/' + id + '/retry').then(loadTasks); } }),
        s.status === 'blocked' && s.phase !== 'stopped' ? h('button', { type: 'button', class: 'btn small', text: 'Close', onclick: function (e) { e.currentTarget.disabled = true; postTask('/api/dev-stories/' + id + '/close').then(loadTasks); } }) : null));
    }
    if (s.deviceVerification && s.deviceVerification.state === 'awaiting') {
      li.append(h('p', { class: 'task-note', text: 'Check this on this phone: ' + (s.deviceVerification.instructions || []).join('; ') }));
      li.append(h('div', { class: 'task-row' },
        h('button', { type: 'button', class: 'btn small primary', text: 'Works on this phone', onclick: function (e) { e.currentTarget.disabled = true; postTask('/api/dev-stories/' + id + '/device-verified', { ok: true }).then(loadTasks); } }),
        h('button', { type: 'button', class: 'btn small danger', text: 'Fails on this phone', onclick: function (e) { e.currentTarget.disabled = true; postTask('/api/dev-stories/' + id + '/device-verified', { ok: false }).then(loadTasks); } })));
    }
    li.append(h('div', { class: 'task-row' }, h('button', { type: 'button', class: 'btn small ghost', text: 'Details', onclick: function () { openTask(s.id); } })));
    return li;
  }

  function openTask(id) {
    openTaskId = id;
    api('/api/dev-stories/' + encodeURIComponent(id)).then(function (r) {
      if (r.status === 401) { lostPairing(); return; }
      if (!r.ok || !r.data || !r.data.story || openTaskId !== id) return;
      var d = r.data;
      var panel = $('task-detail');
      var timeline = h('ul');
      (d.timeline || []).forEach(function (t) { timeline.append(h('li', { text: t.event + ' · ' + new Date(t.at).toLocaleString() + (t.text ? ' · ' + t.text : '') })); });
      panel.replaceChildren(
        h('div', { class: 'page-head' }, h('h3', { class: 'task-title', text: d.story.title }), h('button', { type: 'button', class: 'btn small', text: 'Close', onclick: function () { openTaskId = null; panel.hidden = true; } })),
        h('p', { class: 'task-meta', text: [d.story.agent, d.story.status === 'done' ? 'completed' : d.story.phase, d.story.commit ? 'commit ' + d.story.commit : ''].filter(Boolean).join(' · ') }),
        d.changedFiles && d.changedFiles.length ? h('h4', { text: 'Changed files' }) : null,
        d.changedFiles && d.changedFiles.length ? h('p', { class: 'task-note', text: d.changedFiles.join(', ') }) : null,
        h('h4', { text: 'Timeline' }),
        timeline);
      panel.hidden = false;
      panel.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }).catch(function () { toast('Could not reach your PC.'); });
  }

  $('tasks-stop-all').addEventListener('click', function () {
    if (!window.confirm('Stop all development tasks? Nothing restarts until you resume it.')) return;
    postTask('/api/dev-stories/stop-all').then(loadTasks);
  });

  // ------------------------------------------------------------------------------------------------------------
  // PC tab

  var healthTimer = 0;
  function startHealth() {
    loadHealth();
    clearInterval(healthTimer);
    healthTimer = setInterval(function () { if (document.visibilityState === 'visible') loadHealth(); }, 5000);
  }
  function stopHealth() { clearInterval(healthTimer); healthTimer = 0; }

  function gb(bytes) {
    if (bytes == null || !isFinite(bytes)) return null;
    return (bytes / 1073741824).toFixed(bytes >= 10737418240 ? 0 : 1) + ' GB';
  }

  function setText(id, text) { $(id).textContent = text; }

  function loadHealth() {
    api('/api/telemetry').then(function (r) {
      if (r.status === 401) { lostPairing(); return; }
      if (!r.ok || !r.data) { setText('h-status', 'Health readings are not available right now.'); return; }
      var t = r.data;
      var cpu = t.cpu || {};
      setText('h-cpu', cpu.available && cpu.value != null ? cpu.value + '%' : (cpu.detail || 'Unavailable'));
      var mem = t.memory || {};
      setText('h-ram', mem.available ? mem.usedPercent + '% · ' + gb(mem.usedBytes) + ' of ' + gb(mem.totalBytes) : 'Unavailable');
      var gpu = t.gpu || {};
      setText('h-gpu', gpu.available ? (gpu.name || 'GPU') : 'Unavailable');
      var load = [];
      if (gpu.usagePercent != null) load.push(gpu.usagePercent + '%');
      if (gpu.temperatureC != null) load.push(gpu.temperatureC + ' °C');
      setText('h-gpu-load', load.length ? load.join(' · ') : 'Unavailable');
      setText('h-vram', gpu.vramUsedBytes != null && gpu.vramTotalBytes != null ? gb(gpu.vramUsedBytes) + ' of ' + gb(gpu.vramTotalBytes) : 'Unavailable');
      var disk = t.disk || {};
      setText('h-disk', disk.available ? disk.usedPercent + '% used · ' + gb(disk.freeBytes) + ' free' : (disk.blocker || 'Unavailable'));
      setText('h-ollama', t.ollama && t.ollama.reachable ? 'Running' : 'Not reachable');
      setText('h-status', 'Live · updated ' + new Date(t.collectedAt || Date.now()).toLocaleTimeString());
    }).catch(function () { setText('h-status', 'Could not reach your PC. Retrying…'); });
  }

  function renderPcAssistant() {
    var st = S.st;
    setText('pc-core', !st ? '—' : st.coreState === 'connected' ? 'Ready' : st.coreState === 'connecting' ? 'Starting…' : 'Not running');
    setText('pc-model', st ? st.model || 'Auto' : '—');
    setText('pc-workspace', st && st.workspace ? st.workspace : 'None selected');
    setText('pc-link', linkLabel());
  }

  /** How this page reached the PC: the secure Tailscale link, the PC itself, or the home network. */
  function linkKind() {
    if (S.secure) return 'secure';
    return /^(?:127\.\d+\.\d+\.\d+|localhost|\[::1\])$/.test(location.hostname) ? 'local' : 'wifi';
  }

  function linkLabel() {
    var kind = linkKind();
    return kind === 'secure' ? 'Secure (https, Tailscale)' : kind === 'local' ? 'This PC (local address)' : 'Home Wi-Fi (http): no voice, no install';
  }

  // ------------------------------------------------------------------------------------------------------------
  // Chrome: connection pill, banner, which view shows, badges

  function show(id, visible) { $(id).hidden = !visible; }

  function renderChrome() {
    var p = S.phase;
    var st = S.st;
    var pill = $('conn-pill');
    var label;
    var tone;
    if (p === 'live') {
      if (st && st.coreState === 'offline') { label = 'PC engine off'; tone = 'bad'; }
      else if (st && st.coreState === 'connecting') { label = 'PC starting'; tone = 'busy'; }
      else { label = 'Connected'; tone = 'ok'; }
    } else if (p === 'boot' || p === 'connecting') { label = 'Connecting…'; tone = 'busy'; }
    else if (p === 'reconnecting') { label = 'Reconnecting…'; tone = 'busy'; }
    else if (p === 'offline') { label = 'Offline'; tone = 'bad'; }
    else { label = 'Not paired'; tone = 'muted'; }
    pill.textContent = label;
    pill.setAttribute('data-tone', tone);

    var kind = linkKind();
    $('brand-sub').textContent = st && p === 'live'
      ? (st.model || 'Auto') + ' · ' + (st.modelNote ? st.modelNote : kind === 'secure' ? 'secure link' : kind === 'local' ? 'this PC' : 'home Wi-Fi')
      : 'Your assistant on your PC';

    var bootVisible = p === 'boot' || (p === 'connecting' && !S.everLive && !st);
    var appVisible = p === 'live' || p === 'connecting' || p === 'reconnecting' || (p === 'offline' && S.everLive);
    var mainVisible = appVisible && !bootVisible;
    show('view-boot', bootVisible);
    show('view-pair', p === 'pairing');
    show('view-offline', p === 'offline' && !S.everLive);
    show('tabbar', mainVisible);
    ['chat', 'live', 'tasks', 'pc'].forEach(function (t) { show('view-' + t, mainVisible && S.tab === t); });
    $('menu-btn').hidden = p === 'pairing' || p === 'boot';

    renderBanner();
    renderSheetConnection();
    if (p === 'offline' && !S.everLive) renderOfflineCountdown();
  }

  function renderBanner() {
    var banner = $('banner');
    var text = $('banner-text');
    var action = $('banner-action');
    var p = S.phase;
    var st = S.st;
    var msg = '';
    var tone = 'warn';
    var act = null;
    if (S.everLive && p === 'reconnecting') msg = 'Reconnecting to your PC…';
    else if (S.everLive && p === 'offline') { msg = 'Can’t reach your PC. ' + countdownText(); tone = 'bad'; act = 'Retry'; }
    else if (p === 'live' && st && st.coreState === 'connecting') msg = 'Pandesh is starting on your PC…';
    else if (p === 'live' && st && st.coreState === 'offline') { msg = 'Pandesh’s engine on your PC is not running. Open Pandesh on the PC.'; tone = 'bad'; }
    banner.hidden = !msg;
    banner.setAttribute('data-tone', tone);
    text.textContent = msg;
    action.hidden = !act;
    if (act) action.textContent = act;
    clearInterval(countdownTimer);
    if (p === 'offline') countdownTimer = setInterval(function () { if (S.everLive) text.textContent = 'Can’t reach your PC. ' + countdownText(); else renderOfflineCountdown(); }, 1000);
  }

  function countdownText() {
    var s = Math.max(0, Math.ceil((S.nextRetryAt - Date.now()) / 1000));
    return s > 0 ? 'Trying again in ' + s + ' s.' : 'Trying again…';
  }

  function renderOfflineCountdown() {
    $('offline-next').textContent = countdownText();
  }

  $('banner-action').addEventListener('click', retryNow);
  $('offline-retry').addEventListener('click', retryNow);

  function updateBadges() {
    var decision = Boolean(S.st && S.st.decision);
    var chatBadge = $('badge-chat');
    chatBadge.hidden = !(decision && S.tab !== 'chat');
    chatBadge.textContent = '1';
    var tasksBadge = $('badge-tasks');
    tasksBadge.hidden = !(S.tasksNeedYou > 0 && S.tab !== 'tasks');
    tasksBadge.textContent = String(S.tasksNeedYou);
    document.title = decision ? '(1) Pandesh' : 'Pandesh';
  }

  // Tabs
  Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (btn) {
    btn.addEventListener('click', function () { setTab(btn.getAttribute('data-tab')); });
  });

  function setTab(tab) {
    S.tab = tab;
    Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (b) {
      b.setAttribute('aria-current', b.getAttribute('data-tab') === tab ? 'page' : 'false');
    });
    renderChrome();
    if (tab === 'tasks') startTasks(); else stopTasks();
    if (tab === 'live') showLive(); else hideLive();
    if (tab === 'pc') { startHealth(); renderPcAssistant(); } else stopHealth();
    if (tab === 'chat') stickToBottom(true);
    updateBadges();
  }

  // ------------------------------------------------------------------------------------------------------------
  // Settings sheet

  var lastFocus = null;
  // The model menu: the same selection service as the PC (verified by Core before it says so).
  function loadModels() {
    api('/api/model').then(function (r) {
      var d = r.data || {};
      var sel = $('model-select');
      if (!r.ok || !d.ok) { setText('model-state', (d && d.message) || 'The model list is not available.'); return; }
      sel.textContent = '';
      var listed = d.choices || [];
      function add(value, label, into) { var o = document.createElement('option'); o.value = value; o.textContent = label; (into || sel).appendChild(o); return o; }
      function addModel(c, into) { add(c.ref, c.label + (c.loaded ? ' · loaded' : ''), into); }
      if (d.auto) add('auto', 'Auto');
      listed.filter(function (c) { return !c.advanced; }).forEach(function (c) { addModel(c); });
      // The uncensored ones stand apart, as in the PC's menu: only the person picks them, never Auto.
      var byHand = listed.filter(function (c) { return c.advanced; });
      if (byHand.length) {
        var group = document.createElement('optgroup');
        group.label = 'Uncensored (only you pick these)';
        byHand.forEach(function (c) { addModel(c, group); });
        sel.appendChild(group);
      }
      sel.value = d.selected || 'auto';
      // The model in use cannot be picked right now (its program is closed): it is still named, and the rest of the list works.
      if (sel.selectedIndex < 0) { add(d.selected || 'auto', d.selected ? d.selected + ' · not available now' : 'Auto').disabled = true; sel.value = d.selected || 'auto'; }
      setText('model-state', d.loading ? 'Loading ' + d.loading + '…' : 'Answering with ' + sel.options[sel.selectedIndex].text.replace(' · loaded', '') + '.');
    }).catch(function () { setText('model-state', 'The model list is not available.'); });
  }
  $('model-select').addEventListener('change', function () {
    var ref = $('model-select').value;
    setText('model-state', 'Switching…');
    api('/api/model', { method: 'POST', json: { action: 'select', ref: ref }, timeout: 200000 }).then(function (r) {
      var d = r.data || {};
      setText('model-state', r.ok && d.ok ? (d.label || ref) + (d.appliesTo === 'next_turn' ? ' answers after the current task. Press Stop to switch now.' : ' is ready.') : (d.message || 'That model could not be selected.'));
      if (!(r.ok && d.ok)) loadModels();
    }).catch(function () { setText('model-state', 'Could not reach the PC.'); loadModels(); });
  });

  function openSheet() {
    lastFocus = document.activeElement;
    $('sheet-backdrop').hidden = false;
    $('sheet').hidden = false;
    renderSheetConnection();
    renderReadAloud();
    renderInstall();
    loadAlerts();
    renderApp();
    loadModels();
    $('sheet-close').focus();
  }
  // The PC hands the app out itself. In the app, only a newer one is worth a word.
  function renderApp() {
    var android = /Android/.test(navigator.userAgent) && window.isSecureContext;
    $('app-section').hidden = Boolean(app) || !android;
    $('app-open').hidden = Boolean(app);
    if (!android) return;
    api('/api/app').then(function (r) {
      var build = r.ok && r.data.build, has = app && app.build ? app.build() : 0;
      if (!build || (app && build <= has)) { $('app-get').hidden = true; return; }
      setText('app-get-text', app ? 'A newer app is ready on your PC. Open the finished download to install it.' : 'Pandesh as an app of its own: alerts with Yes and No, a widget, and sharing from other apps. It comes from your PC. Android asks whether it may be installed.');
      $('app-get-btn').textContent = app ? 'Update the app' : 'Get the app';
      $('app-get').hidden = false; $('app-section').hidden = false;
    }).catch(function () { /* an older PC has none */ });
  }
  function closeSheet() {
    $('sheet-backdrop').hidden = true;
    $('sheet').hidden = true;
    if (lastFocus && lastFocus.focus) lastFocus.focus();
  }
  $('menu-btn').addEventListener('click', openSheet);
  $('sheet-close').addEventListener('click', closeSheet);
  $('sheet-backdrop').addEventListener('click', closeSheet);
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !$('sheet').hidden) closeSheet(); });

  function renderSheetConnection() {
    if ($('sheet').hidden) return;
    setText('c-status', $('conn-pill').textContent);
    setText('c-link', linkLabel());
    setText('c-device', S.device ? S.device.name : '—');
    setText('c-last', S.lastEventAt ? new Date(S.lastEventAt).toLocaleTimeString() : '—');
  }

  $('reconnect-btn').addEventListener('click', function () { closeSheet(); retryNow(); });

  function renderReadAloud() {
    Array.prototype.forEach.call(document.querySelectorAll('#read-aloud button'), function (b) {
      b.setAttribute('aria-checked', b.getAttribute('data-value') === S.readAloud ? 'true' : 'false');
    });
  }
  Array.prototype.forEach.call(document.querySelectorAll('#read-aloud button'), function (b) {
    b.addEventListener('click', function () {
      S.readAloud = b.getAttribute('data-value');
      prefSet('readAloud', S.readAloud);
      if (S.readAloud === 'off') stopSpeaking();
      renderReadAloud();
    });
  });

  var installEvent = null;
  window.addEventListener('beforeinstallprompt', function (e) { e.preventDefault(); installEvent = e; renderInstall(); });
  window.addEventListener('appinstalled', function () { installEvent = null; renderInstall(); toast('Pandesh is installed.'); });

  function isStandalone() {
    return (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true;
  }

  function renderInstall() {
    var section = $('install-section');
    var text = $('install-text');
    var btn = $('install-btn');
    if (isStandalone() || app) { section.hidden = true; return; }
    section.hidden = false;
    btn.hidden = true;
    if (!window.isSecureContext) {
      text.textContent = 'Installing needs the secure link (https, through Tailscale). On this Wi-Fi link you can still add a shortcut from the browser menu.';
    } else if (installEvent) {
      text.textContent = 'Put Pandesh on your home screen. It opens on its own, like an app.';
      btn.hidden = false;
    } else if (/iPhone|iPad/.test(navigator.userAgent)) {
      text.textContent = 'In Safari, tap Share, then Add to Home Screen.';
    } else {
      text.textContent = 'Open the browser menu (⋮), then Install app or Add to Home screen.';
    }
  }
  $('install-btn').addEventListener('click', function () {
    if (!installEvent) return;
    var prompt = installEvent;
    installEvent = null;
    prompt.prompt();
    prompt.userChoice.finally(renderInstall);
  });

  // The Android app (apps/android) shows this page and adds two things: alerts over its own line to the PC, and what other apps share.
  var app = window.PandeshApp && typeof window.PandeshApp.version === 'function' ? window.PandeshApp : null;
  function takeShared() {
    var s = app && S.device ? app.shared() : '';
    if (!s) return;
    try { s = JSON.parse(s); } catch (e) { return; }
    var list = s.files.slice(0, MAX_FILES).map(function (f, i) {
      var b = app.sharedFile(i);
      if (!b) { toast(f.name + ' could not be read.'); return null; }
      var raw = atob(b), bytes = new Uint8Array(raw.length);
      for (var k = 0; k < raw.length; k++) bytes[k] = raw.charCodeAt(k);
      return new File([bytes], f.name, { type: f.type === 'null' ? '' : f.type });
    }).filter(Boolean);
    app.sharedTaken();
    setTab('chat');
    // It waits in the message box: what to do with it is for the person to say.
    if (s.text) { input.value = (input.value.trim() ? input.value.trim() + '\n' : '') + s.text; autoGrow(); }
    // Asked in the assistant's panel, it was sent there already.
    S.sendWhenReady = Boolean(s.send && s.text);
    if (list.length) addFiles(list); else renderFiles();
    if (!s.send) input.focus();
  }
  // A quick button outside the page (widget, quick settings, the app's icon).
  function takeGo() {
    var way = app && app.go && S.device ? app.go() : '';
    if (way === 'talk') { input.blur(); setTab('live'); if (Talk.state() === 'off') $('live-ball').click(); }
    if (way === 'type') { setTab('chat'); input.focus(); app.keyboard(); }
  }
  function showAppAlerts() {
    alertsOn = app.alertsOn();
    showAlerts(alertsOn ? 'This phone gets your reminders and is told when a job is done or needs you, also when the app is closed. They come straight from your PC.' : 'Get your reminders here and be told when a job is done or needs you, also when the app is closed.', true);
  }
  if (app) {
    window.addEventListener('pandesh-shared', takeShared);
    window.addEventListener('pandesh-go', takeGo);
    if (app.add) {
      $('quick-section').hidden = false;
      $('widget-btn').addEventListener('click', function () { app.add('widget'); });
      $('tile-btn').addEventListener('click', function () { app.add('tile'); });
      $('abilities-section').hidden = app.version() < 3;
      $('abilities-btn').addEventListener('click', function () { app.add('abilities'); });
    }
    window.addEventListener('pandesh-alerts', showAppAlerts);
  }
  $('app-btn').addEventListener('click', function () {
    var btn = $('app-btn'); btn.disabled = true;
    api('/api/app/handoff', { method: 'POST', json: {} }).then(function (r) {
      if (!r.ok) throw new Error();
      // Named by its package: no other app on the phone can take the code.
      location.href = 'intent://open?u=' + encodeURIComponent(location.origin) + '&pair=' + encodeURIComponent(r.data.code) + '#Intent;scheme=pandesh;package=app.pandesh.phone;end';
    }).catch(function () { toast('Could not reach your PC.'); }).finally(function () { btn.disabled = false; });
  });

  // Alerts while this page is closed. The PC encrypts them for this browser; the push service in between cannot read them.
  var alertsOn = false;
  function alertsWorker() {
    if (!window.isSecureContext) return Promise.reject(new Error('Alerts need the secure link (https, through Tailscale).'));
    if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
      return Promise.reject(new Error(/iPhone|iPad/.test(navigator.userAgent) && !isStandalone() ? 'On an iPhone, first add Pandesh to the Home Screen and open it from there.' : 'This browser cannot show alerts.'));
    }
    return navigator.serviceWorker.ready;
  }
  function showAlerts(text, canSwitch) {
    setText('alerts-text', text);
    $('alerts-btn').hidden = !canSwitch;
    $('alerts-btn').textContent = alertsOn ? 'Turn off alerts' : 'Turn on alerts';
    $('alerts-test-btn').hidden = !alertsOn;
    $('quiet-box').hidden = !alertsOn;
  }
  function loadAlerts() {
    if (app) return api('/api/alerts').then(function (r) { showAppAlerts(); if (r.ok) showQuiet(r.data.quiet || null); }).catch(showAppAlerts);
    return alertsWorker().then(function (reg) {
      return Promise.all([api('/api/alerts'), reg.pushManager.getSubscription()]);
    }).then(function (r) {
      if (!r[0].ok) throw new Error('Your PC could not say whether alerts are on.');
      alertsOn = !!(r[0].data.on && r[1] && Notification.permission === 'granted');
      showQuiet(r[0].data.quiet || null);
      if (Notification.permission === 'denied') showAlerts('Alerts are blocked for Pandesh in this browser. Allow notifications in the site settings.', false);
      else showAlerts(alertsOn ? 'This phone gets your reminders and is told when a job is done or needs you, also when Pandesh is closed.' : 'Get your reminders here and be told when a job is done or needs you, also when Pandesh is closed.', true);
    }).catch(function (e) { alertsOn = false; showAlerts(e.message || 'Alerts are not available right now.', false); });
  }
  function keyBytes(key) {
    var s = atob(key.replace(/-/g, '+').replace(/_/g, '/'));
    var out = new Uint8Array(s.length);
    for (var i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
  }
  function sameKey(buffer, key) {
    if (!buffer) return true;
    var a = new Uint8Array(buffer), b = keyBytes(key);
    return a.length === b.length && Array.prototype.every.call(a, function (x, i) { return x === b[i]; });
  }
  function subscribeAlerts(reg, key) {
    return reg.pushManager.getSubscription().then(function (sub) {
      // An address made for another key (Pandesh was set up anew) cannot be used.
      if (sub && !sameKey(sub.options && sub.options.applicationServerKey, key)) return sub.unsubscribe().then(function () { return null; });
      return sub;
    }).then(function (sub) {
      if (sub) return sub;
      // The browser asks its maker's push service for an address. Now and then that never answers: then the button must not stay dead.
      return Promise.race([
        reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) }),
        new Promise(function (_, no) { setTimeout(function () { no(new Error('The push service of your browser did not answer. Wait a minute, then try again.')); }, 25000); }),
      ]);
    }).then(function (sub) { return api('/api/alerts', { method: 'POST', json: { on: true, subscription: sub.toJSON() } }); });
  }
  // The browser may change its address by itself. A phone with alerts on tells the PC the present one at every start.
  function renewAlerts() {
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    alertsWorker().then(function (reg) { return Promise.all([reg, reg.pushManager.getSubscription()]); }).then(function (r) {
      if (!r[1]) return null;
      return api('/api/alerts').then(function (a) { return a.ok ? subscribeAlerts(r[0], a.data.key) : null; });
    }).catch(function () { /* the menu says what is wrong */ });
  }
  $('alerts-btn').addEventListener('click', function () {
    var btn = $('alerts-btn');
    if (app) {
      if (alertsOn) api('/api/alerts', { method: 'POST', json: { on: false } }).catch(function () { /* the app stops asking by itself */ });
      app.setAlerts(!alertsOn); setTimeout(showAppAlerts, 300); return;
    }
    btn.disabled = true;
    setText('alerts-text', alertsOn ? 'Turning alerts off…' : 'Turning alerts on. This can take up to half a minute.');
    var work = alertsOn
      ? api('/api/alerts', { method: 'POST', json: { on: false } }).then(alertsWorker).then(function (reg) { return reg.pushManager.getSubscription(); }).then(function (sub) { return sub && sub.unsubscribe(); })
      // The question of the browser comes first: it is only shown right after a tap.
      : Promise.resolve(window.Notification && Notification.requestPermission()).then(function (p) {
        if (p !== 'granted') return null;
        return Promise.all([alertsWorker(), api('/api/alerts')]).then(function (r) { return subscribeAlerts(r[0], r[1].data.key); }).then(function (r) { if (!r.ok) throw new Error((r.data && r.data.message) || 'Alerts could not be turned on.'); });
      });
    work.then(loadAlerts).catch(function (e) { showAlerts((e && e.message) || 'That did not work. Try again.', true); }).finally(function () { btn.disabled = false; });
  });
  // Quiet hours belong to the PC and hold for every phone. Reminders you set yourself still come.
  function showQuiet(q) {
    $('quiet-on').checked = !!q; $('quiet-times').hidden = !q;
    if (q) { $('quiet-from').value = q.from; $('quiet-to').value = q.to; }
    setText('quiet-text', q ? 'From ' + q.from + ' to ' + q.to + ' alerts wait and then come together as one. Reminders still come on time. This holds for all your phones.' : '');
  }
  function saveQuiet() {
    var on = $('quiet-on').checked; var quiet = on ? { from: $('quiet-from').value, to: $('quiet-to').value } : null;
    api('/api/alerts', { method: 'POST', json: { quiet: quiet } }).then(function (r) {
      if (r.ok) { showQuiet(r.data.quiet || null); return; }
      setText('quiet-text', (r.data && r.data.message) || 'That could not be saved. Try again.');
    }).catch(function () { setText('quiet-text', 'Your PC cannot be reached. Nothing was changed.'); });
  }
  ['quiet-on', 'quiet-from', 'quiet-to'].forEach(function (id) { $(id).addEventListener('change', saveQuiet); });
  $('alerts-test-btn').addEventListener('click', function () {
    api('/api/alerts/test', { method: 'POST', json: {} }).then(function (r) { toast(r.ok ? 'Sent. It should show up in a moment.' : (r.data && r.data.message) || 'The alert could not be sent.'); if (!r.ok) loadAlerts(); }).catch(function () { toast('Could not reach your PC.'); });
  });

  $('unpair-btn').addEventListener('click', function () {
    if (!window.confirm('Unpair this phone? You will need a new code from your PC to use Pandesh here again.')) return;
    api('/api/logout', { method: 'POST', json: {} }).finally(function () { closeSheet(); lostPairing(); setPairMsg('This phone is unpaired.'); });
  });

  // ------------------------------------------------------------------------------------------------------------
  // Toast

  var toastTimer = 0;
  function toast(text) {
    var el = $('toast');
    el.textContent = text;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.hidden = true; }, 3200);
  }

  // ------------------------------------------------------------------------------------------------------------
  // Start

  if ('serviceWorker' in navigator && window.isSecureContext) {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(function () { /* the app works without it */ });
  }
  renderVoice();
  updateHero();
  stopTasks();
  boot();
})();
