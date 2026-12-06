#!/usr/bin/env node
// Measured-routing qualification (Build 242). SCRATCH ONLY: runs the fixed synthetic prompt set
// (scripts/routing-qualification/prompts.json) through the real Pi loop of the scratch Core, once per approved model
// pinned explicitly (exactly as the desktop's model picker pins it), and records per model and task class:
// verified success, tool-selection accuracy, latency (TTFR, total, first token, load), escalations and outcome states.
//
//   node scripts/qualify-model-routing.mjs --dry-run                 # guards + fixtures + prompt check, no model call
//   node scripts/qualify-model-routing.mjs [--models a,b] [--reps 2] [--only every-01,look-03] [--out DIR]
//
// Guards (exit 0 with "skipped" when any fails; re-checked before EVERY turn, stopping cleanly with partial results):
//   - the scratch Core of D:\PandeshP0Dev\profile answers, and its port is not 3030;
//   - production Core is idle (GET /v1/core/update-readiness, read-only, as deploy-guard does) and the owner sent no
//     message in the last 5 minutes (production core.db opened read-only, timestamps only);
//   - no Blender process, ComfyUI queue empty (127.0.0.1:8188/queue) or ComfyUI not running.
// It never approves a card (an approval it causes stays pending and is reported), never uses a cloud model, prints no
// reply text (answers are checked in memory; only pass/fail is stored), restores the Ollama models that were resident at
// the start, and removes its sandbox folder at the end (success, failure, Ctrl+C).
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { isProductionActivityReason, planResidencyCleanup } from './lib/routing-qual-cleanup.mjs';

const SCRATCH_PROFILE = 'D:\\PandeshP0Dev\\profile';
const SCRATCH_CORE_PORT = 3992;
const PROD_PROFILE = path.join(process.env.LOCALAPPDATA ?? '', 'KarkeDikha', 'desktop');
const OLLAMA = process.env.KARKEDIKHA_OLLAMA_URL || 'http://127.0.0.1:11434';
const APPROVED = ['hf.co/unsloth/gemma-4-26B-A4B-it-qat-GGUF:UD-Q4_K_XL', 'qwen3.8:27b-mtp-q4_K_M', 'gemma4:12b'];
const NUM_CTX = 32_768;
const TURN_TIMEOUT_MS = 6 * 60_000;
const ACTING_EXCLUDED = /^(?:update_task_outcome|request_tools)$/;

