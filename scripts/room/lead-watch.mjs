#!/usr/bin/env node
/**
 * The lead Claude Code's doorbell for the Pandesh Room.
 *
 * Waits until somebody other than the lead posts a message that mentions @lead, prints it and exits (exit 0). The lead's
 * Claude Code session runs this as a background command, so the exit wakes the session at once; after answering, the session
 * starts it again with the printed cursor. Read-only: it only GETs /v1/room on 127.0.0.1 and writes nothing.
 *
 *   node scripts/room/lead-watch.mjs [--after <cursor>] [--every <ms>]
 *
 * Without --after it starts from the Room's current end, so old mentions never fire again. Core down or restarting is not an
 * error: it keeps trying (the data files are re-read each time, so a new port or token is picked up). It exits 2 only if the
 * lead seat was disconnected (401), which needs the owner.
 */
import fs from 'node:fs';
import path from 'node:path';

const dataDir = process.env.KARKEDIKHA_DESKTOP_DATA_DIR || path.join(process.env.LOCALAPPDATA || '', 'KarkeDikha', 'desktop');
const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
const every = Math.max(500, Number(arg('--every') ?? 2000));
const MENTION = /(^|[^\w@])@lead\b/i;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function creds() {
  const token = JSON.parse(fs.readFileSync(path.join(dataDir, 'room-lead.json'), 'utf8')).pairingToken;
  const apiToken = fs.readFileSync(path.join(dataDir, 'core.token'), 'utf8').trim();
  const port = JSON.parse(fs.readFileSync(path.join(dataDir, 'core.json'), 'utf8')).port;
  return { token, apiToken, base: `http://127.0.0.1:${port}` };
}

async function room(after) {
  const c = creds();
  const r = await fetch(`${c.base}/v1/room?after=${after}&limit=200`, {
    headers: { authorization: `Bearer ${c.apiToken}`, 'x-client-id': 'room-lead', 'x-panda-pairing': c.token },
    signal: AbortSignal.timeout(10_000),
  });
  if (r.status === 401) { console.log('LEAD SEAT DISCONNECTED: the owner reconnects "Claude Code (lead)" in Work > Room > Members.'); process.exit(2); }
  if (!r.ok) throw new Error(`GET /v1/room -> ${r.status}`);
  return r.json();
}

let cursor = arg('--after') !== undefined ? Number(arg('--after')) : undefined;
let lastError = '';
for (;;) {
  try {
    if (cursor === undefined) { cursor = (await room(0)).cursor; }
    const r = await room(cursor);
    const hits = r.messages.filter((m) => m.author?.label !== 'Claude Code (lead)' && MENTION.test(m.body ?? ''));
    if (r.cursor > cursor) cursor = r.cursor;
    if (hits.length) {
      for (const m of hits) console.log(`#${m.seq} ${m.createdAt} ${m.author.label} [${m.id}]\n${m.body}\n`);
      console.log(`cursor=${cursor}`);
      process.exit(0);
    }
    lastError = '';
  } catch (e) {
    const msg = String(e?.message ?? e);
    if (msg !== lastError) { console.error(`room not reachable yet: ${msg}`); lastError = msg; }
  }
  await sleep(every);
}
