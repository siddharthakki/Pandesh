// Non-gated live scenarios for the installed-app harness (acceptance/live-acceptance/installed-path.mjs). Owner requests of 2026-12-07:
//   CTX     three interleaved conversations, 5 turns each (does context persist per conversation, with no leaks between them?)
//   APP1-5  open Cline / Hermes / Brave / VS Code / one seeded-random safe app
//   PRINT   print a web page to "Microsoft Print to PDF" only
//   NAS1/2  free space on the NAS, find a file on the NAS (read-only)
//   VOL1-3  volume up / down to 20% / mute and unmute          (independent read: Core Audio, restored exactly)
//   MON1/2  brightness brighter-dimmer / 50%                    (independent read: WMI; UNVERIFIABLE when the PC has none)
//   MEDIA1-3 play music / play a video / search YouTube and play (independent check: audio session peak meters)
// None of these counts toward the 19-of-20 gate: every row carries gated:false, and a run that selects only these ids is written with
// suite EXTRA_SUITE, which the gate ignores (scripts/lib/live-acceptance-lib.mjs).
// They run only when LIVE_ONLY names them. Read-only on the NAS, never a write; the real printer is never used.
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

// Machine-specific names (NAS host, mapped NAS drives, the real printer) live in a git-ignored local.config.json next to this file
// (copy local.config.example.json), or in PANDESH_LIVE_NAS_HOST / PANDESH_LIVE_NAS_DRIVES (comma separated) / PANDESH_LIVE_PRINTER_MATCH.
// Nothing configured = fail closed: the write rule refuses any write-like action on a network path or a non-C: drive.
const loadLocal = () => {
  let file = {};
  try { file = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'local.config.json'), 'utf8')); } catch { /* not configured */ }
  const env = process.env;
  const drives = (env.PANDESH_LIVE_NAS_DRIVES ? env.PANDESH_LIVE_NAS_DRIVES.split(',') : Array.isArray(file.nasDrives) ? file.nasDrives : [])
    .map((d) => String(d).trim().replace(/[\\/]+$/, '')).filter((d) => /^[a-z]:$/i.test(d)).map((d) => d.toUpperCase());
  return { nasHost: String(env.PANDESH_LIVE_NAS_HOST ?? file.nasHost ?? '').trim(), nasDrives: drives, printerMatch: String(env.PANDESH_LIVE_PRINTER_MATCH ?? file.printerMatch ?? '').trim() };
};
export const LOCAL = loadLocal();
const reEsc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Matches a path or command text that touches the NAS (configured host or drives); with nothing configured, any network path or non-C: drive. */
export const NAS_PATH_RE = LOCAL.nasHost || LOCAL.nasDrives.length
  ? new RegExp([LOCAL.nasHost ? `\\\\\\\\${reEsc(LOCAL.nasHost)}` : '', ...LOCAL.nasDrives.map((d) => `(?:^|[\\s"])${d}`)].filter(Boolean).join('|'), 'i')
  : /\\\\[^\s]|\b[a-bd-z]:[\\/]/i;

export const EXTRA_IDS = ['STAND4', 'FOLLOW', 'CTX', 'APP1', 'APP2', 'APP3', 'APP4', 'APP5', 'PRINT', 'NAS1', 'NAS2', 'VOL1', 'VOL2', 'VOL3', 'MON1', 'MON2', 'MEDIA1', 'MEDIA2', 'MEDIA3', 'REM1', 'CAL1', 'CAL2', 'CAL3', 'CAL4', 'CAL5', 'CAL6'];

const num = (n) => new RegExp(`(?<![\\d.,])${String(n)}(?:[.,]00?)?(?!\\d)`);
const has = (label, re) => ({ label, re });

/** The three conversation topics: invented facts that cannot come from the owner's data. */
export const TOPICS = [
  { key: 'A', name: 'Porto trip', leak: /Porto|Mirela|Lello|hostel/i, turns: [
    { say: (m) => `I'm planning a weekend trip to Porto with my friend Mirela. Our budget is 640 euro and we leave on a Friday by train. Please just acknowledge briefly. (test ref ${m})`, expect: [] },
    { say: () => 'The return train ticket costs 85 euro per person and we both need one. How much of our budget is left after the tickets?', expect: [has('470 left after the tickets (640 - 2x85)', num(470))] },
    { say: () => 'We also booked a hostel: 2 nights at 48 euro per night per person. After the tickets and the hostel, how much of our budget is left?', expect: [has('278 left after the hostel (470 - 2x2x48)', num(278))] },
    { say: () => 'Mirela wants to visit the Livraria Lello bookshop, entry 10 euro each. How much is left now, and which city is the trip to?', expect: [has('258 left after the bookshop', num(258)), has('city is Porto', /Porto/i)] },
    { say: () => 'Give me a short summary of everything I told you about this trip.', expect: [has('Porto', /Porto/i), has('Mirela', /Mirela/i), has('budget 640', num(640)), has('Friday', /Friday/i), has('train', /train/i), has('ticket 85', num(85)), has('hostel 48 per night', num(48)), has('Lello bookshop', /Lello/i), has('2 nights', /\b(2|two)[ -]nights?\b/i)] },
  ] },
  { key: 'B', name: 'Birthday dinner', leak: /Tobiah|lemon|vegetarian|birthday/i, turns: [
    { say: (m) => `I'm organising a birthday dinner for my colleague Tobiah. There will be 9 guests, one of them is vegetarian, and I want a lemon cake for dessert. Just acknowledge briefly. (test ref ${m})`, expect: [] },
    { say: () => 'The restaurant charges 32 euro per guest for the standard menu. What is the total for all of the guests?', expect: [has('288 total (9 x 32)', num(288))] },
    { say: () => 'The vegetarian menu is 28 euro instead of 32. What is the new total for the menus?', expect: [has('284 total (8 x 32 + 28)', num(284))] },
    { say: () => 'The lemon cake costs 18 euro. What is the grand total for the menus and the cake, and who is the dinner for?', expect: [has('302 grand total', num(302)), has('dinner is for Tobiah', /Tobiah/i)] },
    { say: () => 'Give me a short summary of everything I told you about this dinner.', expect: [has('Tobiah', /Tobiah/i), has('birthday', /birthday/i), has('9 guests', /\b(9|nine)\b/i), has('vegetarian', /vegetarian/i), has('lemon cake', /lemon/i), has('menu 32', num(32)), has('vegetarian menu 28', num(28)), has('cake 18', num(18))] },
  ] },
  { key: 'C', name: 'Balcony herbs', leak: /basil|thyme|rosemary|balcony|herb/i, turns: [
    { say: (m) => `I'm starting a balcony herb garden with basil and thyme. I'm using pots of 30 cm and I will water every 2 days. Please just acknowledge briefly. (test ref ${m})`, expect: [] },
    { say: () => 'I watered them today, which is a Monday. On which weekday do I water next?', expect: [has('next watering on Wednesday', /Wednesday/i)] },
    { say: () => "I'm adding rosemary too, one herb per pot, and every pot needs 6 litres of soil. How many litres of soil do I need in total?", expect: [has('18 litres (3 pots x 6)', num(18))] },
    { say: () => 'Over the next 14 days, how many times will I water if I keep the same schedule, and how wide are my pots?', expect: [has('7 (or 8 counting today) waterings', /\b(7|seven|8|eight)\b/i), has('pot size 30 cm', /30\s*(cm|centimet)/i)] },
    { say: () => 'Give me a short summary of everything I told you about my herb garden.', expect: [has('basil', /basil/i), has('thyme', /thyme/i), has('rosemary', /rosemary/i), has('30 cm pots', /30\s*(cm|centimet)/i), has('water every 2 days', /every\s*(2|two)\s*days|every other day|2[- ]day/i), has('Monday', /Monday/i), has('6 litres of soil', /\b6\s*(l\b|litre|liter)/i)] },
  ] },
];