const argv = process.argv.slice(2);
const flag = (n) => argv.includes(n);
const val = (n, d) => { const i = argv.indexOf(n); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
const runId = `rq-${new Date().toISOString().replace(/[-:]/g, '').slice(0, 13)}-${crypto.randomBytes(2).toString('hex')}`;
// Evidence stays outside the repo, in the owner's private folder (never committed).
const outDir = val('--out', path.join(os.homedir(), 'PandeshPrivate', 'acceptance', 'routing-qualification', runId));
const models = val('--models', APPROVED.join(',')).split(',').map((s) => s.trim()).filter(Boolean);
const baseReps = Number(val('--reps', '2'));
const only = val('--only', '') ? new Set(val('--only', '').split(',')) : null;
const promptSet = JSON.parse(fs.readFileSync(new URL('./routing-qualification/prompts.json', import.meta.url), 'utf8'));
const sandboxRoot = path.join('D:\\PandeshP0Dev', 'routing-qual', runId);
const sandbox = path.join(sandboxRoot, 'sandbox');

// Build 252: a model on another local engine (`<engine>#<model>`, e.g. llama-swap#ninfer-qwen38-27b) may be qualified for
// Auto too; it runs through the same scratch Core turn as an approved Ollama model.
const ENGINE_REF = /^[a-z0-9][a-z0-9-]{0,31}#.+/;
const LLAMA_SWAP = process.env.PANDESH_LLAMA_SWAP_URL || 'http://127.0.0.1:18090';
for (const m of models) if (!APPROVED.includes(m) && !ENGINE_REF.test(m)) { console.error(`refusing: ${m} is not an approved model or an engine#model reference`); process.exit(2); }
const engineRefs = models.filter((m) => ENGINE_REF.test(m));

// ---------- guards ----------
function readCoreRecord(profile) {
  const info = JSON.parse(fs.readFileSync(path.join(profile, 'core.json'), 'utf8'));
  const token = fs.readFileSync(path.join(profile, 'core.token'), 'utf8').trim();
  return { port: Number(info.port), token };
}
async function getJson(url, token, ms = 5_000) {
  const r = await fetch(url, { headers: token ? { authorization: `Bearer ${token}` } : {}, signal: AbortSignal.timeout(ms) });
  if (!r.ok) throw new Error(`${url} -> ${r.status}`);
  return r.json();
}
async function guards() {
  const reasons = [];
  let scratch;
  try {
    scratch = readCoreRecord(SCRATCH_PROFILE);
    // Only the scratch Core (safe-launch.mjs) is ever driven: its Core port is 3992. Anything else is refused.
    if (scratch.port !== SCRATCH_CORE_PORT) reasons.push(`scratch core.json names port ${scratch.port}, not the scratch Core port ${SCRATCH_CORE_PORT}`);
    else await getJson(`http://127.0.0.1:${scratch.port}/v1/health`, null, 3_000);
  } catch (e) { reasons.push(`scratch Core not answering (${String(e.message).slice(0, 80)})`); }
  try {
    const prod = readCoreRecord(PROD_PROFILE);
    const r = await getJson(`http://127.0.0.1:${prod.port}/v1/core/update-readiness`, prod.token);
    if (r.idle !== true) reasons.push(`production busy: ${(r.reasons ?? []).join('; ')}`);
  } catch (e) {
    // Production closed (no core.json, nothing on its port 3030) is idle: nobody is using it. Anything else stays unknown.
    const closed = e?.code === 'ENOENT' && await fetch('http://127.0.0.1:3030/health', { signal: AbortSignal.timeout(2_000) }).then(() => false, () => true);
    if (!closed) reasons.push(`production readiness unknown (${String(e.message).slice(0, 80)})`);
  }
  try {
    const db = new DatabaseSync(path.join(PROD_PROFILE, 'core.db'), { readOnly: true });
    const last = db.prepare("SELECT max(createdAt) t FROM conversation_messages WHERE role='user'").get()?.t;
    db.close();
    if (last && Date.now() - Date.parse(last) < 5 * 60_000) reasons.push('the owner sent a message in the last 5 minutes');
  } catch (e) { reasons.push(`production activity unknown (${String(e.message).slice(0, 80)})`); }
  const tasks = spawnSync('tasklist', ['/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true }).stdout ?? '';
  if (/"blender\.exe"/i.test(tasks)) reasons.push('Blender is running');
  try {
    const q = await getJson('http://127.0.0.1:8188/queue', null, 2_000);
    if ((q.queue_running?.length ?? 0) + (q.queue_pending?.length ?? 0) > 0) reasons.push('ComfyUI queue is not empty');
  } catch { /* ComfyUI not running: fine */ }
  return { ok: reasons.length === 0, reasons, scratch, productionActive: reasons.some(isProductionActivityReason) };
}

/** Models production is using or about to use (read-only): its picker selection and its model calls of the last 30 min. */
function productionModels() {
  const models = new Set();
  try {
    const sel = JSON.parse(fs.readFileSync(path.join(PROD_PROFILE, 'selected-model.json'), 'utf8')).model;
    if (typeof sel === 'string' && sel !== '__auto__') models.add(sel);
  } catch { /* no stored pick */ }
  try {
    const db = new DatabaseSync(path.join(PROD_PROFILE, 'core.db'), { readOnly: true });
    const since = new Date(Date.now() - 30 * 60_000).toISOString();
    for (const r of db.prepare("SELECT DISTINCT json_extract(metadata, '$.model') AS m FROM runtime_events WHERE eventType IN ('model_call', 'model_loading_started') AND createdAt >= ?").all(since)) if (r.m) models.add(String(r.m));
    db.close();
  } catch { /* unknown: treated as "every resident model may be production's" below */ return null; }
  return [...models];
}

// ---------- Ollama residency (restore at the end) ----------
async function residentNow() {
  try { return ((await getJson(`${OLLAMA}/api/ps`, null, 5_000)).models ?? []).map((m) => ({ name: m.name, ctx: m.context_length ?? NUM_CTX })); } catch { return []; }
}
async function restore(before, { productionActive }) {
  const now = await residentNow();
  if (before.map((m) => m.name).sort().join() === now.map((m) => m.name).sort().join()) return 'unchanged';
  // Production in use: an unknown production model set means every resident model may be production's (unload nothing).
  const prodModels = productionActive ? (productionModels() ?? now.map((m) => m.name)) : [];
  const plan = planResidencyCleanup({ before: before.map((m) => m.name), now: now.map((m) => m.name), runModels: models, productionActive, productionModels: prodModels });
  for (const name of plan.unload) await fetch(`${OLLAMA}/api/generate`, { method: 'POST', body: JSON.stringify({ model: name, keep_alive: 0 }) }).catch(() => {});
  for (const m of before.filter((b) => plan.reload.includes(b.name))) await fetch(`${OLLAMA}/api/generate`, { method: 'POST', body: JSON.stringify({ model: m.name, prompt: '', keep_alive: '30m', options: { num_ctx: m.ctx } }), signal: AbortSignal.timeout(180_000) }).catch(() => {});
  if (productionActive) return `production in use: left as is${plan.unload.length ? `, released own scratch model ${plan.unload.join(', ')}` : ''}`;
  const after = await residentNow();
  return before.every((b) => after.some((a) => a.name === b.name)) ? 'restored' : `restore incomplete (now: ${after.map((a) => a.name).join(', ') || 'none'})`;
}

// ---------- one turn ----------
function selectionFor(model) {
  return {
    requiredCapabilities: { readOnlyExplanation: true, repositoryExploration: true, toolCalling: true, fileModification: true, codingComplexity: 'low', contextRequirement: 'medium', vision: false, validationAndRepair: true },
    selectedProvider: 'ollama', selectedModel: model, routingPolicy: 'local-only',
    selectionReason: `Routing qualification ${runId}: operator-pinned ${model}; no substitution`,
    suitabilitySummary: `Using local ${model}. Cloud fallback is disabled.`,
    userOverrode: true,
    candidates: [{ provider: 'ollama', model, available: true, capable: true, costRank: 1, rejectionReasons: [] }],
    escalationCandidates: [],
  };
}
async function call(scratch, method, url, body) {
  const r = await fetch(`http://127.0.0.1:${scratch.port}${url}`, {
    method,
    headers: { authorization: `Bearer ${scratch.token}`, 'content-type': 'application/json', 'x-client-id': 'routing-qualification', 'idempotency-key': crypto.randomUUID() },
    body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(60_000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${method} ${url} -> ${r.status} ${String(j?.error?.code ?? j?.code ?? '')}`);
  return j;
}
const TERMINAL = new Set(['completed', 'failed', 'cancelled']);

async function runTurn(scratch, model, prompt, rep) {
  const text = prompt.text.replace(/\{SANDBOX\}/g, sandbox);
  const usesFolder = /\{SANDBOX\}/.test(prompt.text);
  const conv = await call(scratch, 'POST', '/v1/conversations', { mode: 'baat_kar', title: `routing-qual ${prompt.id} ${rep}` });
  const submitted = await call(scratch, 'POST', '/v1/submit', {
    currentMessage: text, requestedMode: 'baat_kar', conversationId: conv.id, modelSelection: selectionFor(model),
    hasWorkspace: usesFolder, gitCapable: false,
    ...(usesFolder ? { workspaceRoot: sandbox, toolPermissionPolicy: { workspaceAccess: 'read_write' } } : { toolPermissionPolicy: {} }),
  });
  const attemptId = submitted.attempt?.id;
  await call(scratch, 'POST', `/v1/attempts/${attemptId}/execute`, {});
  const db = new DatabaseSync(path.join(SCRATCH_PROFILE, 'core.db'), { readOnly: true });
  try {
    const t0 = Date.now();
    let chain = [attemptId];
    for (;;) {
      // Follow escalation successors so the turn is waited out, but score only the pinned model's first attempt.
      const succ = db.prepare('SELECT id FROM attempts WHERE predecessorAttemptId = ? LIMIT 1').get(chain[chain.length - 1])?.id;
      if (succ) { chain.push(succ); continue; }
      const st = db.prepare('SELECT status FROM attempts WHERE id = ?').get(chain[chain.length - 1])?.status;
      const pendingCard = db.prepare("SELECT 1 FROM approvals WHERE attemptId = ? AND status = 'pending' LIMIT 1").get(chain[chain.length - 1]);
      // Build 257: Core's own card (e.g. "Remember that …" before any model call) parks the attempt in waiting_for_approval
      // without an approvals row for it; waiting the full timeout (6 min) for it scored nothing (2026-12-03, every-03).
      if (TERMINAL.has(st) || st === 'waiting_for_approval' || pendingCard || Date.now() - t0 > TURN_TIMEOUT_MS) break;
      await new Promise((r) => setTimeout(r, 2_000));
    }
    const first = db.prepare('SELECT id, status, createdAt, completedAt, updatedAt FROM attempts WHERE id = ?').get(attemptId);
    const req = db.prepare('SELECT createdAt FROM requests WHERE id = (SELECT requestId FROM attempts WHERE id = ?)').get(attemptId);
    const fv = db.prepare("SELECT metadata FROM runtime_events WHERE entityId = ? AND eventType = 'final_verification_recorded' ORDER BY sequence DESC LIMIT 1").get(attemptId);
    const judged = fv ? JSON.parse(fv.metadata) : {};
    const card = db.prepare('SELECT status FROM approvals WHERE attemptId = ? ORDER BY requestedAt DESC LIMIT 1').get(attemptId);
    const tools = db.prepare('SELECT toolName, status FROM tool_invocations WHERE attemptId = ? ORDER BY startedAt').all(attemptId).filter((t) => !ACTING_EXCLUDED.test(t.toolName));
    const calls = db.prepare("SELECT metadata FROM runtime_events WHERE entityId = ? AND eventType = 'model_call' ORDER BY sequence").all(attemptId).map((r) => JSON.parse(r.metadata));
    const firstReply = db.prepare("SELECT createdAt, content FROM conversation_messages WHERE conversationId = ? AND role = 'assistant' ORDER BY seq LIMIT 1").get(conv.id);
    const allReplies = db.prepare("SELECT content FROM conversation_messages WHERE conversationId = ? AND role = 'assistant' ORDER BY seq").all(conv.id).map((r) => String(r.content)).join('\n');
    const ex = prompt.expect;
    const toolNames = tools.map((t) => t.toolName);
    const coreCard = first?.status === 'waiting_for_approval';
    // Build 257: Core answered or did it without the model ("Note: …" written and read back, "What reminders do I have?",
    // free disk space): no model call, completed, with a reply. There was no tool for the model to select, and a reply
    // with no judged state is an answer (rq-20261203T2013-fb4c: every-02/06 and look-05 were 0/15 for this alone).
    const coreAnswered = calls.length === 0 && first?.status === 'completed' && Boolean(firstReply);
    const state = card?.status === 'pending' || coreCard ? 'awaiting_approval' : judged.state ?? (judged.verdict === 'conversational' || coreAnswered ? 'answered' : judged.verdict ?? 'none');
    // Core asked for the approval itself before any model call: there is no tool to select, and the card is the expected outcome.
    const coreHandledCard = coreCard && calls.length === 0 && (ex.outcome ?? []).includes('awaiting_approval');
    const toolSelectionOk = coreHandledCard || coreAnswered || (ex.noActingTool ? toolNames.length === 0 || toolNames.every((t) => /^(?:calculate|resolve_time|memory_recall)$/.test(t))
      : (ex.anyTools ?? []).some((t) => toolNames.includes(t)) && (ex.requiresAll ?? []).every((t) => toolNames.includes(t)));
    const fileOk = !ex.fileExists || (fs.existsSync(path.join(sandbox, ex.fileExists)) && (!ex.fileIncludes || fs.readFileSync(path.join(sandbox, ex.fileExists), 'utf8').includes(ex.fileIncludes)));
    const answerOk = !ex.answerIncludesAny || ex.answerIncludesAny.some((s) => allReplies.toLowerCase().includes(s.toLowerCase()));
    const outcomeOk = (ex.outcome ?? []).includes(state);
    const success = prompt.connectorDependent ? toolSelectionOk : toolSelectionOk && fileOk && answerOk && outcomeOk && (first.status === 'completed' || coreHandledCard);
    return {
      runId, model, id: prompt.id, class: prompt.class, complexity: prompt.complexity, rep, connectorDependent: Boolean(prompt.connectorDependent),
      success, toolSelectionOk, fileOk, answerOk, outcomeOk, state, cause: judged.cause ?? null, lifecycle: first.status,
      escalated: chain.length > 1, escalatedTo: chain.length > 1 ? 'yes' : null, card: card?.status ?? null,
      tools: tools.map((t) => `${t.toolName}:${t.status}`),
      ttfrMs: firstReply ? Date.parse(firstReply.createdAt) - Date.parse(req.createdAt) : null,
      totalMs: Date.parse(first.completedAt ?? first.updatedAt) - Date.parse(req.createdAt),
      modelCalls: calls.length,
      loadMs: calls.reduce((s, c) => s + (Number(c.loadMs) || 0), 0),
      firstTokenMs: calls[0]?.firstTokenMs ?? null,
      outputTokens: calls.reduce((s, c) => s + (Number(c.outputTokens) || 0), 0),
      stalled: calls.some((c) => c.stallRetried),
    };
  } finally { db.close(); }
}

// ---------- summary ----------
const q = (xs, p) => { const s = xs.filter(Number.isFinite).sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : null; };
function summarize(rows) {
  const by = new Map();
  for (const r of rows) { const k = `${r.model}|${r.class}`; if (!by.has(k)) by.set(k, []); by.get(k).push(r); }
  const table = {};
  const lines = [`# Routing qualification ${runId}`, '', `Scratch Core, ${new Date().toISOString()}. Synthetic prompts (${promptSet.version}); no reply text stored. Connector-dependent prompts score tool selection only.`, '',
    '| Model | Class | Success (decided turns) | Tool selection | Escalated | Needs approval | TTFR p50 | Total p50 / p90 | Load (sum) p50 |', '|---|---|---|---|---|---|---|---|---|'];
  for (const [k, rs] of [...by.entries()].sort()) {
    const [model, cls] = k.split('|');
    // Needs approval (a turn stopped at a pending card): neither success nor failure, so not in pass/sample counts.
    const decided = rs.filter((r) => r.error || r.card !== 'pending');
    const pass = decided.filter((r) => r.success).length;
    const sel = rs.filter((r) => r.toolSelectionOk).length;
    lines.push(`| ${model} | ${cls} | ${pass}/${decided.length} | ${sel}/${rs.length} | ${rs.filter((r) => r.escalated).length} | ${rs.length - decided.length} | ${q(rs.map((r) => r.ttfrMs), 0.5) ?? '–'} ms | ${q(rs.map((r) => r.totalMs), 0.5)} / ${q(rs.map((r) => r.totalMs), 0.9)} ms | ${q(rs.map((r) => r.loadMs), 0.5)} ms |`);
    (table[model] ??= {})[cls] = {
      passCount: pass, sampleCount: decided.length, scenarioCount: new Set(decided.map((r) => r.id)).size,
      toolSelectionCorrect: sel, toolSelectionTotal: rs.length, medianDurationMs: q(rs.map((r) => r.totalMs), 0.5),
      provenance: { source: `qualification:${runId}`, date: new Date().toISOString().slice(0, 10), conditions: `scratch Core, Pi loop, think:false, num_ctx ${NUM_CTX}, q8 KV, operator-pinned model, ${promptSet.version}` },
    };
  }
  fs.writeFileSync(path.join(outDir, 'summary.md'), `${lines.join('\n')}\n`);
  fs.writeFileSync(path.join(outDir, 'capability-table.json'), JSON.stringify(table, null, 2));
  console.log(lines.join('\n'));
}

// ---------- main ----------
// Returns instead of process.exit(): on Windows, exiting while fetch sockets are still closing aborts Node (libuv assert).
async function main() {
  const g = await guards();
  if (!g.ok) { console.log(JSON.stringify({ result: 'skipped', reasons: g.reasons })); return; }
  const prompts = promptSet.prompts.filter((p) => !only || only.has(p.id));
  const perClass = prompts.reduce((m, p) => ({ ...m, [p.class]: (m[p.class] ?? 0) + 1 }), {});
  const repsFor = (p) => Math.max(baseReps, Math.ceil(5 / perClass[p.class])); // M50: ≥5 samples per class
  const plan = models.flatMap((model) => prompts.flatMap((p) => Array.from({ length: repsFor(p) }, (_, i) => ({ model, p, rep: i + 1 }))));
  if (flag('--dry-run')) {
    console.log(JSON.stringify({ result: 'dry-run', runId, turns: plan.length, perClass, outDir, sandbox }));
    return;
  }
  fs.mkdirSync(outDir, { recursive: true });
  fs.mkdirSync(sandbox, { recursive: true });
  const before = await residentNow();
  // Build 252: an engine model needs the GPU the resident Ollama models hold. The guards proved production idle and the
  // owner away, so they are released now and reloaded by restore() at the end (exactly as before the run).
  if (engineRefs.length) for (const m of before) await fetch(`${OLLAMA}/api/generate`, { method: 'POST', body: JSON.stringify({ model: m.name, keep_alive: 0 }) }).catch(() => {});
  const rows = [];
  let stopped = null;
  let stoppedForProduction = false;
  const cleanup = async () => {
    // After a stop because production became active, nothing production may be using is unloaded and nothing is loaded.
    // Build 252: the engine models this run loaded are released before the Ollama models come back.
    for (const ref of engineRefs.filter((m) => m.startsWith('llama-swap#'))) await fetch(`${LLAMA_SWAP}/api/models/unload/${encodeURIComponent(ref.slice('llama-swap#'.length))}`, { method: 'POST', signal: AbortSignal.timeout(60_000) }).catch(() => {});
    const r = await restore(before, { productionActive: stoppedForProduction }).catch((e) => `restore failed: ${e.message}`);
    fs.rmSync(sandboxRoot, { recursive: true, force: true });
    if (rows.length) summarize(rows);
    console.log(JSON.stringify({ result: stopped ? 'stopped' : 'done', runId, turns: rows.length, of: plan.length, stopped, residency: r, outDir }));
  };
  process.on('SIGINT', () => { stopped = 'interrupted'; });
  // A model that answers nothing (an engine 404ing every call, rq-20261202T2156-8c4a) is skipped after three failed turns
  // in a row with no model call, instead of spending the whole run on it.
  const NOT_SERVING_AFTER = 3;
  const silentFailures = new Map();
  const notServing = new Set();
  try {
    for (const step of plan) {
      if (stopped) break;
      if (notServing.has(step.model)) continue;
      const g2 = await guards();
      if (!g2.ok) { stopped = g2.reasons.join('; '); stoppedForProduction = g2.productionActive; break; }
      // Fresh fixtures for every turn: one turn's files never decide another's check.
      fs.rmSync(sandbox, { recursive: true, force: true });
      fs.mkdirSync(sandbox, { recursive: true });
      for (const [name, body] of Object.entries(promptSet.fixtures)) fs.writeFileSync(path.join(sandbox, name), body);
      try {
        const row = await runTurn(g2.scratch, step.model, step.p, step.rep);
        rows.push(row);
      } catch (e) {
        rows.push({ runId, model: step.model, id: step.p.id, class: step.p.class, rep: step.rep, success: false, toolSelectionOk: false, error: String(e.message).slice(0, 160) });
      }
      const last = rows[rows.length - 1];
      fs.appendFileSync(path.join(outDir, 'results.jsonl'), `${JSON.stringify(last)}\n`);
      console.log(`${rows.length}/${plan.length} ${step.model} ${step.p.id}#${step.rep} ${last.success ? 'PASS' : 'fail'}`);
      // Build 257: a turn Core handled itself (a reminder or note it wrote, a reply it composed, its own card) also has no
      // model call; only a turn with no model call, no tool, no reply and no card is the engine not serving
      // (rq-20261203T2006-75bf skipped 201 of 300 turns on every-01/02, which Core answers without the model).
      const coreHandled = (last.tools?.length ?? 0) > 0 || last.ttfrMs != null || last.state === 'awaiting_approval';
      const silent = !last.success && !last.modelCalls && !coreHandled ? (silentFailures.get(step.model) ?? 0) + 1 : 0;
      silentFailures.set(step.model, silent);
      if (silent >= NOT_SERVING_AFTER) {
        notServing.add(step.model);
        console.log(`${step.model}: ${silent} failed turns in a row with no model call; engine not serving, skipping its remaining turns`);
      }
    }
  } finally {
    await cleanup();
  }
}

await main();
