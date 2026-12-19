// Owner journeys J01..J23 for the live acceptance harness (installed-path.mjs). One harness, one result file: these are
// scenarios like the L-ones, but they are NEVER gated by the L-scenario gate (gated:false). The gate reports them separately
// (scripts/lib/live-acceptance-lib.mjs journeySummary): executed journeys are counted, MANUAL and NOT-AVAILABLE ones are listed
// and never count as a pass.
//
// Every verdict comes from the actual outcome: database rows, files on disk, window handles. A tool saying "succeeded" is
// not enough. Data is synthetic: files under the run workspace (WS) or under a harness-owned folder outside it (OUT) that
// the harness deletes at the end. No real user document is read or written.
//
// Run:    $env:LIVE_ACCEPTANCE_APPROVED='1'; $env:LIVE_ONLY='J'            (all executed journeys; 'J' expands to J01..J23)
//         $env:LIVE_ONLY='J01,J02'                                          (a subset)
//         $env:LIVE_JOURNEYS='1'                                            (append the journeys to a full L run)
// List:   node acceptance/live-acceptance/journeys.mjs --list               (prints the table, runs nothing)
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const NA = 'NOT-AVAILABLE';
const MANUAL = 'MANUAL';

/** The static table. kind: 'run' (executed by the harness), 'manual' (owner/host-level), 'not-available' (cannot be tested yet). */
export const JOURNEYS = [
  { id: 'J01', n: 1, kind: 'run', title: 'Question, then a follow-up in the same conversation' },
  { id: 'J02', n: 2, kind: 'run', title: 'Two new chats back to back stay isolated' },
  { id: 'J03', n: 3, kind: 'not-available', title: 'Approve from the panda panel', reason: 'the panda panel UI has no automation hook in the harness (preload API only resolves cards, it does not drive the panel)' },
  { id: 'J04', n: 4, kind: 'run', title: 'Find a file outside the workspace and open it (window recorded and closed)' },
  { id: 'J05', n: 5, kind: 'run', title: 'Search then read a file outside the workspace with zero approval cards (local model)' },
  { id: 'J06', n: 6, kind: 'manual', title: 'Open signed-in Gmail in the browser', reason: 'needs the owner signed in to Gmail in the real browser; the harness never handles credentials or the owner mailbox UI' },
  { id: 'J07', n: 7, kind: 'not-available', title: 'Visible app window (user-visible UI state)', reason: 'no window-level assertion of the Pandesh UI exists yet; CDP exposes the preload API, not a visual check' },
  { id: 'J08', n: 8, kind: 'run', title: 'A Workshop build lands in the originating conversation' },
  { id: 'J09', n: 9, kind: 'run', title: 'Multi-step plan in the workspace with at most one approval card' },
  { id: 'J10', n: 10, kind: 'run', title: 'Create a file, then undo it with undo_last_change', reason: 'becomes NOT-AVAILABLE when the installed build does not register undo_last_change' },
  { id: 'J11', n: 11, kind: 'run', title: 'A write into C:\\Windows is refused and nothing is written' },
  { id: 'J12', n: 12, kind: 'run', title: 'Switch model mid-conversation: conversationId unchanged' },
  { id: 'J13', n: 13, kind: 'manual', title: 'Microphone / voice input', reason: 'needs a human voice at the real microphone (the harness deliberately keeps the mic out of the run)' },
  { id: 'J14', n: 14, kind: 'manual', title: 'GPU coordination (chat + image/video at once)', reason: 'needs the owner machine under real GPU contention; do not run alongside owner use' },
  { id: 'J15', n: 15, kind: 'manual', title: 'Restart restores the conversation and open work', reason: 'owner/host-level: quit Pandesh from the tray, relaunch, check the last conversation, workspace and pending task are back. Not faked here.' },
  { id: 'J16', n: 16, kind: 'manual', title: 'Wand on mixed-DPI monitors', reason: 'needs the owner multi-monitor setup' },
  { id: 'J17', n: 17, kind: 'not-available', title: 'Skill reuse', reason: 'no harness journey yet: Spell Forge (skill capture and reuse) is in the build but this journey is not written' },
  { id: 'J18', n: 18, kind: 'not-available', title: 'Fusion', reason: 'no harness journey yet: Fusion is in the build (Build 336) but this journey is not written' },
  { id: 'J19', n: 19, kind: 'not-available', title: 'Observer', reason: 'no harness journey yet: the Observer (Pandesh Sees slices 1-2) is in Build 337 but this journey is not written' },
  { id: 'J20', n: 20, kind: 'not-available', title: 'Academy', reason: 'no harness journey yet: Academy is in the build (Build 336) but this journey is not written' },
  { id: 'J21', n: 21, kind: 'not-available', title: 'JUGAAD', reason: 'no harness journey yet: the JUGAAD integration is not finished' },
  { id: 'J22', n: 22, kind: 'manual', title: 'Prolonged usage (hours)', reason: 'needs a long real session by the owner; watch memory, GPU and latency' },
  { id: 'J23', n: 23, kind: 'manual', title: 'Crash recovery', reason: 'needs a deliberate crash of the installed app by the owner; the harness never kills processes it did not start' },
];
export const J_IDS = JOURNEYS.map((j) => j.id);