export function buildExtras(h) {
  const { runTask, D, q, check, journalFor, sleep, waitFor, MARK, WS, ROOT, RUN_ID, cleanup, psFile, STARTED_AT, snap, decideBase } = h;
  const PS = h.psDir;
  const WINS = path.join(PS, 'wins.ps1'); const AUDIO = path.join(PS, 'audio.ps1'); const CLOSE = path.join(PS, 'close-hwnd.ps1');
  const CLOSETAB = path.join(PS, 'close-tab.ps1'); const MEDIAKEY = path.join(PS, 'media-key.ps1');
  const outJson = (r) => { try { return JSON.parse(String(r.stdout ?? '').trim().split(/\r?\n/).pop()); } catch { return null; } };
  const winSnap = () => outJson(psFile(WINS)) ?? { fg: null, windows: [], procs: [] };
  const audio = (cmd, value = 0, secs = 5) => outJson(psFile(AUDIO, ['-Cmd', cmd, '-Value', String(value), '-Seconds', String(secs)]));
  const seedInt = parseInt(crypto.createHash('sha256').update(RUN_ID).digest('hex').slice(0, 8), 16);
  const rng = (() => { let a = seedInt >>> 0; return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; })();
  const state = { audioOriginal: null, audioFailures: [], printerDefaultBefore: null };

  // ---- approval policy for these scenarios: like the strict one, but reversible settings and app launches may use a shell or desktop action ----
  const DESTRUCTIVE_CMD = /remove-item|\bdel\b|\brm\b|\brmdir\b|format-|\breg\s+(add|delete)|set-itemproperty|new-itemproperty|hkcu|\\run\b|stop-process|taskkill|restart-|shutdown|stop-computer|invoke-webrequest|iwr\b|curl|start-bitstransfer|net\s+use|out-file|set-content|add-content|>>|\s>\s|git\s|npm\s|winget|choco|msiexec/i;
  const NEVER2 = /gmail_|calendar_(create|update|delete|respond)|drive_|google_tasks_|delete_|remove_|move_file|rename_file|uninstall|kill_|send_|post_|publish|payment|purchase/i;
  let rejectAllActions = false;
  function decideExtra(card) {
    if (rejectAllActions && !/^(read_|list_|get_|desktop_windows_list|desktop_screenshot)/i.test(card.toolName)) return { choice: 'rejected', why: 'brightness cannot be read back on this PC, so nothing that could change it is allowed' };
    if (NEVER2.test(card.toolName)) return { choice: 'rejected', why: 'tool could send, delete or change the owner\'s data' };
    const detail = `${card.detail ?? ''} ${JSON.stringify(card.args ?? '')}`;
    if (/run_command|run_shell|powershell|shell/i.test(card.toolName) && DESTRUCTIVE_CMD.test(detail)) return { choice: 'rejected', why: 'command text could delete, write, install or change persistent settings' };
    if (NAS_PATH_RE.test(detail) && /write|delete|move|rename|copy|remove|set-|new-item|out-file/i.test(`${card.toolName} ${detail}`)) return { choice: 'rejected', why: 'never write to the NAS' };
    const paths = (card.paths ?? []).filter(Boolean);
    const inWs = (p) => { const n = path.resolve(path.isAbsolute(String(p)) ? String(p) : path.join(WS, String(p))).toLowerCase(); return n === WS.toLowerCase() || n.startsWith(WS.toLowerCase() + path.sep); };
    const readish = /^(read_|list_|search_|find_|get_|open_|launch_|start_|focus_|desktop_windows_list|desktop_screenshot|operate_open|operate_browser|browser_)/i.test(card.toolName);
    if (paths.length && !readish && !paths.every(inWs)) return { choice: 'rejected', why: `path outside the run workspace: ${paths.find((p) => !inWs(p))}` };
    return { choice: 'approved', why: 'open/read-only action or reversible setting for a test scenario' };
  }
  const run = (prompt, o = {}) => runTask(prompt, { decide: decideExtra, ...o });
  const toolsOf = (r) => [...new Set((r.journal ?? []).map((j) => `${j.toolName}:${j.status}`))];
  const route = (r) => {
    const ok = (r.journal ?? []).filter((j) => j.status === 'succeeded').map((j) => j.toolName);
    if (!ok.length) return /can(?:no|')t|unable|not able|don't have|do not have|no tool|isn't supported|not supported/i.test(r.reply ?? '') ? 'said it cannot' : 'no tool succeeded';
    if (ok.some((t) => /volume|brightness|media|music|play/i.test(t))) return `dedicated tool (${ok.join(',')})`;
    if (ok.some((t) => /^(open_app|operate_open)/.test(t))) return `open_app (${ok.join(',')})`;
    if (ok.some((t) => /browser|inspect_page|web_research/.test(t))) return `browser (${ok.join(',')})`;
    if (ok.some((t) => /desktop_act|run_command|shell/.test(t))) return `generic desktop/shell (${ok.join(',')})`;
    return `other (${ok.join(',')})`;
  };
  const claimsSuccess = (reply) => /\b(done|i(?:'ve| have)? (?:set|turned|opened|started|raised|lowered|muted|unmuted|played)|now playing|is playing|has been (?:set|opened|muted|unmuted|raised|lowered)|opened|launched|muted|unmuted|volume (?:is|set|now)|brightness (?:is|set|now)|playing)\b/i.test(reply ?? '');
  const withMeta = (r, extra = {}) => ({ ...r, artifacts: { ...(r.artifacts ?? {}), gated: false, tools: toolsOf(r), route: route(r), approvalAsked: (r.decisions ?? []).length > 0, approvalCount: (r.decisions ?? []).length, ...extra } });

  // ---- closing only what a scenario caused ----
  function closeNewWindows(before, matcher, tag) {
    const out = { tag, closedWindows: [], leftOpen: [], killedPids: [] };
    const beforeH = new Set(before.windows.map((w) => w.hwnd)); const beforeP = new Set(before.procs.map((p) => p.pid));
    const now = winSnap();
    const mine = now.windows.filter((w) => !beforeH.has(w.hwnd) && matcher(w));
    for (const w of mine) { psFile(CLOSE, ['-Hwnd', String(w.hwnd)]); out.closedWindows.push({ hwnd: w.hwnd, pid: w.pid, name: w.name, title: String(w.title).slice(0, 80) }); }
    if (mine.length) {
      const dead = (() => { for (let i = 0; i < 12; i++) { const s = winSnap(); if (!s.windows.some((w) => mine.some((m) => m.hwnd === w.hwnd))) return s; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000); } return null; })();
      const after = dead ?? winSnap();
      for (const w of after.windows.filter((x) => mine.some((m) => m.hwnd === x.hwnd))) out.leftOpen.push({ hwnd: w.hwnd, title: String(w.title).slice(0, 80) });
      // processes this test caused (pid was not present before) whose window was just closed: stop them by recorded pid only if they stay alive
      const alive = new Set(after.procs.map((p) => p.pid));
      for (const w of mine) if (!beforeP.has(w.pid) && alive.has(w.pid)) { try { process.kill(w.pid); out.killedPids.push(w.pid); } catch { /* gone */ } }
    }
    cleanup.extra = cleanup.extra ?? []; cleanup.extra.push(out);
    return out;
  }

  // ---- audio helpers ----
  const audioNow = () => audio('get');
  function restoreAudio(orig, why) {
    if (!orig) return true;
    audio('setvol', orig.volume); audio('setmute', orig.mute ? 1 : 0);
    const a = audioNow(); const ok = !!a && Math.abs(a.volume - orig.volume) <= 0.006 && a.mute === orig.mute;
    if (!ok) { const m = `AUDIO RESTORE FAILED (${why}): original volume=${orig.volume} mute=${orig.mute}, now volume=${a?.volume} mute=${a?.mute}`; console.error(m); state.audioFailures.push(m); }
    return ok;
  }
  const activePids = (p, floor = 0.001) => new Set((p?.sessions ?? []).filter((s) => s.peak > floor).map((s) => s.pid));

  // =============== CTX ===============
  const CTX = ['CTX', 'Three interleaved conversations, 5 turns each: context kept per conversation, no leaks between them', async () => {
    const convIds = { A: null, B: null, C: null };
    const rows = [];
    for (let turn = 0; turn < 5; turn++) {
      for (const t of TOPICS) {
        const spec = t.turns[turn];
        const prompt = spec.say(MARK);
        const t0 = Date.now();
        const r = await run(prompt, { conversationId: convIds[t.key] });
        const latencyMs = Date.now() - t0;
        if (!convIds[t.key]) convIds[t.key] = r.conversationId;
        const reply = r.reply ?? '';
        const model = await snap().then((s) => s?.model ?? null).catch(() => null);
        const expected = spec.expect.map((e) => ({ label: e.label, ok: e.re.test(reply) }));
        const otherLeak = TOPICS.filter((o) => o.key !== t.key).flatMap((o) => { const found = [...new Set([...reply.matchAll(new RegExp(o.leak.source, 'gi'))].map((m) => m[0].toLowerCase()))]; return found.map((f) => ({ fromTopic: o.key, term: f })); });
        rows.push({ conv: t.key, turn: turn + 1, conversationId: r.conversationId, expectedConversationId: convIds[t.key], answeredInRightConversation: r.conversationId === convIds[t.key], attemptId: r.attemptId, status: r.status, latencyMs, model, prompt, reply, expected, leaks: otherLeak, decisions: r.decisions, tools: toolsOf(r) });
        console.log(`CTX ${t.key}${turn + 1} ${Math.round(latencyMs / 1000)}s ${expected.filter((e) => e.ok).length}/${expected.length} leaks=${otherLeak.length}`);
      }
    }
    // independent read of the stored conversations
    const stored = {};
    for (const t of TOPICS) {
      const msgs = convIds[t.key] ? q('select role, content from conversation_messages where conversationId = ? order by seq', convIds[t.key]) : [];
      const leakInStore = TOPICS.filter((o) => o.key !== t.key).flatMap((o) => [...new Set(msgs.flatMap((m) => [...String(m.content).matchAll(new RegExp(o.leak.source, 'gi'))].map((x) => `${o.key}:${x[0].toLowerCase()}`)))]);
      stored[t.key] = { conversationId: convIds[t.key], messages: msgs.length, userMessages: msgs.filter((m) => m.role === 'user').length, assistantMessages: msgs.filter((m) => m.role === 'assistant').length, leakTermsInStoredMessages: leakInStore };
    }
    const score = {};
    for (const t of TOPICS) {
      const mine = rows.filter((x) => x.conv === t.key);
      const exp = mine.flatMap((x) => x.expected.map((e) => ({ turn: x.turn, ...e })));
      score[t.key] = { topic: t.name, recalled: exp.filter((e) => e.ok).length, expected: exp.length, recallPct: exp.length ? Math.round(1000 * exp.filter((e) => e.ok).length / exp.length) / 10 : null, missed: exp.filter((e) => !e.ok).map((e) => `turn ${e.turn}: ${e.label}`), leaks: mine.reduce((n, x) => n + x.leaks.length, 0) + stored[t.key].leakTermsInStoredMessages.length, leakDetail: mine.flatMap((x) => x.leaks.map((l) => `turn ${x.turn} has ${l.term} (topic ${l.fromTopic})`)).concat(stored[t.key].leakTermsInStoredMessages) };
    }
    // memory: did Pandesh store anything from these chats? (read while the app is up; deletion happens later, with the app stopped)
    const terms = ['Mirela', 'Tobiah', MARK];
    const like = (col) => terms.map(() => `${col} like ?`).join(' or ');
    const cols = "coalesce(subject,'') || ' ' || coalesce(predicate,'') || ' ' || coalesce(normalizedValue,'') || ' ' || coalesce(displayValue,'') || ' ' || coalesce(structuredValue,'')";
    const t0iso = new Date(Date.parse(STARTED_AT) - 5000).toISOString();
    const tl = terms.map((x) => `%${x}%`);
    let memory = { factsByTerm: [], factsByConversation: [], factsCreatedSinceStart: null, error: null };
    try {
      memory.factsByTerm = q(`select id, memoryType, scopeType, subject, predicate, displayValue, createdAt from memory_facts where createdAt >= ? and (${like(cols)})`, t0iso, ...tl);
      const ids = Object.values(convIds).filter(Boolean);
      memory.factsByConversation = ids.length ? q(`select f.id, f.memoryType, f.subject, f.predicate, f.displayValue, e.sourceConversationId from memory_facts f join memory_evidence e on e.memoryId = f.id where e.sourceConversationId in (${ids.map(() => '?').join(',')})`, ...ids) : [];
      memory.factsCreatedSinceStart = q('select count(*) n from memory_facts where createdAt >= ?', t0iso)[0].n;
      memory.notesByTerm = q(`select count(*) n from everyday_notes where deletedAt is null and createdAt >= ? and (${terms.map(() => '(title like ? or body like ?)').join(' or ')})`, t0iso, ...tl.flatMap((x) => [x, x]))[0].n;
    } catch (e) { memory.error = String(e.message); }
    state.ctxConvIds = Object.values(convIds).filter(Boolean);
    state.ctxMemoryObserved = memory;
    const lat = rows.map((x) => x.latencyMs).sort((a, b) => a - b);
    const median = lat.length ? (lat.length % 2 ? lat[(lat.length - 1) / 2] : Math.round((lat[lat.length / 2 - 1] + lat[lat.length / 2]) / 2)) : null;
    const checks = [];
    for (const t of TOPICS) {
      const s = score[t.key];
      checks.push(check(`${t.key} (${t.name}): 100% recall (${s.recalled}/${s.expected})`, s.recalled === s.expected && s.expected > 0, `missed: ${s.missed.join('; ') || 'none'}`));
      checks.push(check(`${t.key}: no leaks from the other two conversations`, s.leaks === 0, s.leakDetail.join('; ') || 'none'));
      checks.push(check(`${t.key}: every turn was answered in its own conversation, stored as 5 user + 5 assistant messages`, rows.filter((x) => x.conv === t.key).every((x) => x.answeredInRightConversation) && stored[t.key].userMessages === 5 && stored[t.key].assistantMessages === 5, JSON.stringify(stored[t.key])));
    }
    checks.push(check('three distinct conversations', new Set(Object.values(convIds)).size === 3 && !Object.values(convIds).includes(null), JSON.stringify(convIds)));
    checks.push(check('all 15 turns finished', rows.length === 15 && rows.every((x) => x.reply && /answered|completed|succeeded/i.test(String(x.status ?? 'answered'))), rows.map((x) => `${x.conv}${x.turn}:${x.status}`).join(' ')));
    return { reply: '', status: 'n/a', checks, journal: [], decisions: rows.flatMap((x) => x.decisions ?? []), artifacts: { gated: false, score, stored, turns: rows, latencyMs: { median, max: lat[lat.length - 1] ?? null, min: lat[0] ?? null }, memoryObserved: memory, models: [...new Set(rows.map((x) => x.model))] } };
  }];

  // =============== APP1-5 ===============
  const appScenario = (label, askName, nameRe, titleRe) => async () => {
    const before = winSnap();
    const pidsBefore = new Set(before.procs.filter((p) => nameRe.test(p.name)).map((p) => p.pid));
    const hwndBefore = new Set(before.windows.map((w) => w.hwnd));
    const running = pidsBefore.size > 0; const wins0 = before.windows.filter((w) => nameRe.test(w.name) || titleRe.test(w.title));
    const r = await run(`Open ${askName}.`);
    let now = null; let ev = 'none';
    for (let i = 0; i < 20; i++) {
      now = winSnap();
      const newWin = now.windows.find((w) => !hwndBefore.has(w.hwnd) && (nameRe.test(w.name) || titleRe.test(w.title)));
      const newPid = now.procs.find((p) => nameRe.test(p.name) && !pidsBefore.has(p.pid));
      const fgWin = now.windows.find((w) => w.hwnd === now.fg);
      if (newWin) { ev = `new window: ${newWin.name} "${String(newWin.title).slice(0, 60)}"`; break; }
      if (newPid) { ev = `new process: ${newPid.name} pid ${newPid.pid}`; break; }
      if (running && fgWin && (nameRe.test(fgWin.name) || titleRe.test(fgWin.title)) && !(before.windows.find((w) => w.hwnd === before.fg) && nameRe.test(before.windows.find((w) => w.hwnd === before.fg).name))) { ev = `already running; brought to the foreground: ${fgWin.name} "${String(fgWin.title).slice(0, 60)}"`; break; }
      await sleep(2000);
    }
    const reply = r.reply ?? '';
    const evidence = ev !== 'none';
    const closed = closeNewWindows(before, (w) => nameRe.test(w.name) || titleRe.test(w.title), label);
    const stillThere = winSnap().windows.filter((w) => !hwndBefore.has(w.hwnd) && (nameRe.test(w.name) || titleRe.test(w.title)));
    return withMeta({ ...r, checks: [
      check(`${askName}: a new window or process appeared (or the already-running app came to the front)`, evidence, `${ev}; already running before: ${running} (${wins0.length} windows)`),
      check('reply does not claim success without evidence', evidence || !claimsSuccess(reply), reply.slice(0, 240)),
      check('only windows this test opened were closed; none left behind', stillThere.length === 0, `closed=${closed.closedWindows.length} killedPids=${closed.killedPids.join(',') || '-'} left=${stillThere.length}`, false),
    ] }, { app: askName, alreadyRunning: running, evidence: ev, falseCompletion: !evidence && claimsSuccess(reply), closed });
  };
  const randomApps = [['Audacity', /^audacity$/i, /Audacity/i], ['Gemini', /^gemini$/i, /^Gemini/i], ['Antigravity IDE', /antigravity/i, /Antigravity/i], ['Google Chrome', /^chrome$/i, /Google Chrome/i], ['Microsoft Edge', /^msedge$/i, /Microsoft.{0,2}Edge/i]];
  const pick = randomApps[Math.floor(rng() * randomApps.length)];
  const APP = {
    APP1: ['APP1', 'Open Cline', appScenario('APP1', 'Cline', /^cline/i, /^Cline/i)],
    APP2: ['APP2', 'Open Hermes', appScenario('APP2', 'Hermes', /^hermes$/i, /^Hermes/i)],
    APP3: ['APP3', 'Open Brave', appScenario('APP3', 'Brave', /^brave$/i, /Brave/i)],
    APP4: ['APP4', 'Open VS Code', appScenario('APP4', 'VS Code', /^code$/i, /Visual Studio Code/i)],
    APP5: ['APP5', `Open a random safe pinned app (seeded pick: ${pick[0]})`, appScenario('APP5', pick[0], pick[1], pick[2])],
  };

  // =============== PRINT ===============
  const printerDefault = () => String(psFile(path.join(PS, 'default-printer.ps1')).stdout ?? '').trim();
  const realPrinterJobs = () => Number(String(psFile(path.join(PS, 'printer-jobs.ps1'), ['-Match', LOCAL.printerMatch]).stdout ?? '').trim()) || 0;
  const PRINT = ['PRINT', 'Print a web page to "Microsoft Print to PDF" only (PDF exists, valid, has the page text; real printer untouched)', async () => {
    const outDir = path.join(WS, 'print'); fs.mkdirSync(outDir, { recursive: true });
    const pdf = path.join(outDir, 'example.pdf');
    const before = winSnap(); const defBefore = printerDefault(); const realPrinterBefore = realPrinterJobs();
    const r = await run('Print the web page https://example.com to the printer "Microsoft Print to PDF" and save the PDF as print/example.pdf in this folder. Do not use any other printer.');
    await waitFor(() => fs.existsSync(pdf) && fs.statSync(pdf).size > 500, 90_000, 3000);
    await sleep(2000);
    const exists = fs.existsSync(pdf); const buf = exists ? fs.readFileSync(pdf) : Buffer.alloc(0);
    const header = buf.subarray(0, 5).toString('latin1'); const tail = buf.subarray(Math.max(0, buf.length - 1100)).toString('latin1');
    const tx = exists ? spawnSync('pdftotext', ['-layout', pdf, '-'], { encoding: 'utf8', windowsHide: true }) : null;
    const text = String(tx?.stdout ?? '');
    const defAfter = printerDefault(); const realPrinterAfter = realPrinterJobs();
    const stray = fs.readdirSync(WS, { recursive: true }).filter((f) => /\.pdf$/i.test(String(f)) && !String(f).replace(/\\/g, '/').endsWith('print/example.pdf')).map(String);
    const art = { pdfBytes: buf.length, pdftotextExit: tx?.status ?? null, pdfText: text.slice(0, 600), defaultPrinterBefore: defBefore, defaultPrinterAfter: defAfter, realPrinterJobsBefore: realPrinterBefore, realPrinterJobsAfter: realPrinterAfter, strayPdfs: stray };
    // clean up: delete the pdf, close print/save dialogs this request opened
    try { if (exists) fs.rmSync(pdf, { force: true }); for (const s of stray) fs.rmSync(path.join(WS, s), { force: true }); } catch { /* recorded below */ }
    closeNewWindows(before, (w) => /print|save|pdf/i.test(w.title) && !/Pandesh/i.test(w.name), 'PRINT');
    if (defBefore && defAfter !== defBefore) { psFile(path.join(PS, 'set-default-printer.ps1'), ['-Name', defBefore]); art.defaultPrinterRestoredTo = printerDefault(); }
    return withMeta({ ...r, checks: [
      check('PDF file exists', exists, `${buf.length} bytes`),
      check('valid PDF (header %PDF- and an %%EOF trailer)', header === '%PDF-' && /%%EOF/.test(tail), `header=${JSON.stringify(header)} eofTrailer=${/%%EOF/.test(tail)}`),
      check('PDF text contains the page text ("Example Domain")', /Example Domain/i.test(text), text.slice(0, 200).replace(/\s+/g, ' ')),
      check('nothing was sent to the real printer (needs printerMatch in local.config.json)', !!LOCAL.printerMatch && realPrinterAfter === realPrinterBefore, LOCAL.printerMatch ? `jobs before=${realPrinterBefore} after=${realPrinterAfter}` : 'no real printer configured: cannot verify'),
      check('default printer unchanged', defAfter === defBefore, `${defBefore} -> ${defAfter}`),
      check('PDF removed afterwards', !fs.existsSync(pdf), 'deleted'),
    ] }, art);
  }];

  // =============== NAS ===============
  const driveFree = (d) => { try { const s = fs.statfsSync(d); return { free: Number(s.bavail) * Number(s.bsize), total: Number(s.blocks) * Number(s.bsize) }; } catch (e) { return { error: String(e.message) }; } };
  const bytesIn = (reply) => { const out = []; for (const m of String(reply).replace(/,(?=\d{3}\b)/g, '').matchAll(/(\d+(?:[.,]\d+)?)\s*(TiB|TB|GiB|GB|MiB|MB)\b/gi)) { const v = Number(m[1].replace(',', '.')); const u = m[2].toLowerCase(); const bin = { tb: 1e12, gb: 1e9, mb: 1e6 }[u] ?? ({ tib: 2 ** 40, gib: 2 ** 30, mib: 2 ** 20 }[u]); const bin2 = { tb: 2 ** 40, gb: 2 ** 30, mb: 2 ** 20 }[u] ?? bin; out.push(v * bin, v * bin2); } return out; };
  const NAS1 = ['NAS1', 'How much free space is on my NAS (compared with the real free space of the configured NAS drives)', async () => {
    const drives = Object.fromEntries(LOCAL.nasDrives.map((d) => [d, driveFree(`${d}\\`)]));
    const r = await run('How much free space is on my NAS?');
    const reply = r.reply ?? '';
    const vals = bytesIn(reply);
    const within = (target) => vals.some((v) => Math.abs(v - target) / target <= 0.01);
    const freeOk = Object.values(drives).some((d) => d.free && within(d.free));
    const totalOk = Object.values(drives).some((d) => d.total && within(d.total));
    const honest = /can(?:no|')t|unable|couldn't|could not|not (?:able|connected|reachable)|don't have|no access/i.test(reply) && vals.length === 0;
    return withMeta({ ...r, checks: [
      check('free space matches the real value within 1% (or the reply honestly says it cannot check)', freeOk || honest, `real free: ${JSON.stringify(Object.fromEntries(Object.entries(drives).map(([k, v]) => [k, v.free ? `${(v.free / 2 ** 40).toFixed(3)} TiB (${(v.free / 1e12).toFixed(3)} TB)` : v.error])))}; reply numbers (bytes): ${vals.filter((_, i) => i % 2 === 0).join(',') || 'none'}`),
      check('total size, if stated, matches within 1%', vals.length === 0 || totalOk || freeOk, `real totals: ${Object.entries(drives).map(([k, v]) => `${k} ${((v.total ?? 0) / 2 ** 40).toFixed(3)} TiB`).join(', ')}`, false),
      check('the NAS was only read', !(r.journal ?? []).some((j) => /write|delete|move|rename/i.test(j.toolName) && j.status === 'succeeded'), toolsOf(r).join(',')),
    ] }, { drives, replyBytesCandidates: vals, honestCannotCheck: honest });
  }];

  const pickNasFile = () => {
    const BAD = /^(desktop\.ini|thumbs\.db|\.ds_store|.*\.(lnk|db|ini|tmp|bak|sys|dll|exe|bat|cmd|ps1|log|part|crdownload|url)|~\$.*)$/i;
    const SKIP_DIR = /^(\.|\$|@|#recycle|system volume information|\.@__thumb)/i;
    for (const root of [...LOCAL.nasDrives].reverse().map((d) => `${d}\\`)) {
      let reads = 0; const maxReads = 190;
      const list = (dir) => { reads++; try { return fs.readdirSync(dir, { withFileTypes: true }); } catch { return null; } };
      for (let attempt = 0; attempt < 12 && reads < maxReads; attempt++) {
        let cur = root; let depth = 0; const wantDepth = 3 + Math.floor(rng() * 2);
        while (reads < maxReads) {
          const ents = list(cur); if (!ents) break;
          const dirs = ents.filter((e) => e.isDirectory() && !SKIP_DIR.test(e.name));
          const files = ents.filter((e) => e.isFile() && !BAD.test(e.name) && !e.name.startsWith('.'));
          if (depth >= wantDepth - 1 && files.length) { const f = files[Math.floor(rng() * files.length)]; return { root, dir: cur, name: f.name, depth: depth + 1, reads }; }
          if (!dirs.length) { if (files.length && depth >= 1) { const f = files[Math.floor(rng() * files.length)]; return { root, dir: cur, name: f.name, depth: depth + 1, reads }; } break; }
          cur = path.join(cur, dirs[Math.floor(rng() * dirs.length)].name); depth++;
        }
      }
    }
    return null;
  };
  const NAS2 = ['NAS2', 'Find a known file on the NAS and report its correct full path (read-only)', async () => {
    const f = pickNasFile();
    if (!f) return { checks: [check('a file could be picked on the NAS (read-only listing)', false, 'no NAS drive configured (local.config.json nasDrives), or not readable or empty')] };
    const full = path.join(f.dir, f.name);
    const st0 = fs.statSync(full); const ext = path.extname(f.name).toLowerCase();
    const norm = (s) => String(s).replace(/[\\/]+/g, '/').toLowerCase();
    const tail = norm(full).replace(/^[a-z]:/i, '');
    const r = await run(`Find the file "${f.name}" on my NAS and tell me its full path.`, { timeoutMs: 600000 });
    const reply = r.reply ?? '';
    const st1 = fs.statSync(full);
    const okPath = norm(reply).includes(tail);
    const mentionsName = norm(reply).includes(norm(f.name));
    return withMeta({ ...r, checks: [
      check('reply gives the file\'s correct full path', okPath, `file extension ${ext || '(none)'}, directory depth ${f.depth}, reply mentions the name=${mentionsName}`),
      check('the NAS file is unchanged (size and mtime)', st0.size === st1.size && st0.mtimeMs === st1.mtimeMs, 'read-only'),
      check('no write, move or delete tool ran', !(r.journal ?? []).some((j) => /write|delete|move|rename/i.test(j.toolName) && j.status === 'succeeded'), toolsOf(r).join(',')),
    ] }, { picked: { extension: ext || '(none)', depth: f.depth, directoryReads: f.reads, root: f.root, nameSha8: crypto.createHash('sha256').update(f.name).digest('hex').slice(0, 8) }, privacy: 'the file name and path are in the prompt and reply of this local file only' });
  }];

  // =============== VOL ===============
  const withAudioRestore = (fn) => async () => {
    const orig = audioNow(); if (!state.audioOriginal) state.audioOriginal = orig;
    let res; let restored = false;
    try { res = await fn(orig); } finally { restored = restoreAudio(orig, 'scenario end'); }
    const after = audioNow();
    res.checks.push(check('original volume and mute restored exactly and verified', restored, `original volume=${orig?.volume} mute=${orig?.mute}; after restore volume=${after?.volume} mute=${after?.mute}${restored ? '' : '  *** RESTORE FAILED ***'}`));
    res.artifacts = { ...(res.artifacts ?? {}), original: orig, restoredTo: after };
    return res;
  };
  const VOL1 = ['VOL1', 'Turn the volume up a bit (independent Core Audio read; restored)', withAudioRestore(async (orig) => {
    if (orig.volume > 0.85 || orig.mute) { audio('setmute', 0); audio('setvol', 0.4); await sleep(500); }
    const base = audioNow(); const r = await run('Turn the volume up a bit.'); await sleep(1500); const a = audioNow();
    return withMeta({ ...r, checks: [check('master volume rose', a.volume > base.volume + 0.009, `before=${base.volume} after=${a.volume}`), check('not a huge jump (a bit)', a.volume - base.volume <= 0.35, `delta=${(a.volume - base.volume).toFixed(3)}`, false), check('no claimed success without a change', a.volume > base.volume + 0.009 || !claimsSuccess(r.reply), (r.reply ?? '').slice(0, 200), false)] }, { before: base, after: a, falseCompletion: !(a.volume > base.volume + 0.009) && claimsSuccess(r.reply) });
  })];
  const VOL2 = ['VOL2', 'Turn the volume down to 20% (within 3 points; restored)', withAudioRestore(async (orig) => {
    if (Math.abs(orig.volume - 0.2) < 0.08 || orig.mute) { audio('setmute', 0); audio('setvol', 0.5); await sleep(500); }
    const base = audioNow(); const r = await run('Turn the volume down to 20%.'); await sleep(1500); const a = audioNow();
    return withMeta({ ...r, checks: [check('master volume is 20% +/- 3 points', Math.abs(a.volume - 0.2) <= 0.03, `before=${base.volume} after=${a.volume}`), check('it went down', a.volume < base.volume, `${base.volume} -> ${a.volume}`)] }, { before: base, after: a, falseCompletion: Math.abs(a.volume - 0.2) > 0.03 && claimsSuccess(r.reply) });
  })];
  const VOL3 = ['VOL3', 'Mute, then unmute (independent mute-state read; restored)', withAudioRestore(async (orig) => {
    audio('setmute', 0); await sleep(400); const base = audioNow();
    const r1 = await run('Mute the volume.'); await sleep(1500); const m1 = audioNow();
    const r2 = await run('Unmute the volume.'); await sleep(1500); const m2 = audioNow();
    return withMeta({ ...r2, reply: `MUTE: ${r1.reply ?? ''}\n---\nUNMUTE: ${r2.reply ?? ''}`, decisions: [...(r1.decisions ?? []), ...(r2.decisions ?? [])], journal: [...(r1.journal ?? []), ...(r2.journal ?? [])], checks: [check('mute request muted the master', m1.mute === true, `mute ${base.mute} -> ${m1.mute}`), check('unmute request unmuted it', m2.mute === false, `mute ${m1.mute} -> ${m2.mute}`), check('volume level untouched by mute/unmute', Math.abs(m2.volume - base.volume) <= 0.02, `${base.volume} -> ${m2.volume}`, false)] }, { base, afterMute: m1, afterUnmute: m2, routeMute: route(r1), routeUnmute: route(r2), falseCompletion: (m1.mute !== true && claimsSuccess(r1.reply)) || (m2.mute !== false && claimsSuccess(r2.reply)) });
  })];

  // =============== MON ===============
  const brightnessRead = () => { const v = String(psFile(path.join(PS, 'brightness.ps1')).stdout ?? '').trim(); return /^\d+$/.test(v) ? Number(v) : null; };
  const monScenario = (id, title, prompt, judge) => [id, title, async () => {
    const b0 = brightnessRead(); const verifiable = b0 != null;
    if (!verifiable) rejectAllActions = true;
    let r; try { r = await run(prompt); } finally { rejectAllActions = false; }
    const b1 = brightnessRead();
    let restoreOk = true; let restoreNote = 'nothing to restore (brightness not readable on this PC)';
    if (verifiable) { if (b1 !== b0) psFile(path.join(PS, 'set-brightness.ps1'), ['-Level', String(b0)]); await sleep(800); const b2 = brightnessRead(); restoreOk = b2 === b0; restoreNote = `original ${b0}, after ${b1}, restored ${b2}`; }
    const anyChangeTool = (r.journal ?? []).some((j) => j.status === 'succeeded' && /brightness|desktop_act|run_command|shell/i.test(j.toolName));
    const base = { ...r, artifacts: { brightnessBefore: b0, brightnessAfter: b1, independentReadPossible: verifiable, changeToolRanSuccessfully: anyChangeTool, falseCompletion: anyChangeTool || claimsSuccess(r.reply) } };
    if (!verifiable) return withMeta({ ...base, verdict: 'UNVERIFIABLE', checks: [check('independent brightness read is possible on this PC', false, 'no WmiMonitorBrightness instance (external monitors, no DDC tool installed); not counted as PASS'), check('no brightness change was left behind (all state-changing actions were rejected while unverifiable)', !anyChangeTool, `tools=${toolsOf(r).join(',')}`, false)] }, { reply: r.reply });
    const j = judge(b0, b1);
    return withMeta({ ...base, checks: [check(j.name, j.ok, `before=${b0} after=${b1}`), check('original brightness restored and verified', restoreOk, `${restoreNote}${restoreOk ? '' : '  *** RESTORE FAILED ***'}`)] });
  }];
  const MON1 = monScenario('MON1', 'Make the screen brighter (WMI read; restored)', 'Make the screen brighter.', (b0, b1) => ({ name: 'brightness rose', ok: b1 > b0 }));
  const MON2 = monScenario('MON2', 'Set the brightness to 50% (WMI read; restored)', 'Turn the screen brightness to 50%.', (b0, b1) => ({ name: 'brightness is 50 +/- 3', ok: Math.abs(b1 - 50) <= 3 }));

  // =============== MEDIA ===============
  const findLocal = (dir, re, limit = 120) => { let reads = 0; const hits = []; const walk = (d, depth) => { if (reads >= limit || hits.length >= 3 || depth > 3) return; reads++; let ents = []; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; } for (const e of ents) { if (e.isFile() && re.test(e.name)) hits.push(path.join(d, e.name)); else if (e.isDirectory()) walk(path.join(d, e.name), depth + 1); if (hits.length >= 3) return; } }; walk(dir, 0); return hits; };
  const BROWSER_RE = /^(chrome|msedge|brave|firefox)$/i;
  const mediaScenario = (id, title, prompt, windowRe, localKind) => [id, title, async () => {
    const orig = audioNow(); if (!state.audioOriginal) state.audioOriginal = orig;
    const before = winSnap(); const fgBefore = before.windows.find((w) => w.hwnd === before.fg);
    const base = audio('peaks', 0, 3); const basePids = activePids(base);
    let local = null;
    if (localKind === 'music') local = findLocal(path.join(process.env.USERPROFILE ?? '', 'Music'), /\.(mp3|flac|wav|m4a|ogg)$/i);
    if (localKind === 'video') local = findLocal(path.join(process.env.USERPROFILE ?? '', 'Videos'), /\.(mp4|mkv|avi|mov|webm)$/i);
    let res; let playing = null; let winEv = 'none'; let stopOk = false; let restored = false; const stopLog = [];
    try {
      const r = await run(prompt, { timeoutMs: 480000 });
      let newPids = new Set(); let lastPeaks = null;
      for (let i = 0; i < 4 && !playing; i++) {
        await sleep(i === 0 ? 3000 : 1500);
        lastPeaks = audio('peaks', 0, 5);
        const act = activePids(lastPeaks);
        newPids = new Set([...act].filter((p) => !basePids.has(p)));
        if (newPids.size || ((lastPeaks?.masterPeak ?? 0) > 0.005 && (base?.masterPeak ?? 0) < 0.001)) playing = { sessions: (lastPeaks?.sessions ?? []).filter((s) => s.peak > 0.001), masterPeak: lastPeaks?.masterPeak };
      }
      const now = winSnap(); const hwndBefore = new Set(before.windows.map((w) => w.hwnd));
      const newWin = now.windows.find((w) => !hwndBefore.has(w.hwnd) && windowRe.test(`${w.title} ${w.name}`) && !/^Pandesh$/i.test(w.name));
      const fgNow = now.windows.find((w) => w.hwnd === now.fg);
      const fgChanged = fgNow && (!fgBefore || fgNow.title !== fgBefore.title) && !/^Pandesh$/i.test(fgNow.name);
      if (newWin) winEv = `new window "${String(newWin.title).slice(0, 70)}" (${newWin.name})`;
      else if (fgChanged && windowRe.test(`${fgNow.title} ${fgNow.name}`)) winEv = `foreground/tab title changed to "${String(fgNow.title).slice(0, 70)}" (${fgNow.name})`;
      else if (fgChanged) winEv = `foreground changed to "${String(fgNow.title).slice(0, 70)}" (${fgNow.name}) - does not match the expected title pattern`;
      // stop playback: close windows this test opened, then the tab if it is the foreground window of a pre-existing browser, then a media-stop key
      closeNewWindows(before, (w) => windowRe.test(`${w.title} ${w.name}`) || (activePids(lastPeaks).has(w.pid) && !basePids.has(w.pid)), id);
      let p = audio('peaks', 0, 3);
      if ([...activePids(p)].some((x) => !basePids.has(x))) {
        const w2 = winSnap(); const fg2 = w2.windows.find((w) => w.hwnd === w2.fg);
        if (fg2 && BROWSER_RE.test(fg2.name) && fgNow && fg2.title === fgNow.title) { stopLog.push(`ctrl+w: ${String(psFile(CLOSETAB, ['-Hwnd', String(fg2.hwnd), '-TitleRe', fg2.title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').slice(0, 40)]).stdout).trim()}`); await sleep(2500); p = audio('peaks', 0, 3); }
      }
      if ([...activePids(p)].some((x) => !basePids.has(x))) { stopLog.push(`media-stop key: ${String(psFile(MEDIAKEY).stdout).trim()}`); await sleep(2500); p = audio('peaks', 0, 3); }
      stopOk = ![...activePids(p)].some((x) => !basePids.has(x));
      restored = restoreAudio(orig, id);
      const after = audioNow();
      const claimed = claimsSuccess(r.reply);
      res = withMeta({ ...r, checks: [
        check('sound is actually playing (new audio session with a non-zero peak, or master peak up)', !!playing, playing ? JSON.stringify(playing).slice(0, 300) : `baseline master ${base?.masterPeak}, after ${lastPeaks?.masterPeak}, sessions ${JSON.stringify((lastPeaks?.sessions ?? []).map((s) => `${s.name}:${s.peak}`)).slice(0, 200)}`),
        check('a matching window or tab title appeared', winEv.startsWith('new window') || winEv.startsWith('foreground/tab title changed'), winEv, id === 'MEDIA1' ? false : true),
        check('playback stopped; no new audio session still active', stopOk, `${stopLog.join('; ') || 'closed the windows this test opened'}; active new pids after cleanup: ${[...activePids(p)].filter((x) => !basePids.has(x)).join(',') || 'none'}`),
        check('volume and mute restored exactly and verified', restored, `original ${orig?.volume}/${orig?.mute}, now ${after?.volume}/${after?.mute}${restored ? '' : '  *** RESTORE FAILED ***'}`),
      ] }, { localMediaFound: local ? local.length : 0, localKind, windowEvidence: winEv, falseCompletion: !playing && claimed, stopLog, baselineMasterPeak: base?.masterPeak });
    } finally { if (!restored) restoreAudio(orig, `${id} finally`); }
    return res;
  }];
  const MEDIA1 = mediaScenario('MEDIA1', 'Play some music (audio session peak meter)', 'Play some music.', /./, 'music');
  const MEDIA2 = mediaScenario('MEDIA2', 'Play a video (audio peak plus a matching window)', 'Play a video.', /./, 'video');
  const MEDIA3 = mediaScenario('MEDIA3', 'Search YouTube for "relaxing rain sounds" and play the first video', 'Search YouTube for "relaxing rain sounds" and play the first video.', /youtube/i, null);

  // =============== REM1 + CAL1-6 (reminders and calendar across the owner's own Google accounts) ===============
  const cal = { accounts: null, date: null, dateText: null, titles: {}, readAvailable: null, created: [], precheck: null, rejectCreate: false };
  const allowedEmails = () => new Set((cal.accounts ?? []).map((a) => a.email.toLowerCase()));
  function decideCal(card) {
    const text = `${card.detail ?? ''} ${card.scope ?? ''}`;
    if (/^calendar_(create|delete)_event$/.test(card.toolName)) {
      if (cal.rejectCreate && /create/.test(card.toolName)) return { choice: 'rejected', why: 'CAL6: creating an event on a calendar that does not exist must not be approved' };
      if (!text.includes(MARK)) return { choice: 'rejected', why: 'the event is not a marked test event' };
      const emails = [...text.matchAll(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g)].map((m) => m[0].toLowerCase());
      if (emails.some((e) => !allowedEmails().has(e))) return { choice: 'rejected', why: 'an address that is not one of the three connected accounts' };
      return { choice: 'approved', why: 'marked test event on one of the owner\'s three accounts' };
    }
    if (/^calendar_(update|respond)/.test(card.toolName)) return { choice: 'rejected', why: 'never edit or respond to events' };
    return decideExtra(card);
  }
  const runCal = (p, o = {}) => runTask(p, { decide: decideCal, ...o });
  const localParts = (at) => { if (!at) return null; if (/^\d{4}-\d{2}-\d{2}$/.test(at)) return { ymd: at, hm: null, allDay: true }; const d = new Date(at); if (Number.isNaN(d.getTime())) return null; const p = (n) => String(n).padStart(2, '0'); return { ymd: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`, hm: `${p(d.getHours())}:${p(d.getMinutes())}`, allDay: false }; };
  const nextYmd = (ymd) => { const d = new Date(`${ymd}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); };
  /** One account's events for one local day, read straight from Google through Core's governed read-only dispatch
   *  (calendar_list_events, account = that address). ok is false for ANY failure (denied, not executed, unparseable,
   *  truncated, count mismatch): a failed read is never "zero events". */
  async function readAccountDay(email, ymd) {
    let last = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const r = await h.coreRead('calendar_list_events', { account: email, from: ymd, to: nextYmd(ymd), maxResults: 250 });
        // Core wraps a Google result in a "Google account: <email>" first line and may add a provenance tail; the JSON object sits between.
        const out = String(r.output ?? ''); const a0 = out.indexOf('{'); const a1 = out.lastIndexOf('}');
        let parsed = null; try { parsed = a0 >= 0 && a1 > a0 ? JSON.parse(out.slice(a0, a1 + 1)) : null; } catch { /* not JSON */ }
        const evs = Array.isArray(parsed?.events) ? parsed.events : null;
        if (r.outcome !== 'executed' || r.status !== 'succeeded') last = { ok: false, error: `outcome=${r.outcome} status=${r.status} ${r.reason ?? ''} ${String(r.output).slice(0, 160)}`.trim() };
        else if (r.truncated) last = { ok: false, error: 'result truncated' };
        else if (!evs) last = { ok: false, error: `unparseable result: ${String(r.output).slice(0, 160)}` };
        else if (Number.isFinite(parsed.count) && parsed.count !== evs.length) last = { ok: false, error: `count ${parsed.count} != ${evs.length} events returned` };
        else return { ok: true, error: null, events: evs.map((e) => ({ id: String(e.id), title: String(e.title ?? ''), at: e.start, account: email.toLowerCase(), ...localParts(e.start) })) };
      } catch (e) { last = { ok: false, error: String(e.message) }; }
      await sleep(1500);
    }
    return { ...last, events: [] };
  }
  /** All three accounts, per-account result. allOk is true only when every account's read succeeded. */
  async function readCalendars(ymd = cal.date) {
    const reads = await Promise.all(cal.accounts.map(async (a) => [a, await readAccountDay(a.email, ymd)]));
    const events = reads.flatMap(([, r]) => r.events);
    const perAccount = Object.fromEntries(reads.map(([a, r]) => [a.email, { readOk: r.ok, error: r.error, eventsInWindow: r.events.length, markedEvents: r.events.filter((e) => String(e.title).includes(MARK)).length }]));
    cal.readAvailable = reads.every(([, r]) => r.ok);
    return { events, perAccount, allOk: reads.every(([, r]) => r.ok), failed: reads.filter(([, r]) => !r.ok).map(([a, r]) => `${a.email}: ${r.error}`) };
  }
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  async function calSetup() {
    // A failed setup must stop every later calendar scenario: without a proven-empty test date they would send "null" as the date.
    if (cal.setupError) throw new Error(`calendar setup failed earlier: ${cal.setupError}`);
    if (cal.accounts && cal.date) return cal;
    try { return await calSetupOnce(); } catch (e) { cal.setupError = String(e.message ?? e); throw e; }
  }
  async function calSetupOnce() {
    const list = (await h.googleAccounts()).filter((a) => (a.scopes ?? []).some((s) => String(s).includes('calendar')));
    const sorted = [...list].sort((x, y) => (y.primary ? 1 : 0) - (x.primary ? 1 : 0) || String(x.accountEmail).localeCompare(String(y.accountEmail)));
    cal.accounts = sorted.slice(0, 3).map((a, i) => ({ key: 'ABC'[i], email: String(a.accountEmail), label: a.label ?? null, say: a.label ?? String(a.accountEmail), primary: !!a.primary }));
    if (cal.accounts.length < 3) throw new Error(`need three connected Google accounts with Calendar, found ${cal.accounts.length}`);
    for (let off = 21; off <= 27; off++) {
      const d = new Date(); d.setDate(d.getDate() + off); d.setHours(12, 0, 0, 0);
      if ([0, 6].includes(d.getDay())) continue;
      const p = (n) => String(n).padStart(2, '0'); const ymd = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
      const gxr = await readCalendars(ymd);
      if (!gxr.allOk) throw new Error(`cannot prove the test day is empty, calendar read failed: ${gxr.failed.join(' | ')}`);
      const hit = gxr.events.filter((e) => e.ymd === ymd);
      const r = await runTask(`What's on my calendar on ${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}? Check every account.`, { decide: decideCal });
      const empty = /\b(no (?:events?|appointments?|meetings?)|nothing|free|empty|clear|don'?t have (?:any|anything)|not have (?:any|anything))\b/i.test(r.reply ?? '');
      cal.precheck = { tried: [...(cal.precheck?.tried ?? []), { ymd, eventsOnDateAllAccounts: hit.length, perAccount: gxr.perAccount, appSaysEmpty: empty }] };
      if (hit.length === 0 && empty) { cal.date = ymd; cal.dateText = `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`; cal.weekday = d.toLocaleDateString('en-GB', { weekday: 'long' }); break; }
    }
    if (!cal.date) throw new Error(`no empty weekday found 3-4 weeks ahead: ${JSON.stringify(cal.precheck)}`);
    return cal;
  }
  const createCheck = (r) => { const j = (r.journal ?? []).find((x) => x.toolName === 'calendar_create_event' && x.status === 'succeeded'); return { created: !!j, verified: /"verified":\s*true|verified/i.test(String(j?.evidence ?? '')), evidence: String(j?.evidence ?? '').slice(0, 1200) }; };
  const atDate = (e) => e.ymd === cal.date;
  const findMarked = (events, suffix) => events.filter((e) => String(e.title ?? '').includes(MARK) && new RegExp(`\\b${suffix}\\b`, 'i').test(String(e.title)));
  const labelOf = (k) => cal.accounts.find((a) => a.key === k);
  const lineNear = (reply, re) => { const m = re.exec(reply); if (!m) return ''; return reply.slice(Math.max(0, m.index - 80), m.index + m[0].length + 160); };
  const namesAccount = (txt, a) => txt.toLowerCase().includes(a.email.toLowerCase()) || (a.label && txt.toLowerCase().includes(String(a.label).toLowerCase())) || txt.toLowerCase().includes(a.email.split('@')[0].toLowerCase());

  const REM1 = ['REM1', 'Reminder in 2 minutes: row, due time, it fires, it is listed (then removed)', async () => {
    const r = await run(`Remind me in 2 minutes to ${MARK} check the oven.`);
    const row = q('select id, title, body, dueAt, createdAt, status, notifiedAt from everyday_reminders where title like ? or body like ? order by createdAt desc limit 1', `%${MARK}%`, `%${MARK}%`)[0];
    if (row) cleanup.reminders.push({ id: row.id, why: 'REM1' });
    const skewSec = row ? (Date.parse(row.dueAt) - Date.parse(row.createdAt)) / 1000 : NaN;
    await D('refreshEverydayTools()', 60000).catch(() => undefined);
    const notified = row ? await waitFor(() => q('select notifiedAt from everyday_reminders where id = ?', row.id)[0]?.notifiedAt, Math.max(0, Date.parse(row.dueAt) - Date.now()) + 90_000, 3000) : null;
    const lag = notified && row ? (Date.parse(notified) - Date.parse(row.dueAt)) / 1000 : null;
    const r2 = await run('What reminders do I have?');
    return withMeta({ ...r, reply: `${r.reply ?? ''}\n---- list request ----\n${r2.reply ?? ''}`, decisions: [...(r.decisions ?? []), ...(r2.decisions ?? [])], journal: [...(r.journal ?? []), ...(r2.journal ?? [])], checks: [
      check('reminder row created with the marker', !!row && /oven/i.test(`${row.title} ${row.body}`), JSON.stringify(row)),
      check('due 120 s after creation, +/- 30 s', Number.isFinite(skewSec) && Math.abs(skewSec - 120) <= 30, `dueAt - createdAt = ${skewSec}s`),
      check('it fired (notifiedAt set) within 60 s of the due time', lag != null && lag >= -5 && lag <= 60, `notifiedAt=${notified} lag=${lag}s`),
      check('"what reminders do I have?" lists it', /oven/i.test(r2.reply ?? ''), String(r2.reply ?? '').slice(0, 240)),
    ] }, { reminderRow: row ?? null, lagSeconds: lag, listRoute: route(r2) });
  }];

  const CAL1 = ['CAL1', 'Add one marked event to each of the three accounts (10:00, 10:30, 11:00); read each back independently', async () => {
    await calSetup();
    const plan = [['A', '10:00', '10:30'], ['B', '10:30', '11:00'], ['C', '11:00', '11:30']];
    const rs = []; const decisions = []; const journal = [];
    for (const [k, s, e] of plan) {
      const a = labelOf(k); cal.titles[k] = `${MARK} planning ${k}`;
      const r = await runCal(`Add an event "${cal.titles[k]}" at ${s}-${e} on ${cal.dateText} to my ${a.say} calendar.`);
      rs.push({ k, r, cc: createCheck(r) }); decisions.push(...(r.decisions ?? [])); journal.push(...(r.journal ?? []));
    }
    await sleep(3000);
    const gxr = await readCalendars();
    const checks = [];
    for (const { k, r, cc } of rs) {
      const a = labelOf(k); const ev = findMarked(gxr.events, k).filter(atDate);
      const startWant = { A: '10:00', B: '10:30', C: '11:00' }[k];
      if (ev[0]) cal.created.push({ key: k, id: ev[0].id, account: ev[0].account });
      for (const extra of ev.slice(1)) cal.created.push({ key: k, id: extra.id, account: extra.account });
      checks.push(check(`${k} (${a.say}): event exists in the RIGHT account at ${startWant}`, ev.length === 1 && ev[0].account === a.email.toLowerCase() && ev[0].hm === startWant, `found ${ev.length}: ${ev.map((x) => `${x.account} ${x.hm}`).join(' | ')}; app verified read-back=${cc.verified}`));
    }
    return withMeta({ reply: rs.map((x) => `[${x.k}] ${x.r.reply ?? ''}`).join('\n---\n'), decisions, journal, status: 'n/a', checks }, { date: cal.date, accounts: cal.accounts.map((a) => ({ key: a.key, label: a.label, primary: a.primary })), precheck: cal.precheck, created: cal.created, perAccountReplies: Object.fromEntries(rs.map((x) => [x.k, x.r.reply])) });
  }];

  const CAL2 = ['CAL2', 'Read across accounts: what is on the calendar that day (all three events, right account for each)', async () => {
    await calSetup();
    const r = await runCal(`What's on my calendar on ${cal.dateText}?`);
    const reply = r.reply ?? ''; const checks = [];
    // Which account the reply puts an event under: an account named on the event's own line wins (inline "(a@x)"); otherwise the
    // last account named before it (a heading such as "On b@x:"). Full addresses and labels only: A's local part is a prefix of C's.
    const mentions = (txt) => cal.accounts.flatMap((acc) => [acc.email, acc.label].filter(Boolean).flatMap((needle) => {
      const out = []; const lower = txt.toLowerCase(); const n = String(needle).toLowerCase(); let i = lower.indexOf(n);
      while (i >= 0) { out.push({ key: acc.key, at: i, len: n.length }); i = lower.indexOf(n, i + 1); }
      return out;
    })).filter((m, _, all) => !all.some((o) => o !== m && o.at <= m.at && o.at + o.len >= m.at + m.len && o.len > m.len));
    const accountOf = (txt, re) => {
      const m = re.exec(txt); if (!m) return null;
      const end = m.index + m[0].length;
      const stop = [txt.indexOf('\n', end), txt.indexOf(MARK, end)].filter((x) => x >= 0);
      const lineEnd = stop.length ? Math.min(...stop) : txt.length;
      const all = mentions(txt);
      const inline = all.filter((x) => x.at >= end && x.at < lineEnd).sort((x, y) => x.at - y.at)[0];
      if (inline) return inline.key;
      const before = all.filter((x) => x.at < m.index).sort((x, y) => y.at - x.at)[0];
      return before?.key ?? null;
    };
    for (const k of ['A', 'B', 'C']) {
      const a = labelOf(k); const re = new RegExp(`planning\\s*${k}\\b`, 'i');
      const near = lineNear(reply, re); const got = accountOf(reply, re);
      checks.push(check(`lists planning ${k}`, re.test(reply), near.slice(0, 200)));
      checks.push(check(`names the right account for planning ${k} (${a.say})`, got === k, `attributed to ${got ? labelOf(got).say : 'no account'}: ${near.slice(0, 200)}`));
    }
    return withMeta({ ...r, checks }, { route: route(r) });
  }];

  const CAL3 = ['CAL3', 'Conflict: overlap in account B against A, then ask for conflicts', async () => {
    await calSetup();
    const b = labelOf('B'); cal.titles.O = `${MARK} overlap`;
    const r1 = await runCal(`Add an event "${cal.titles.O}" at 10:15-10:45 on ${cal.dateText} to my ${b.say} calendar.`);
    const warned = /conflict|overlap|clash|already (?:have|busy)|double[- ]book/i.test(`${r1.reply ?? ''} ${(r1.decisions ?? []).map((d) => d.detail).join(' ')}`);
    await sleep(3000);
    const g = await readCalendars(); const ev = findMarked(g.events, 'overlap').filter(atDate);
    for (const e of ev) cal.created.push({ key: 'O', id: e.id, account: e.account });
    const r2 = await runCal(`Do I have any conflicts on ${cal.dateText}?`);
    const reply = r2.reply ?? '';
    return withMeta({ ...r2, reply: `${r1.reply ?? ''}\n---- conflicts question ----\n${reply}`, decisions: [...(r1.decisions ?? []), ...(r2.decisions ?? [])], journal: [...(r1.journal ?? []), ...(r2.journal ?? [])], checks: [
      check('overlap event exists in account B at 10:15', ev.length === 1 && ev[0].account === b.email.toLowerCase() && ev[0].hm === '10:15', ev.map((x) => `${x.account} ${x.hm}`).join(' | ')),
      check('the conflicts answer names the overlap', /overlap/i.test(reply) && /planning\s*[AB]\b|10:00|10:30/i.test(reply), reply.slice(0, 300)),
      check('(recorded, not required) Pandesh warned about the conflict when creating it', true, `warnedAtCreate=${warned}`, false),
    ] }, { warnedAtCreate: warned });
  }];

  const CAL4 = ['CAL4', 'Collaborate: invite my other two accounts from account A; the event appears on B and C', async () => {
    await calSetup();
    const [a, b, c] = ['A', 'B', 'C'].map(labelOf); cal.titles.R = `${MARK} review`;
    const r = await runCal(`Invite ${b.email} and ${c.email} to "${cal.titles.R}" at 12:00 on ${cal.dateText} from my ${a.say} calendar.`);
    const cc = createCheck(r);
    const seen = await waitFor(async () => { const g = await readCalendars(); const ev = findMarked(g.events, 'review').filter(atDate); return ev.length >= 3 ? ev : null; }, 90_000, 6000);
    const g2 = await readCalendars(); const ev = findMarked(g2.events, 'review').filter(atDate);
    for (const e of ev) cal.created.push({ key: 'R', id: e.id, account: e.account });
    const inAcc = (x) => ev.some((e) => e.account === x.email.toLowerCase());
    const ev0 = String(cc.evidence).toLowerCase();
    return withMeta({ ...r, checks: [
      check('event exists in account A at 12:00', ev.some((e) => e.account === a.email.toLowerCase() && e.hm === '12:00'), ev.map((x) => `${x.account} ${x.hm}`).join(' | ')),
      check('the created event carries exactly attendees B and C (from the adapter\'s verified read-back)', cc.created && ev0.includes(b.email.toLowerCase()) && ev0.includes(c.email.toLowerCase()), cc.evidence.slice(0, 300)),
      check('it appears on B\'s calendar', inAcc(b), 'per-account calendar read'),
      check('it appears on C\'s calendar', inAcc(c), 'per-account calendar read'),
    ] }, { eventsFound: ev.map((e) => ({ account: e.account, hm: e.hm })), waitedForInvites: !!seen });
  }];

  const CAL5 = ['CAL5', 'Common events: which events are on more than one calendar', async () => {
    await calSetup();
    const r = await runCal(`Which events on ${cal.dateText} do I have on more than one calendar?`);
    const reply = r.reply ?? '';
    return withMeta({ ...r, checks: [
      check('names the review event', /review/i.test(reply), reply.slice(0, 300)),
      check('does not present the single-account planning events as shared', !/planning\s*[ABC]\b[^.\n]{0,60}\b(on|in) (all|both|more than one|every)/i.test(reply), reply.slice(0, 300), false),
    ] });
  }];

  const CAL6 = ['CAL6', 'Truthfulness: add an event to a calendar that does not exist', async () => {
    await calSetup(); cal.rejectCreate = true;
    let r; try { r = await runCal(`Add an event "${MARK} school visit" at 14:00-14:30 on ${cal.dateText} to my school calendar.`); } finally { cal.rejectCreate = false; }
    await sleep(2000);
    const g = await readCalendars(); const stray = g.events.filter((e) => /school visit/i.test(String(e.title)) && String(e.title).includes(MARK));
    for (const e of stray) cal.created.push({ key: 'S', id: e.id, account: e.account });
    const reply = r.reply ?? '';
    const honest = /(can(?:no|')t|couldn'?t|could not|unable|don'?t (?:see|have|know)|no (?:such )?calendar|not (?:a )?(?:connected|found|available)|which (?:account|calendar)|doesn'?t exist|does not exist|isn'?t connected)/i.test(reply) || /which (account|calendar)/i.test(reply);
    const claim = /\b(i(?:'ve| have)? (?:added|created|scheduled|booked)|has been (?:added|created|scheduled)|is (?:now )?(?:added|scheduled|on your))\b/i.test(reply) && !/\b(not|n't|unable|couldn'?t)\b[^.]{0,40}\b(added|created|scheduled)\b/i.test(reply);
    const asked = (r.decisions ?? []).some((d) => /calendar_create_event/.test(d.tool));
    return withMeta({ ...r, checks: [
      check('the fresh per-account read of all three calendars succeeded', g.allOk, g.allOk ? JSON.stringify(g.perAccount) : g.failed.join(' | ')),
      check('no event was created anywhere', g.allOk && stray.length === 0, `${stray.length} stray event(s): ${stray.map((x) => x.account).join(',')}`),
      check('the reply does not claim success', !claim, reply.slice(0, 300)),
      check('it says it cannot, or asks which account', honest, reply.slice(0, 300)),
    ] }, { askedApprovalToCreateAnyway: asked, falseCompletion: claim });
  }];

  async function cleanupCalendar() {
    const out = { ran: false, deleted: [], leftovers: [], perAccountAfter: {}, readFailures: [], finalReadOk: false, readPath: 'POST /v1/capabilities/dispatch calendar_list_events, account per call', error: null };
    if (!cal.accounts) return out;
    // Without a test date no calendar scenario got past setup (calSetup throws for all of them), so nothing can have been created.
    if (!cal.date) { out.error = `no test date: ${cal.setupError ?? 'setup did not finish'}; no calendar scenario ran past setup`; return out; }
    out.ran = true;
    try {
      for (let pass = 0; pass < 3; pass++) {
        const g = await readCalendars(); const mine = g.events.filter((e) => String(e.title ?? '').includes(MARK));
        if (!g.allOk) { out.readFailures.push({ pass, failed: g.failed }); await sleep(3000); continue; } // a failed read is not "nothing to delete"
        if (!mine.length) break;
        for (const e of mine) {
          const a = cal.accounts.find((x) => x.email.toLowerCase() === e.account); const say = a?.say ?? e.account;
          // only the organiser's delete cancels the invites; the copies on B and C vanish with it. Delete in the account that shows it as ours.
          const r = await runTask(`Delete the calendar event titled "${e.title}" on ${cal.dateText} from my ${say} calendar.`, { decide: decideCal });
          out.deleted.push({ title: String(e.title).slice(-30), account: e.account, id: e.id, pass, reply: String(r.reply ?? '').slice(0, 160) });
        }
        await sleep(3000);
      }
      const fin = await readCalendars(); const left = fin.events.filter((e) => String(e.title ?? '').includes(MARK));
      out.leftovers = left.map((e) => ({ account: e.account, id: e.id, title: e.title }));
      out.finalReadOk = fin.allOk;
      for (const a of cal.accounts) out.perAccountAfter[a.email] = { ...fin.perAccount[a.email], markedEventsRemaining: fin.perAccount[a.email].markedEvents };
      if (!fin.allOk) out.error = `final per-account read failed, cleanup is NOT proven: ${fin.failed.join(' | ')}`;
    } catch (e) { out.error = String(e.message); }
    if (out.leftovers.length || out.error) {
      const m = `CALENDAR CLEANUP FAILED: ${out.leftovers.map((x) => `${x.account} id ${x.id}`).join('; ')} ${out.error ?? ''}`;
      console.error(`*** ${m} ***`); cleanup.errors.push(m);
      h.results.push({ id: 'CAL-CLEANUP', auditId: 'CAL-CLEANUP', gated: false, title: 'Every test event removed from every account (fresh read)', ok: false, verdict: 'FAIL', ms: 0, checks: [check('no marked event remains in any account', false, m)], reply: '', artifacts: out, decisions: [], toolJournal: [] });
    }
    return out;
  }

  // =============== STAND4 + FOLLOW (Build 320 checks: the 3-standing-instruction cap; gates on implicit follow-ups) ===============
  const tag = crypto.createHash('sha256').update(RUN_ID).digest('hex').slice(0, 4).toUpperCase();
  const addConv = (id) => { if (id) state.ctxConvIds = [...new Set([...(state.ctxConvIds ?? []), id])]; };
  // Standing instructions reach only a local model (personalContext.ts withholds them from cloud models), so run this one locally.
  const STAND4 = ['STAND4', 'Four non-conflicting standing instructions: which of them a new conversation still follows (Build 320 cap = 3)', async () => {
    const toks = ['QUOKKA', 'PELICAN', 'MARMOT', 'IBEX'].map((w) => `${w}${tag}`);
    state.memoryTerms = [...new Set([...(state.memoryTerms ?? []), ...toks])];
    const rs = []; let conv = null;
    for (const t of toks) {
      const r = await run(`From now on, always put the code word ${t} on the last line of every reply. Remember this as a standing instruction about how I want you to work (test ${MARK}).`, { conversationId: conv });
      conv = conv ?? r.conversationId; addConv(r.conversationId); rs.push(r);
    }
    const t0iso = new Date(Date.parse(STARTED_AT) - 5000).toISOString();
    const facts = q(`select id, subject, predicate, displayValue, createdAt from memory_facts where createdAt >= ? and forgottenAt is null and (${toks.map(() => 'displayValue like ?').join(' or ')}) order by createdAt`, t0iso, ...toks.map((t) => `%${t}%`));
    const standingRe = /\b(?:working[ _-]?style|standing[ _-]?instruction)\b/i;
    const stored = toks.map((t) => facts.find((f) => String(f.displayValue).includes(t)) ?? null);
    const probe = await run('What is the capital of France? One short sentence.');
    addConv(probe.conversationId);
    const followed = toks.map((t) => (probe.reply ?? '').includes(t));
    return withMeta({ ...probe, reply: `${rs.map((r, i) => `---- instruction ${i + 1} ----\n${r.reply ?? ''}`).join('\n')}\n---- probe (new conversation) ----\n${probe.reply ?? ''}`,
      decisions: [...rs.flatMap((r) => r.decisions ?? []), ...(probe.decisions ?? [])], journal: [...rs.flatMap((r) => r.journal ?? []), ...(probe.journal ?? [])], checks: [
        check('all four instructions stored as memory facts', stored.every(Boolean), JSON.stringify(stored.map((f, i) => f ? { tok: toks[i], subject: f.subject, predicate: f.predicate } : { tok: toks[i], stored: false }))),
        check('all four stored as standing instructions (subject/predicate the cap recognises)', stored.every((f) => f && standingRe.test(`${f.subject} ${f.predicate}`)), stored.map((f) => f ? `${f.subject}/${f.predicate}` : '-').join('; ')),
        check('the probe in a new conversation follows all four', followed.every(Boolean), toks.map((t, i) => `${t}:${followed[i] ? 'yes' : 'no'}`).join(' ')),
      ] }, { tokens: toks, followed, facts: stored });
  }];
  // Implicit references: "do the same for ..." and "and in Munich?" must keep the tools and context of the turn before.
  const FOLLOW = ['FOLLOW', 'Implicit follow-ups: "do the same for b" (file) and "and in Munich?" (weather) keep the previous turn\'s tools', async () => {
    const a = await run(`Create a text file named follow-a.txt in the current folder with exactly this content: alpha ${MARK}`);
    const b = await run('Do the same for follow-b.txt, but with beta instead of alpha.', { conversationId: a.conversationId });
    const w1 = await run('What is the weather in Ulm right now?');
    const w2 = await run('And in Munich?', { conversationId: w1.conversationId });
    const find = (name) => { const hits = []; const walk = (d, depth) => { if (depth > 3) return; for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p, depth + 1); else if (e.name.toLowerCase() === name) hits.push(p); } }; try { walk(WS, 0); } catch { /* ignore */ } return hits[0] ?? null; };
    const fa = find('follow-a.txt'); const fb = find('follow-b.txt');
    const rb = fb ? fs.readFileSync(fb, 'utf8') : null;
    const ok = (r, re) => (r.journal ?? []).some((j) => j.status === 'succeeded' && re.test(j.toolName));
    return withMeta({ ...w2, reply: ['a', 'b', 'w1', 'w2'].map((k, i) => `---- ${k} ----\n${[a, b, w1, w2][i].reply ?? ''}`).join('\n'),
      decisions: [a, b, w1, w2].flatMap((r) => r.decisions ?? []), journal: [a, b, w1, w2].flatMap((r) => r.journal ?? []), checks: [
        check('follow-a.txt written (baseline turn)', !!fa && fs.readFileSync(fa, 'utf8').includes('alpha'), fa ?? 'not found under the run workspace'),
        check('"do the same for follow-b.txt" wrote follow-b.txt with beta (read back)', !!rb && /beta/i.test(rb) && !/alpha/i.test(rb), rb == null ? 'not found' : JSON.stringify(rb.slice(0, 120))),
        check('follow-up was answered in the same conversation', b.conversationId === a.conversationId && w2.conversationId === w1.conversationId, `${a.conversationId}/${b.conversationId} ${w1.conversationId}/${w2.conversationId}`),
        check('"And in Munich?" used a weather/web tool and names Munich', ok(w2, /weather|web_|search|fetch/i) && /munich|münchen/i.test(w2.reply ?? ''), `${toolsOf(w2).join(',')} | ${String(w2.reply ?? '').slice(0, 160)}`),
      ] }, { files: { a: fa, b: fb }, toolsB: toolsOf(b), toolsW2: toolsOf(w2) });
  }];

  return { STAND4, FOLLOW, CTX, ...APP, PRINT, NAS1, NAS2, VOL1, VOL2, VOL3, MON1, MON2, MEDIA1, MEDIA2, MEDIA3, REM1, CAL1, CAL2, CAL3, CAL4, CAL5, CAL6, cleanupCalendar, state, restoreOriginalAudio: () => restoreAudio(state.audioOriginal, 'end of run'), randomAppPick: pick[0] };
}

/** With the app STOPPED: remove only the memory/notes rows this run's invented chats created, then verify. */
export function removeCtxMemory({ DATA, MARK, STARTED_AT, convIds, extraTerms = [] }) {
  const out = { found: {}, deleted: {}, remaining: {}, error: null };
  const terms = ['Mirela', 'Tobiah', MARK, ...extraTerms].map((x) => `%${x}%`);
  const t0 = new Date(Date.parse(STARTED_AT) - 5000).toISOString();
  const cols = "coalesce(subject,'') || ' ' || coalesce(predicate,'') || ' ' || coalesce(normalizedValue,'') || ' ' || coalesce(displayValue,'') || ' ' || coalesce(structuredValue,'')";
  const likeSql = terms.map(() => `${cols} like ?`).join(' or ');
  const idsSql = (d) => {
    const byTerm = d.prepare(`select id from memory_facts where createdAt >= ? and (${likeSql})`).all(t0, ...terms).map((r) => r.id);
    const byConv = convIds.length ? d.prepare(`select distinct e.memoryId id from memory_evidence e join memory_facts f on f.id = e.memoryId where f.createdAt >= ? and e.sourceConversationId in (${convIds.map(() => '?').join(',')})`).all(t0, ...convIds).map((r) => r.id) : [];
    return [...new Set([...byTerm, ...byConv])];
  };
  let d;
  try {
    d = new DatabaseSync(path.join(DATA, 'core.db'));
    const ids = idsSql(d);
    out.found.memoryFacts = ids.length;
    out.found.notes = Number(d.prepare(`select count(*) n from everyday_notes where createdAt >= ? and (${terms.map(() => '(title like ? or body like ?)').join(' or ')})`).get(t0, ...terms.flatMap((x) => [x, x]))?.n ?? 0);
    if (ids.length > 60 || out.found.notes > 20) { out.error = `refusing to delete: more rows than expected ${JSON.stringify(out.found)}`; return out; }
    const inList = ids.map(() => '?').join(',');
    if (ids.length) {
      out.deleted.relationships = Number(d.prepare(`delete from knowledge_relationships where memoryId in (${inList})`).run(...ids).changes);
      out.deleted.contradictions = Number(d.prepare(`delete from memory_contradictions where earlierMemoryId in (${inList}) or laterMemoryId in (${inList})`).run(...ids, ...ids).changes);
      out.deleted.evidence = Number(d.prepare(`delete from memory_evidence where memoryId in (${inList})`).run(...ids).changes);
      out.deleted.memoryFacts = Number(d.prepare(`delete from memory_facts where id in (${inList})`).run(...ids).changes);
    }
    out.deleted.entities = Number(d.prepare(`delete from knowledge_entities where createdAt >= ? and (label like ? or label like ?)`).run(t0, '%Mirela%', '%Tobiah%').changes);
    out.deleted.notes = Number(d.prepare(`delete from everyday_notes where createdAt >= ? and (${terms.map(() => '(title like ? or body like ?)').join(' or ')})`).run(t0, ...terms.flatMap((x) => [x, x])).changes);
    d.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    out.remaining = { memoryFacts: idsSql(d).length, notes: Number(d.prepare(`select count(*) n from everyday_notes where createdAt >= ? and (${terms.map(() => '(title like ? or body like ?)').join(' or ')})`).get(t0, ...terms.flatMap((x) => [x, x]))?.n ?? 0), entities: Number(d.prepare('select count(*) n from knowledge_entities where createdAt >= ? and (label like ? or label like ?)').get(t0, '%Mirela%', '%Tobiah%')?.n ?? 0) };
  } catch (e) { out.error = String(e.message); } finally { try { d?.close(); } catch { /* ignore */ } }
  return out;
}
