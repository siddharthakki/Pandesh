// node ask-prod.mjs "message" [--id X] [--wait-minutes N]  -> one JSON line (model, tools, time, answer) for results-600
import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
const profile = (process.argv.indexOf('--profile') > 0 && process.argv[process.argv.indexOf('--profile') + 1]) || path.join(process.env.LOCALAPPDATA, 'KarkeDikha', 'desktop');
const info = JSON.parse(fs.readFileSync(path.join(profile, 'core.json'), 'utf8'));
const token = fs.readFileSync(path.join(profile, 'core.token'), 'utf8').trim();
const base = `http://127.0.0.1:${info.port}`;
const arg = (n, d) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : d; };
const text = process.argv[2]; const id = arg('--id', 'X'); const waitMin = Number(arg('--wait-minutes', 8));
const workspaceArg = arg('--workspace', ''); const convIn = arg('--conv', ''); const model = arg('--model', ''); const mode = arg('--mode', 'baat_kar');
const call = async (method, url, body) => {
  const r = await fetch(base + url, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-client-id': 'acceptance-600', 'idempotency-key': crypto.randomUUID() }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(60_000) });
  const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(`${method} ${url} -> ${r.status} ${JSON.stringify(j).slice(0, 300)}`); return j;
};
const t0 = Date.now();
const conv = convIn ? { id: convIn } : await call('POST', '/v1/conversations', { mode, title: `ACC ${id}: ${text.slice(0, 40)}` });
const sub = await call('POST', '/v1/submit', { currentMessage: text, requestedMode: mode, conversationId: conv.id, ...(model ? { requestedProvider: 'ollama', requestedModel: model } : { autoSelectModel: true }), hasWorkspace: !!workspaceArg, ...(workspaceArg ? { workspaceRoot: workspaceArg } : {}), gitCapable: false, toolPermissionPolicy: {} });
const attemptId = sub.attempt?.id ?? sub.attemptId;
await call('POST', `/v1/attempts/${attemptId}/execute`, {});
const db = new DatabaseSync(path.join(profile, 'core.db'), { readOnly: true });
let status = '';
while (Date.now() - t0 < waitMin * 60_000) {
  status = db.prepare('SELECT status FROM attempts WHERE id=?').get(attemptId)?.status ?? '?';
  if (!['running', 'queued', 'created', 'executing', 'pending', '?'].includes(status)) break;
  await new Promise((r) => setTimeout(r, 2000));
}
const models = db.prepare('SELECT actualModel m, actualProvider p, fallbackUsed f, latencyMs l FROM model_invocations WHERE attemptId=? ORDER BY startedAt').all(attemptId);
const tools = db.prepare('SELECT toolName n, status s FROM tool_invocations WHERE attemptId=? ORDER BY startedAt').all(attemptId);
const msgs = db.prepare("SELECT content FROM conversation_messages WHERE conversationId=? AND role!='user' ORDER BY seq DESC LIMIT 1").get(conv.id);
console.log(JSON.stringify({ id, conv: conv.id, status, sec: Math.round((Date.now() - t0) / 1000), models: [...new Set(models.map(x => `${x.p}/${x.m}${x.f ? '(fb)' : ''}`))], calls: models.length, tools: tools.map(x => `${x.n}:${x.s}`), answer: (msgs?.content ?? '').slice(0, Number(arg('--chars', 700))) }));