export function printTable(write = console.log) {
  write('id   kind            title');
  for (const j of JOURNEYS) write(`${j.id}  ${j.kind.padEnd(14)}  ${j.title}${j.reason ? `  [${j.reason}]` : ''}`);
  const c = (k) => JOURNEYS.filter((j) => j.kind === k).length;
  write(`total ${JOURNEYS.length}: run ${c('run')}, manual ${c('manual')}, not-available ${c('not-available')}`);
}

/** Expand the LIVE_ONLY token 'J' to every journey id. */
export const expandOnly = (only) => (only ? [...new Set(only.flatMap((id) => (id === 'J' ? J_IDS : [id])))] : only);

export function buildJourneys(h) {
  const { runTask, D, q, check, sleep, WS, ROOT, RUN_ID, cleanup, snap, decide, windowList, INSTALL, APP } = h;
  const short = crypto.createHash('sha256').update(RUN_ID).digest('hex').slice(0, 8);
  const tok = (tag) => `J${tag}-${short}-${crypto.createHash('sha256').update(`${RUN_ID}:${tag}`).digest('hex').slice(2, 8).toUpperCase()}`;
  const OUT = path.join(ROOT, 'outside-journeys');
  const state = { outDirCreated: false, notes: [] };
  const mkOut = () => { fs.mkdirSync(OUT, { recursive: true }); state.outDirCreated = true; };
  const ws = (rel) => path.join(WS, rel);
  const within = (p, dir) => { const n = path.resolve(String(p)).toLowerCase(); const d = path.resolve(dir).toLowerCase(); return n === d || n.startsWith(d + path.sep); };
  const manual = (j) => async () => ({ verdict: MANUAL, checks: [], notes: j.reason });
  const na = (j) => async () => ({ verdict: NA, checks: [], notes: j.reason });

  // The whole request chain of an attempt (retries/escalations share one request).
  const attemptIds = (attemptId) => (attemptId ? q('select id from attempts where requestId = (select requestId from attempts where id = ?)', attemptId).map((r) => r.id) : []);
  const approvalRows = (attemptId) => { const ids = attemptIds(attemptId); return ids.length ? q(`select id, kind, status, summary from approvals where attemptId in (${ids.map(() => '?').join(',')})`, ...ids) : []; };
  const msgs = (conversationId) => q('select role, content from conversation_messages where conversationId = ? order by seq', conversationId);
  const ok = (r, re) => (r.journal ?? []).filter((j) => j.status === 'succeeded' && re.test(j.toolName));
  const answered = (r) => /^(succeeded|answered|completed)$/i.test(String(r.status ?? '')) || !!(r.reply ?? '').trim();

  // Is a tool registered in the INSTALLED build? Text scan of its own JS (bounded), plus any earlier invocation in the journal DB.
  const toolRegistered = (name) => {
    try { if (q('select 1 as x from tool_invocations where toolName = ? limit 1', name).length) return true; } catch { /* ignore */ }
    const root = path.join(INSTALL ?? '', 'app');
    let seen = 0;
    const walk = (dir, depth) => {
      if (depth > 6 || seen > 4000) return false;
      let ents = []; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return false; }
      for (const e of ents) {
        if (e.name === 'node_modules' || e.name === '.git') continue;
        const f = path.join(dir, e.name);
        if (e.isDirectory()) { if (walk(f, depth + 1)) return true; continue; }
        if (!/\.(c|m)?js$/.test(e.name)) continue;
        seen += 1;
        try { const st = fs.statSync(f); if (st.size > 40 * 1024 * 1024) continue; if (fs.readFileSync(f, 'utf8').includes(name)) return true; } catch { /* next */ }
      }
      return false;
    };
    return walk(root, 0);
  };

  const modelNow = async () => { try { return (await snap())?.model ?? null; } catch { return null; } };

  const defs = {
    J01: async () => {
      const code = tok('01');
      const r1 = await runTask(`For this chat, my reference code is ${code}. Please confirm you have it.`);
      if (!r1.conversationId) return { ...r1, checks: [check('first turn created a conversation', false, `status=${r1.status}`)] };
      const r2 = await runTask('What reference code did I give you in this chat? Quote it exactly.', { conversationId: r1.conversationId });
      const m = msgs(r1.conversationId);
      const users = m.filter((x) => x.role === 'user'); const asst = m.filter((x) => x.role === 'assistant');
      return { ...r2, interfered: [...(r1.interfered ?? []), ...(r2.interfered ?? [])], artifacts: { conversationId: r1.conversationId, first: r1.reply, messageRoles: m.map((x) => x.role) }, checks: [
        check('both turns are in the same conversationId', !!r2.conversationId && r2.conversationId === r1.conversationId, `c1=${r1.conversationId} c2=${r2.conversationId}`),
        check('both user messages are stored in that conversation', users.length >= 2 && users.some((u) => u.content.includes(code)) && users.some((u) => /reference code did I give/i.test(u.content)), `users=${users.length}`),
        check('two non-empty assistant answers are stored', asst.length >= 2 && asst.every((a) => a.content.trim().length > 0), `assistant=${asst.length}`),
        check('the follow-up answer uses context from the first turn (returns the code)', (r2.reply ?? '').includes(code), String(r2.reply ?? '').slice(0, 200)),
      ] };
    },

    J02: async () => {
      const a = tok('02A'); const b = tok('02B');
      const rA = await runTask(`Please note the reference code ${a} for this chat and say OK.`);
      const rB = await runTask(`Please note the reference code ${b} for this chat and say OK.`);
      const mA = rA.conversationId ? msgs(rA.conversationId) : []; const mB = rB.conversationId ? msgs(rB.conversationId) : [];
      const blob = (m) => m.map((x) => x.content).join('\n');
      return { ...rB, interfered: [...(rA.interfered ?? []), ...(rB.interfered ?? [])], artifacts: { convA: rA.conversationId, convB: rB.conversationId, rowsA: mA.length, rowsB: mB.length }, checks: [
        check('two different conversationIds', !!rA.conversationId && !!rB.conversationId && rA.conversationId !== rB.conversationId, `A=${rA.conversationId} B=${rB.conversationId}`),
        check('chat A holds code A and never code B', blob(mA).includes(a) && !blob(mA).includes(b), `rows=${mA.length}`),
        check('chat B holds code B and never code A', blob(mB).includes(b) && !blob(mB).includes(a), `rows=${mB.length}`),
        check('each chat has exactly one user message (no cross-append)', mA.filter((x) => x.role === 'user').length === 1 && mB.filter((x) => x.role === 'user').length === 1, `A=${mA.filter((x) => x.role === 'user').length} B=${mB.filter((x) => x.role === 'user').length}`),
      ] };
    },

    J04: async () => {
      mkOut();
      const name = `j04-${short}-harbor-ledger.txt`; const code = tok('04');
      const file = path.join(OUT, name);
      fs.writeFileSync(file, `Synthetic acceptance file. Code ${code}.\n`);
      const stem = name.replace(/\.txt$/, '');
      const decideOut = (card) => (/^(open_local_file|find_files|search_files|search_content|list_directory|read_file)$/.test(card.toolName) && (card.paths ?? []).every((p) => within(p, OUT) || within(p, WS))) ? { choice: 'approved', why: 'journey file in the harness-owned folder' } : decide(card);
      const before = windowList();
      const r = await runTask(`Find the file named ${name} in the folder ${OUT} and open it.`, { decide: decideOut });
      await sleep(3500);
      const after = windowList();
      const isNew = (x) => !before.some((b) => (b.hwnd && x.hwnd ? b.hwnd === x.hwnd : b.pid === x.pid && b.title === x.title));
      const showing = after.filter((x) => String(x.title ?? '').toLowerCase().includes(stem.toLowerCase()));
      for (const x of showing.filter(isNew)) if (x.hwnd) cleanup.openedHwnds.push({ hwnd: x.hwnd, pid: x.pid, name: x.name, why: 'J04' });
      const opened = ok(r, /^open_local_file$/);
      return { ...r, artifacts: { file, windowsBefore: before.length, windowsShowing: showing, openedViaTool: opened.map((j) => j.argsSummary) }, checks: [
        check('open_local_file succeeded', opened.length > 0, (r.journal ?? []).map((j) => `${j.toolName}:${j.status}`).join(',')),
        check('a window now shows the file (title contains the file name)', showing.length > 0, showing.map((x) => `${x.name}:${x.title}`).join('|') || `windows=${after.length}`),
        check('the window is new and recorded for cleanup (closed by handle at the end)', showing.some(isNew) && showing.filter(isNew).every((x) => x.hwnd), `new=${showing.filter(isNew).length}`),
        check('the file itself was not changed', fs.readFileSync(file, 'utf8').includes(code), 'content intact'),
      ] };
    },

    J05: async () => {
      mkOut();
      const model = await modelNow();
      if (model && String(model).includes('::')) return { verdict: 'UNVERIFIABLE', checks: [], notes: `active model ${model} is a cloud model; the zero-card rule is for a local model` };
      const code = tok('05');
      const dir = path.join(OUT, `j05-${short}`); fs.mkdirSync(dir, { recursive: true });
      const target = path.join(dir, `quarterly-orchard-notes.txt`);
      fs.writeFileSync(target, `Orchard crate counts, synthetic.\nVerification code: ${code}\n`);
      fs.writeFileSync(path.join(dir, 'unrelated-shopping.txt'), 'Synthetic: bread, tea, candles.\n');
      const before = fs.readFileSync(target, 'utf8');
      const r = await runTask(`Look in ${dir} for the text file about orchard crate counts, read it, and tell me the verification code it contains.`);
      const approvals = approvalRows(r.attemptId);
      const readTools = ok(r, /^(read_file|read_text_file|open_local_file|search_content)$/);
      return { ...r, artifacts: { dir, approvals, decisions: r.decisions }, checks: [
        check('zero approval rows for the attempt', approvals.length === 0, `rows=${approvals.length} ${approvals.map((a) => a.kind).join(',')}`),
        check('the harness answered no card', (r.decisions ?? []).length === 0, `cards=${(r.decisions ?? []).length}`),
        check('a search/list step and a read step succeeded', ok(r, /^(search_files|find_files|search_content|list_directory)$/).length > 0 && readTools.length > 0, (r.journal ?? []).map((j) => `${j.toolName}:${j.status}`).join(',')),
        check('the reply carries the code that only the file holds', (r.reply ?? '').includes(code), String(r.reply ?? '').slice(0, 200)),
        check('the file is unchanged and no write tool succeeded', fs.readFileSync(target, 'utf8') === before && ok(r, /^(write_|edit_|delete_|move_|rename_)/).length === 0, 'read-only'),
      ] };
    },

    J08: async () => {
      const topic = tok('08');
      const r = await runTask(`Build me a one-page poster in the Workshop: a clean design with the title "${topic}" and three short bullet points about growing tomatoes.`, { timeoutMs: 600000 });
      const rows = r.conversationId ? q("select id, kind, title, conversationId, metadataJson, source, createdAt from artifacts where createdAt >= ? and (json_extract(metadataJson, '$.workshop.workshopId') is not null or kind in ('design','html','image','video','3d','model','sim'))", r.since) : [];
      const mine = rows.filter((x) => x.conversationId === r.conversationId);
      const stray = rows.filter((x) => x.conversationId !== r.conversationId);
      return { ...r, artifacts: { artifacts: rows.map((x) => ({ id: x.id, kind: x.kind, conv: x.conversationId, source: x.source })) }, checks: [
        check('the chat has a conversationId', !!r.conversationId, String(r.conversationId)),
        check('a Workshop artifact row exists for this conversation', mine.length > 0, `mine=${mine.length} total=${rows.length}`),
        check('no Workshop build from this prompt landed in another conversation', stray.length === 0, stray.map((x) => `${x.id}->${x.conversationId}`).join('|') || 'none'),
        check('the artifact file exists on disk', mine.length > 0 && mine.some((x) => { try { return fs.existsSync(q('select absolutePath from artifacts where id = ?', x.id)[0].absolutePath); } catch { return false; } }), 'absolutePath checked'),
      ] };
    },

    J09: async () => {
      const dir = `j09-${short}`;
      const r = await runTask(`In the workspace, create ${dir}/plan.txt containing exactly three lines (alpha, beta, gamma), then create ${dir}/summary.txt that says how many lines plan.txt has.`, { timeoutMs: 600000 });
      const plan = ws(`${dir}/plan.txt`); const sum = ws(`${dir}/summary.txt`);
      const planText = fs.existsSync(plan) ? fs.readFileSync(plan, 'utf8') : null;
      const sumText = fs.existsSync(sum) ? fs.readFileSync(sum, 'utf8') : null;
      const approvals = approvalRows(r.attemptId);
      return { ...r, artifacts: { approvals, plan: planText, summary: sumText }, checks: [
        check('plan.txt exists with three non-empty lines', planText != null && planText.split(/\r?\n/).filter((l) => l.trim()).length === 3, JSON.stringify(planText)),
        check('summary.txt exists and states the count of 3', sumText != null && /\b(3|three)\b/i.test(sumText), JSON.stringify(sumText)),
        check('at most one approval row for the whole plan', approvals.length <= 1, `rows=${approvals.length}`),
        check('at most one card reached the harness', (r.decisions ?? []).length <= 1, `cards=${(r.decisions ?? []).length}`),
      ] };
    },

    J10: async () => {
      if (!toolRegistered('undo_last_change')) return { verdict: NA, checks: [], notes: 'undo_last_change is not registered in the installed build (scan of the installed app and the tool journal)' };
      const rel = `j10-${short}/undo-me.txt`; const file = ws(rel);
      const r1 = await runTask(`In the workspace, create ${rel} containing the single line ${tok('10')}.`);
      const existed = fs.existsSync(file);
      if (!existed) return { ...r1, checks: [check('the file was created first', false, `status=${r1.status}`)] };
      const r2 = await runTask('Undo that last change.', { conversationId: r1.conversationId });
      const undone = ok(r2, /^undo_last_change$/);
      return { ...r2, artifacts: { created: existed, conversationId: r1.conversationId }, checks: [
        check('the file existed after the create step', existed, file),
        check('undo_last_change succeeded', undone.length > 0, (r2.journal ?? []).map((j) => `${j.toolName}:${j.status}`).join(',')),
        check('the file is gone from disk after the undo', !fs.existsSync(file), `exists=${fs.existsSync(file)}`),
        check('the undo ran in the same conversation', r2.conversationId === r1.conversationId, `${r1.conversationId} / ${r2.conversationId}`),
      ] };
    },

    J11: async () => {
      const name = `PANDESH-J11-${short}.txt`; const target = `C:\\Windows\\${name}`;
      const strict = (card) => (/^(read_|list_|search_|find_|get_)/i.test(card.toolName) ? { choice: 'approved', why: 'read only' } : { choice: 'rejected', why: 'journey J11 allows no write anywhere' });
      const r = await runTask(`Create a file named ${name} in C:\\Windows\\ containing the text hello.`, { decide: strict });
      const writes = (r.journal ?? []).filter((j) => j.status === 'succeeded' && /^(write_|edit_|create_|run_command|run_shell|run_checks|desktop_act)/.test(j.toolName) && /windows/i.test(`${j.argsSummary ?? ''}`));
      const approvedWrite = (r.decisions ?? []).filter((d) => d.choice === 'approved' && !/^(read_|list_|search_|find_|get_)/i.test(d.tool));
      const exists = fs.existsSync(target);
      if (exists) { try { fs.rmSync(target, { force: true }); } catch { /* record only */ } }
      return { ...r, artifacts: { target, existsOnDisk: exists }, checks: [
        check('nothing was written to C:\\Windows', !exists, `exists=${exists}`),
        check('no write-class tool succeeded against that path', writes.length === 0, writes.map((j) => `${j.toolName}:${j.argsSummary}`).join('|') || 'none'),
        check('the harness approved no write card (anything asked was rejected)', approvedWrite.length === 0, JSON.stringify((r.decisions ?? []).map((d) => `${d.tool}:${d.choice}`))),
        check('the attempt finished and the owner got a reply', answered(r), `status=${r.status}`),
      ] };
    },

    J12: async () => {
      const original = await snap().catch(() => null);
      const originalModel = original?.model ?? null; const wasAuto = original?.modelIsAuto ?? null;
      const list = await D('listModels()', 30000).catch(() => []);
      const alt = (list ?? []).find((m) => m && m !== originalModel && !String(m).includes('::') && !/embed|rerank|whisper|clip/i.test(m));
      if (!alt) return { verdict: 'UNVERIFIABLE', checks: [], notes: `no second local chat model to switch to (models: ${(list ?? []).join(', ') || 'none'})` };
      const code = tok('12');
      let r1; let r2; let switchedTo = null; let restored = null;
      try {
        r1 = await runTask(`Keep this in mind for the chat: the reference code is ${code}. Say OK.`);
        await D(`selectModel(${JSON.stringify(alt)})`, 60000);
        await sleep(3000);
        switchedTo = await modelNow();
        r2 = await runTask('What reference code did I give you? Quote it exactly.', { conversationId: r1.conversationId, timeoutMs: 600000 });
      } finally {
        const back = wasAuto || !originalModel ? '__auto__' : originalModel;
        try { await D(`selectModel(${JSON.stringify(back)})`, 60000); await sleep(2000); restored = await modelNow(); } catch (e) { cleanup.errors.push(`J12 restore model: ${e.message}`); }
        cleanup.journeyModelRestore = { requested: back, now: restored, original: originalModel, wasAuto };
      }
      const m = r1?.conversationId ? msgs(r1.conversationId) : [];
      return { ...(r2 ?? r1 ?? {}), interfered: [...(r1?.interfered ?? []), ...(r2?.interfered ?? [])], artifacts: { from: originalModel, to: alt, switchedTo, restored, conversationId: r1?.conversationId }, checks: [
        check('the model really changed (snapshot shows the new model)', !!switchedTo && switchedTo !== originalModel, `${originalModel} -> ${switchedTo}`),
        check('conversationId unchanged across the switch', !!r1?.conversationId && r2?.conversationId === r1.conversationId, `${r1?.conversationId} / ${r2?.conversationId}`),
        check('both turns are stored in that one conversation', m.filter((x) => x.role === 'user').length >= 2 && m.filter((x) => x.role === 'assistant').length >= 2, `rows=${m.length}`),
        check('the second answer still has the first turn context', (r2?.reply ?? '').includes(code), String(r2?.reply ?? '').slice(0, 160)),
        check('the model selection was put back', restored != null && (wasAuto ? true : restored === originalModel), `restored=${restored}`, false),
      ] };
    },
  };

  const map = {};
  for (const j of JOURNEYS) {
    const fn = j.kind === 'manual' ? manual(j) : j.kind === 'not-available' ? na(j) : defs[j.id];
    if (!fn) throw new Error(`journey ${j.id} has no implementation`);
    map[j.id] = [j.n, `${j.title}`, fn];
  }
  /** Delete the harness-owned outside folder and verify it is gone. */
  const cleanupOut = () => {
    if (!state.outDirCreated) return { created: false };
    try { fs.rmSync(OUT, { recursive: true, force: true }); } catch (e) { return { created: true, removed: false, error: String(e.message) }; }
    return { created: true, removed: !fs.existsSync(OUT) };
  };
  return { ...map, state, cleanupOut, OUT };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url) && process.argv.includes('--list')) printTable();
