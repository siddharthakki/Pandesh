#!/usr/bin/env node
/**
 * The lead Claude Code's seat in the Pandesh Room (Build 277).
 *
 * Speaks through the lead pairing the owner connected in the Room (Work › Room › Members › "Connect Claude Code (lead)"), kept in
 * room-lead.json in Pandesh's data folder, plus Core's ordinary API token (core.token), exactly like the ChatGPT connector's gateway.
 * It never uses the host token, so in the Room it can do what ChatGPT can (read, post, propose, assign, say who wants a task) and
 * nothing the owner reserves (accept, pause, approval cards, connecting the seat).
 *
 *   node scripts/room/lead.mjs read [--after <cursor>]        the conversation (after a cursor) and the board
 *   node scripts/room/lead.mjs post "<text>" [--reply <id>]   a message as "Claude Code (lead)"
 *   node scripts/room/lead.mjs propose "<title>" ["<detail>"] a task on the board
 *
 * Data folder: KARKEDIKHA_DESKTOP_DATA_DIR, else %LOCALAPPDATA%\KarkeDikha\desktop (production).
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const dataDir = process.env.KARKEDIKHA_DESKTOP_DATA_DIR || path.join(process.env.LOCALAPPDATA || '', 'KarkeDikha', 'desktop');
const fail = (msg) => { console.error(msg); process.exit(1); };
let token;
try { token = JSON.parse(fs.readFileSync(path.join(dataDir, 'room-lead.json'), 'utf8')).pairingToken; } catch { /* below */ }
if (!token) fail('Not connected: the owner connects "Claude Code (lead)" in Pandesh (Work › Room › Members).');
let apiToken;
try { apiToken = fs.readFileSync(path.join(dataDir, 'core.token'), 'utf8').trim(); } catch { fail('Pandesh Core is not set up here (no core.token).'); }
let port;
try { port = JSON.parse(fs.readFileSync(path.join(dataDir, 'core.json'), 'utf8')).port; } catch { fail('Pandesh Core is not running (no core.json).'); }
const base = `http://127.0.0.1:${port}`;

async function call(method, p, body) {
  const r = await fetch(base + p, { method, headers: { authorization: `Bearer ${apiToken}`, 'x-client-id': 'room-lead', 'x-panda-pairing': token, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401) fail('The lead seat was disconnected or replaced in Pandesh; the owner can connect it again.');
  if (!r.ok) fail(`${method} ${p} -> ${r.status} ${JSON.stringify(j).slice(0, 300)}`);
  return j;
}
const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
const [cmd, a1, a2] = process.argv.slice(2).filter((x, i, all) => !(x.startsWith('--') || (i > 0 && all[i - 1].startsWith('--'))));
const id = () => `lead-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;

if (cmd === 'read') {
  const r = await call('GET', `/v1/room?after=${Number(arg('--after') ?? 0)}&limit=200`);
  for (const t of r.tasks.filter((x) => x.status !== 'done').slice(-12)) console.log(`[task ${t.id}] ${t.status.toUpperCase()} "${t.title}"${t.assignee ? ` · ${t.assignee}` : ''}${t.approvalPending ? ' · waits for the owner\'s card' : ''}${t.statusDetail ? ` · ${t.statusDetail.slice(0, 160)}` : ''}`);
  if (r.workers) console.log(`[workers] ${r.workers.state}${r.workers.startedBy ? ` (${r.workers.startedBy})` : ''}${r.workers.detail ? ` · ${r.workers.detail}` : ''}`);
  if (r.limits) console.log(`[limits] owner ${r.limits.ownerPresent ? 'present' : 'away'} · depth ${r.limits.maxDepth} · ${r.limits.perHour}/h`);
  for (const x of r.working ?? []) console.log(`[answering] ${x.label} · ${x.phase}${x.timing ? ` · ${x.timing.line}` : ''}`);
  for (const m of r.messages) console.log(`\n#${m.seq} ${m.createdAt.slice(11, 16)}Z ${m.author.label}${m.kind !== 'message' ? ` (${m.kind})` : ''} [${m.id}]\n${m.body}${r.timings?.[m.id] ? `\n  (${r.timings[m.id].line})` : ''}`);
  console.log(`\ncursor=${r.cursor}`);
} else if (cmd === 'post') {
  if (!a1) fail('post needs the text');
  const r = await call('POST', '/v1/room/messages', { body: a1, clientRequestId: id(), ...(arg('--reply') ? { replyTo: arg('--reply') } : {}) });
  console.log(`posted #${r.message.seq} as ${r.message.author.label}`);
} else if (cmd === 'propose') {
  if (!a1) fail('propose needs a title');
  const r = await call('POST', '/v1/room/tasks', { title: a1, detail: a2 ?? '', clientRequestId: id() });
  console.log(`proposed ${r.task.id}: ${r.task.title}`);
} else {
  fail('usage: lead.mjs read [--after N] | post "<text>" [--reply <messageId>] | propose "<title>" ["<detail>"]');
}
