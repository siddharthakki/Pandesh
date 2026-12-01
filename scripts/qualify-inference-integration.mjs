#!/usr/bin/env node
// Live qualification of Core's inference integration (GPU lease + engine control), SCRATCH INSTANCE ONLY.
//
// usage: node scripts/qualify-inference-integration.mjs [--llamacpp-key <llama-swap key on GPU>] [--broken-key <llama-swap key that fails>]
//                                                        [--model gemma4:12b] [--dry-run]
//
// Safety (each one exits before the GPU is touched):
// - Talks only to the scratch Core (D:\PandeshP0Dev\profile\core.json, port 3992). Refuses 3030 and production's data folder.
// - Owner conditions (2026-12-01): installed Pandesh idle (deploy-guard readiness: no active work, no owner message for
//   5 min) and no ComfyUI/Blender job on the GPU. Checked before starting AND again before every model load; if either
//   changes mid-run the script stops at once (result "stopped", exit 3), skips the remaining steps and restores.
// - Skips (exit 0, "skipped") when ComfyUI or Blender is using the GPU, when production Pandesh is not idle, when the
//   scratch Core is not in lease mode "enforce", or when the InferenceLab status command is unavailable.
// - Records the models Ollama had resident at the start and ALWAYS restores them (finally), verified via /api/ps,
//   falling back to Ollama directly if the scratch Core is gone.
// - Never stops or kills any process. Never uses a cloud model. Writes evidence only to PandeshPrivate\acceptance.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';

const SCRATCH_PROFILE = 'D:\\PandeshP0Dev\\profile';
const PROD_DATA = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'KarkeDikha', 'desktop');
const OLLAMA = 'http://127.0.0.1:11434';
const STATUS_SCRIPT = 'D:\\AI\\InferenceLab\\scripts\\inferencelab-status.ps1';
const LEASE_SCRIPT = 'D:\\AI\\InferenceLab\\scripts\\gpu-lease.ps1';
const COMFY_URLS = ['http://127.0.0.1:8188', 'http://127.0.0.1:8000'];
const EVIDENCE_ROOT = process.env.PANDESH_QUALIFICATION_EVIDENCE_DIR || path.join(os.homedir(), 'PandeshPrivate', 'acceptance', 'inference-integration');

const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : fallback; };
const DRY = process.argv.includes('--dry-run');
const MODEL = arg('--model', 'gemma4:12b');
const LLAMACPP_KEY = arg('--llamacpp-key', null);
const BROKEN_KEY = arg('--broken-key', null);
const NUM_CTX = 32_768;
// The qualification lease covers every load it makes (12B at 32K is 8,581 MiB measured; the llama.cpp GPU entry is set by InferenceLab).
const LEASE_MIB = Number(arg('--lease-mib', '10000'));

const startedAt = new Date();
const evidence = { schema: 'pandesh-inference-qualification/1', startedAt: startedAt.toISOString(), host: os.hostname(), model: MODEL, preconditions: {}, steps: [], restore: null, result: 'running' };
const log = (...a) => console.log(`[qualify ${new Date().toISOString().slice(11, 19)}]`, ...a);

function skip(reason, details = {}) {
  evidence.result = 'skipped';
  evidence.skipReason = reason;
  Object.assign(evidence.preconditions, details);
  writeEvidence();
  console.log(`skipped: ${reason}`);
  process.exit(0);
}

async function http(url, { method = 'GET', body, headers = {}, timeoutMs = 10_000 } = {}) {
  const started = Date.now();
  try {
    const res = await fetch(url, { method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(timeoutMs) });
    const text = await res.text();
    let json; try { json = JSON.parse(text); } catch { json = undefined; }
    return { ok: res.ok, status: res.status, json, text, ms: Date.now() - started };
  } catch (err) {
    return { ok: false, status: 0, error: String(err?.cause?.code ?? err?.message ?? err), ms: Date.now() - started };
  }
}

function readCoreEndpoint(dataDir) {
  const rec = JSON.parse(fs.readFileSync(path.join(dataDir, 'core.json'), 'utf8'));
  return { url: `http://127.0.0.1:${rec.port}`, port: rec.port, token: fs.readFileSync(path.join(dataDir, 'core.token'), 'utf8').trim(), hostToken: fs.existsSync(path.join(dataDir, 'host.token')) ? fs.readFileSync(path.join(dataDir, 'host.token'), 'utf8').trim() : null };
}

// Every child process runs asynchronously: a synchronous spawn blocks this script's event loop for seconds, and the
// owner watcher's in-flight readiness request then "times out" on resume (run 3, 2026-12-01: a false stop).
function run(cmd, args, timeoutMs, env) {
  return new Promise((resolve) => {
    execFile(cmd, args, { encoding: 'utf8', timeout: timeoutMs, windowsHide: true, maxBuffer: 4 << 20, ...(env ? { env } : {}) }, (err, stdout) => {
      resolve({ status: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: String(stdout ?? '') });
    });
  });
}

async function labStatus() {
  const started = Date.now();
  const r = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', STATUS_SCRIPT], 12_000);
  try { return { ...JSON.parse(r.stdout.trim().split(/\r?\n/).pop()), _ms: Date.now() - started }; } catch { return null; }
}

async function gpuProcesses() {
  // nvidia-smi lists GPU-using processes (memory is [N/A] on WDDM, but the PID set still shows nothing was stopped).
  const r = await run('nvidia-smi', ['--query-compute-apps=pid,process_name', '--format=csv,noheader'], 5_000);
  return r.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).sort();
}

async function runningProcessNames() {
  const r = await run('tasklist', ['/FO', 'CSV', '/NH'], 10_000);
  return r.stdout.split(/\r?\n/).map((l) => (l.split('","')[0] ?? '').replace(/^"/, '').toLowerCase()).filter(Boolean);
}

async function comfyBusy() {
  for (const base of COMFY_URLS) {
    const q = await http(`${base}/queue`, { timeoutMs: 2_000 });
    if (!q.ok || !q.json) continue;
    const running = q.json.queue_running?.length ?? 0;
    const pending = q.json.queue_pending?.length ?? 0;
    const stats = await http(`${base}/system_stats`, { timeoutMs: 2_000 });
    const dev = stats.json?.devices?.[0];
    const torchReservedMiB = dev && typeof dev.torch_vram_total === 'number' ? Math.round(dev.torch_vram_total / 1048576) : null;
    return { reachable: base, running, pending, torchReservedMiB, busy: running + pending > 0 || (torchReservedMiB ?? 0) > 1024 };
  }
  return { reachable: null, busy: false };
}

async function step(name, fn) {
  const s = { name, startedAt: new Date().toISOString() };
  const t0 = Date.now();
  s.gpuBefore = (await labStatus())?.gpu ?? null;
  try {
    Object.assign(s, await fn());
  } catch (err) {
    s.pass = false;
    s.error = String(err?.message ?? err);
    if (err instanceof StopQualification) { s.pass = null; s.note = 'stopped: owner conditions changed'; s.ms = Date.now() - t0; evidence.steps.push(s); throw err; }
  }
  s.ms = Date.now() - t0;
  s.gpuAfter = (await labStatus())?.gpu ?? null;
  // Also re-check right after every step: a change during a step (run 1, 2026-12-01: the owner sent a message 7 s
  // after the pre-load check) stops the run before the next step instead of at the next load.
  const after = await ownerConditions();
  evidence.conditionChecks.push({ after: name, ok: after.ok, reason: after.reason ?? null, at: after.details.at });
  const onGpu = await productionModelsOnGpu();
  if (!onGpu.ok) { after.ok = false; after.reason = `production's model is partly offloaded: ${JSON.stringify(onGpu.partial)}`; }
  if (emergency) { after.ok = false; after.reason = after.reason ?? emergency; }
  if (!after.ok) {
    await emergencyUnload(after.reason);
    s.conditionsChangedDuring = after.reason;
    evidence.steps.push(s);
    log(`${s.pass ? 'PASS' : 'FAIL'} ${name} (${s.ms} ms) - then conditions changed`);
    throw new StopQualification(`stopped after "${name}": ${after.reason}`);
  }
  evidence.steps.push(s);
  log(`${s.pass ? 'PASS' : s.pass === null ? 'NOT RUN' : 'FAIL'} ${name} (${s.ms} ms)${s.note ? ' - ' + s.note : ''}${s.error ? ' - ' + s.error : ''}`);
  return s;
}

function writeEvidence() {
  const dir = path.join(EVIDENCE_ROOT, startedAt.toISOString().replace(/[:.]/g, '-'));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'qualification.json'), JSON.stringify(evidence, null, 2));
  const lines = [`# Inference integration qualification ${evidence.startedAt}`, '', `Result: **${evidence.result}**${evidence.skipReason ? ` (${evidence.skipReason})` : ''}`, '', '| # | Step | Result | ms | GPU used before → after (MiB) | Note |', '|---|---|---|---|---|---|'];
  evidence.steps.forEach((s, i) => lines.push(`| ${i + 1} | ${s.name} | ${s.pass ? 'PASS' : s.pass === null ? 'not run' : 'FAIL'} | ${s.ms ?? ''} | ${s.gpuBefore?.usedMiB ?? '?'} → ${s.gpuAfter?.usedMiB ?? '?'} | ${(s.note ?? s.error ?? '').replace(/\|/g, '/')} |`));
  if (evidence.restore) lines.push('', `Restore: ${evidence.restore.ok ? 'OK' : 'FAILED'}: ${JSON.stringify(evidence.restore.models)}`);
  fs.writeFileSync(path.join(dir, 'SUMMARY.md'), lines.join('\n') + '\n');
  evidence.evidenceDir = dir;
}

// ---------------------------------------------------------------------------------------------------------------
// Preconditions
// ---------------------------------------------------------------------------------------------------------------
let scratch;
try { scratch = readCoreEndpoint(SCRATCH_PROFILE); } catch { skip('scratch Core is not running (no D:\\PandeshP0Dev\\profile\\core.json); start it with safe-launch.mjs and PANDESH_GPU_LEASE_MODE=enforce'); }
if (scratch.port === 3030) { console.error('REFUSED: the scratch profile points at port 3030'); process.exit(2); }
if (path.resolve(SCRATCH_PROFILE).toLowerCase().startsWith(path.resolve(PROD_DATA).toLowerCase())) { console.error('REFUSED: production data folder'); process.exit(2); }
if (!scratch.hostToken) skip('scratch host.token missing: the inference routes are host-only');
const scratchAuth = { Authorization: `Bearer ${scratch.token}`, 'X-Client-Id': 'inference-qualification' };
const hostAuth = { ...scratchAuth, 'X-Host-Token': scratch.hostToken };

let prod = null;
try { prod = readCoreEndpoint(PROD_DATA); } catch { /* production not running: nothing to protect */ }

/** The owner's conditions, read fresh: installed Pandesh idle and no ComfyUI/Blender job on the GPU. */
async function ownerConditions() {
  const procs = await runningProcessNames();
  const blender = procs.filter((p) => p.startsWith('blender'));
  const comfy = await comfyBusy();
  const comfyProcess = procs.filter((p) => /comfy/i.test(p));
  const details = { at: new Date().toISOString(), blenderProcesses: blender, comfyui: { ...comfy, processes: comfyProcess } };
  if (blender.length) return { ok: false, reason: 'Blender is running (its GPU use cannot be measured per process on this PC)', details };
  if (comfy.busy) return { ok: false, reason: `ComfyUI is using the GPU (queue ${comfy.running}+${comfy.pending}, torch reserved ${comfy.torchReservedMiB} MiB)`, details };
  if (comfyProcess.length && !comfy.reachable) return { ok: false, reason: 'a ComfyUI process is running but its API does not answer, so its GPU use cannot be checked', details };
  if (prod) {
    const ready = await http(`${prod.url}/v1/core/update-readiness`, { headers: { Authorization: `Bearer ${prod.token}`, 'X-Client-Id': 'inference-qualification' }, timeoutMs: 5_000 });
    details.production = { port: prod.port, idle: ready.json?.idle ?? null, reasons: ready.json?.reasons ?? null };
    // Fail closed: a readiness that cannot be read is not "idle".
    if (!ready.ok || ready.json?.idle !== true) return { ok: false, reason: `installed Pandesh is not idle: ${JSON.stringify(ready.json?.reasons ?? ready.error ?? ready.status)}`, details };
  }
  return { ok: true, details };
}

class StopQualification extends Error {}
evidence.conditionChecks = [];
/** Called right before every model load: stops the run at once if the owner's conditions changed. */
async function guard(label) {
  if (emergency) throw new StopQualification(`stopped before "${label}": ${emergency}`);
  const c = await ownerConditions();
  evidence.conditionChecks.push({ before: label, ok: c.ok, reason: c.reason ?? null, at: c.details.at });
  if (!c.ok) throw new StopQualification(`stopped before "${label}": ${c.reason}`);
}

const start = await ownerConditions();
Object.assign(evidence.preconditions, start.details);
if (!start.ok) skip(start.reason);

const health = await http(`${scratch.url}/v1/gpu/lease/health`, { headers: scratchAuth });
const status0 = await http(`${scratch.url}/v1/inference/status`, { headers: hostAuth, timeoutMs: 15_000 });
evidence.preconditions.scratch = { port: scratch.port, health: health.json, mode: status0.json?.mode };
if (!status0.ok) skip(`scratch Core inference status unavailable (${status0.status} ${status0.error ?? ''})`);
if (status0.json?.mode !== 'enforce') skip(`scratch Core lease mode is "${status0.json?.mode}", qualification needs "enforce"`);
if (!status0.json?.status_ok) skip(`InferenceLab status command unavailable: ${status0.json?.status_reason}`);

const ps0 = await http(`${OLLAMA}/api/ps`);
const startResident = (ps0.json?.models ?? []).map((m) => ({ model: m.name, context: m.context_length || NUM_CTX }));
evidence.preconditions.startResident = startResident;
evidence.preconditions.gpuProcessesStart = await gpuProcesses();
log('preconditions OK; resident at start:', JSON.stringify(startResident));
if (DRY) { evidence.result = 'dry-run'; writeEvidence(); console.log('dry-run: preconditions met, nothing loaded'); process.exit(0); }

// ---------------------------------------------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------------------------------------------
const loadedByUs = new Set();
/** Everything this run may have in VRAM, added BEFORE each load request (an in-flight load counts too). */
const touched = new Set();
let leaseId = null;

// Owner-first watcher (lead rule after run 1, where the owner's 26B loaded partly offloaded beside this run's 12B):
// production is polled every 500 ms; the moment it is not idle (a message, a turn, any activity), everything this run
// may hold in VRAM is unloaded at once, before anything else, and the run stops. Never stops or touches production.
let emergency = null;
async function emergencyUnload(reason) {
  if (emergency) return;
  emergency = reason;
  const t = Date.now();
  log(`OWNER ACTIVITY: ${reason} - unloading this run's models first`);
  await Promise.all([...touched].map(async (key) => {
    const [engine, ...rest] = key.split(':');
    const model = rest.join(':');
    if (engine === 'ollama') await http(`${OLLAMA}/api/generate`, { method: 'POST', timeoutMs: 15_000, body: { model, keep_alive: 0 } });
    else await http(`http://127.0.0.1:18090/api/models/unload/${encodeURIComponent(model)}`, { method: 'POST', timeoutMs: 15_000 });
  }));
  evidence.emergency = { reason, at: new Date(t).toISOString(), unloaded: [...touched], unloadMs: Date.now() - t };
}
let watching = false;
let watchTicks = 0;
let unanswered = 0;
const watcher = setInterval(async () => {
  if (watching || emergency) return;
  watching = true;
  try {
    watchTicks += 1;
    if (prod) {
      const r = await http(`${prod.url}/v1/core/update-readiness`, { headers: { Authorization: `Bearer ${prod.token}`, 'X-Client-Id': 'inference-qualification' }, timeoutMs: 4_000 });
      // A clear "not idle" stops at once; a missing answer (slow readiness under load, run 2) stops on the second in a row.
      if (r.ok && r.json?.idle !== true) await emergencyUnload(`installed Pandesh not idle: ${JSON.stringify(r.json?.reasons)}`);
      else if (!r.ok) { unanswered += 1; if (unanswered >= 2) await emergencyUnload(`installed Pandesh readiness unanswered twice: ${r.error ?? r.status}`); }
      else unanswered = 0;
    }
    if (!emergency && watchTicks % 10 === 0) { // ComfyUI / Blender every ~5 s (process listing is slower)
      const c = await ownerConditions();
      if (!c.ok) await emergencyUnload(c.reason);
    }
  } finally { watching = false; }
}, 500);

/** Models resident in Ollama that this run did not load (production's) must be fully on the GPU. */
async function productionModelsOnGpu() {
  const ps = await http(`${OLLAMA}/api/ps`);
  const partial = (ps.json?.models ?? []).filter((x) => !touched.has(`ollama:${x.name}`) && typeof x.size === 'number' && typeof x.size_vram === 'number' && x.size_vram < x.size * 0.98)
    .map((x) => ({ model: x.name, size_mib: Math.round(x.size / 1048576), size_vram_mib: Math.round(x.size_vram / 1048576) }));
  return { ok: partial.length === 0, partial };
}
try {
  await step('1 discover engines and models', async () => {
    const st = status0.json;
    const lab = await labStatus();
    const engines = (lab?.engines ?? []).filter((e) => e.reachable).map((e) => e.id);
    const ollamaModels = ((await http(`${OLLAMA}/api/tags`)).json?.models ?? []).map((m) => m.name);
    const swapModels = ((await http('http://127.0.0.1:18090/v1/models')).json?.data ?? []).map((m) => m.id);
    return { pass: engines.length >= 2 && ollamaModels.includes(MODEL), engines, ollamaModels, swapModels, footprints: lab?.footprints?.entries?.length ?? 0, statusMs: lab?._ms, coreOwn: st.core_own_leases, note: `${engines.length} engines, ${ollamaModels.length} Ollama models, ${swapModels.length} llama-swap keys` };
  });

  await step('2 acquire a GPU lease (after freeing the GPU of the owner\'s model, which is restored at the end)', async () => {
    await guard('2 unload the owner\'s model, then acquire');
    // Core never evicts a model it did not load (here: production Pandesh's). Freeing it is this run's explicit,
    // owner-approved operator action, verified, and undone first on any stop.
    const freed = [];
    for (const m of startResident) {
      const vram = (ps0.json?.models ?? []).find((x) => x.name === m.model)?.size_vram ?? 0;
      const u = await http(`${scratch.url}/v1/inference/unload`, { method: 'POST', headers: hostAuth, timeoutMs: 60_000, body: { engine: 'ollama', model: m.model, expected_mib: Math.round(vram / 1048576) } });
      freed.push({ model: m.model, outcome: u.json?.outcome, freed_mib: u.json?.freed_mib, ms: u.ms });
    }
    const r = await http(`${scratch.url}/v1/gpu/lease/acquire`, { method: 'POST', headers: scratchAuth, timeoutMs: 90_000, body: { holder: 'qualification', purpose: `load ${MODEL}`, priority: 'background', expected_peak_vram_mib: LEASE_MIB, context: NUM_CTX, max_duration_s: 1_800 } });
    leaseId = r.json?.lease_id ?? null;
    return { pass: freed.every((f) => f.outcome === 'ok') && r.json?.status === 'grant', freed, response: r.json, acquireMs: r.ms, note: `freed ${JSON.stringify(freed.map((f) => `${f.model} ${f.freed_mib} MiB ${f.ms} ms`))}; acquire ${r.json?.status} in ${r.ms} ms (need ${r.json?.need_mib} MiB)` };
  });

  await step(`3 load ${MODEL} on Ollama at ${NUM_CTX}`, async () => {
    await guard(`3 load ${MODEL}`);
    touched.add(`ollama:${MODEL}`);
    const r = await http(`${scratch.url}/v1/inference/load`, { method: 'POST', headers: hostAuth, timeoutMs: 240_000, body: { engine: 'ollama', model: MODEL, num_ctx: NUM_CTX, lease_id: leaseId } });
    if (r.json?.outcome === 'ok') loadedByUs.add(`ollama:${MODEL}`);
    return { pass: r.json?.outcome === 'ok', response: r.json, note: `${r.json?.outcome}, ${r.json?.latencyMs} ms, +${r.json?.vramDeltaMiB} MiB` };
  });

  await step('4 run inference', async () => {
    const r = await http(`${scratch.url}/v1/inference/infer`, { method: 'POST', headers: hostAuth, timeoutMs: 120_000, body: { engine: 'ollama', model: MODEL, prompt: 'Reply with the single word PONG.', num_ctx: NUM_CTX, max_tokens: 8, lease_id: leaseId } });
    return { pass: r.json?.outcome === 'ok' && Boolean(r.json?.text?.trim()), response: r.json, note: `${r.json?.outcome}: "${String(r.json?.text ?? '').trim().slice(0, 30)}" ${r.json?.latencyMs} ms, first token ${r.json?.firstTokenMs} ms` };
  });

  await step('5 unload (memory verified back)', async () => {
    const r = await http(`${scratch.url}/v1/inference/unload`, { method: 'POST', headers: hostAuth, timeoutMs: 60_000, body: { engine: 'ollama', model: MODEL, expected_mib: 8_581 } });
    if (r.json?.outcome === 'ok') loadedByUs.delete(`ollama:${MODEL}`);
    return { pass: r.json?.outcome === 'ok', response: r.json, note: `${r.json?.outcome}, freed ${r.json?.freed_mib} MiB` };
  });

  await step('6 switch engine: Ollama → llama.cpp on GPU via llama-swap, then inference', async () => {
    if (!LLAMACPP_KEY) return { pass: null, note: 'not run: no --llamacpp-key (InferenceLab GPU entry not provided yet)' };
    await guard(`6 load ${LLAMACPP_KEY} on llama.cpp`);
    touched.add(`llama-swap:${LLAMACPP_KEY}`);
    const sw = await http(`${scratch.url}/v1/inference/switch`, { method: 'POST', headers: hostAuth, timeoutMs: 600_000, body: { to: { engine: 'llama-swap', model: LLAMACPP_KEY }, lease_id: leaseId } });
    if (sw.json?.load?.outcome === 'ok') loadedByUs.add(`llama-swap:${LLAMACPP_KEY}`);
    const inf = await http(`${scratch.url}/v1/inference/infer`, { method: 'POST', headers: hostAuth, timeoutMs: 120_000, body: { engine: 'llama-swap', model: LLAMACPP_KEY, prompt: 'Reply with the single word PONG.', max_tokens: 8, lease_id: leaseId } });
    const un = await http(`${scratch.url}/v1/inference/unload`, { method: 'POST', headers: hostAuth, timeoutMs: 60_000, body: { engine: 'llama-swap', model: LLAMACPP_KEY, expected_mib: Math.max(0, sw.json?.load?.vramDeltaMiB ?? 0) } });
    if (un.json?.outcome === 'ok') loadedByUs.delete(`llama-swap:${LLAMACPP_KEY}`);
    return { pass: sw.json?.load?.outcome === 'ok' && inf.json?.outcome === 'ok' && un.json?.outcome === 'ok', switch: sw.json, infer: inf.json, unload: un.json, note: `load ${sw.json?.load?.outcome} ${sw.json?.load?.latencyMs} ms (+${sw.json?.load?.vramDeltaMiB} MiB), infer ${inf.json?.outcome} ${inf.json?.latencyMs} ms, unload ${un.json?.outcome}` };
  });

  await step('7 insufficient VRAM: a request larger than the whole card is refused and nothing is stopped', async () => {
    const before = await gpuProcesses();
    // More than the card can ever give, read live. A fixed 19,000 MiB fits a 24 GB card once our own lease ends, so
    // "wait" is the correct answer to it (runs 4 and 5).
    const st0 = (await http(`${scratch.url}/v1/inference/status`, { headers: hostAuth, timeoutMs: 20_000 })).json;
    const OVERSIZE = (st0?.gpu?.totalMiB ?? 24_576) + 1024;
    const r = await http(`${scratch.url}/v1/gpu/lease/acquire`, { method: 'POST', headers: scratchAuth, timeoutMs: 60_000, body: { holder: 'qualification-oversize', purpose: 'NInfer-class load', priority: 'background', expected_peak_vram_mib: OVERSIZE, max_duration_s: 60 } });
    // The real InferenceLab client too: exit 1 = refuse.
    const ps = await run('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', LEASE_SCRIPT, '-Action', 'acquire', '-Holder', 'inferencelab-qualification', '-Purpose', 'oversize', '-Priority', 'background', '-ExpectedPeakVramMib', String(OVERSIZE), '-MaxDurationS', '60'],
      60_000, { ...process.env, INFERENCELAB_CORE_URL: scratch.url, INFERENCELAB_CORE_TOKEN_FILE: path.join(SCRATCH_PROFILE, 'core.token') });
    const after = await gpuProcesses();
    const unchanged = JSON.stringify(before) === JSON.stringify(after);
    // Concurrent workloads: two holders ask for the same free gap at the same moment; exactly one may get it.
    const st = (await http(`${scratch.url}/v1/inference/status`, { headers: hostAuth, timeoutMs: 20_000 })).json;
    const gap = st?.gpu ? st.gpu.totalMiB - st.gpu.usedMiB - 1536 - LEASE_MIB : 0;
    const each = Math.floor(gap * 0.75);
    let concurrent = { skipped: `free gap ${gap} MiB too small` };
    if (each >= 500) {
      const [a, b] = await Promise.all(['qualification-a', 'qualification-b'].map((holder) => http(`${scratch.url}/v1/gpu/lease/acquire`, { method: 'POST', headers: scratchAuth, timeoutMs: 60_000, body: { holder, purpose: 'concurrency check', priority: 'background', expected_peak_vram_mib: each, max_duration_s: 60 } })));
      for (const [holder, x] of [['qualification-a', a], ['qualification-b', b]]) if (x.json?.lease_id) await http(`${scratch.url}/v1/gpu/lease/release`, { method: 'POST', headers: scratchAuth, timeoutMs: 30_000, body: { lease_id: x.json.lease_id, holder } });
      concurrent = { each_mib: each, gap_mib: gap, statuses: [a.json?.status, b.json?.status].sort() };
    }
    const oneWins = !('statuses' in concurrent) || JSON.stringify(concurrent.statuses) === JSON.stringify(['grant', 'wait']);
    return { pass: r.json?.status === 'refuse' && ps.status === 1 && unchanged && oneWins, response: r.json, leaseScriptExit: ps.status, leaseScriptOut: String(ps.stdout).slice(-400), gpuProcessesUnchanged: unchanged, concurrent, oversizeMiB: OVERSIZE, note: `${OVERSIZE} MiB -> ${r.json?.status}:${String(r.json?.reason ?? '').slice(0, 140)}; gpu-lease.ps1 exit ${ps.status}; GPU processes unchanged ${unchanged}; two holders x ${concurrent.each_mib ?? '-'} MiB at once -> ${JSON.stringify(concurrent.statuses ?? concurrent.skipped)}` };
  });

  await step('8 recover from a failed load', async () => {
    await guard('8 failed-load attempts');
    touched.add(`ollama:${MODEL}`);
    const missing = await http(`${scratch.url}/v1/inference/switch`, { method: 'POST', headers: hostAuth, timeoutMs: 240_000, body: { to: { engine: 'ollama', model: 'pandesh-qualification:does-not-exist', num_ctx: NUM_CTX }, lease_id: leaseId } });
    let broken = null;
    if (BROKEN_KEY) broken = await http(`${scratch.url}/v1/inference/load`, { method: 'POST', headers: hostAuth, timeoutMs: 120_000, body: { engine: 'llama-swap', model: BROKEN_KEY, lease_id: leaseId } });
    // Recovery: the next normal load works.
    await guard(`8 reload ${MODEL}`);
    const again = await http(`${scratch.url}/v1/inference/load`, { method: 'POST', headers: hostAuth, timeoutMs: 240_000, body: { engine: 'ollama', model: MODEL, num_ctx: NUM_CTX, lease_id: leaseId } });
    if (again.json?.outcome === 'ok') loadedByUs.add(`ollama:${MODEL}`);
    const pass = missing.json?.load?.outcome === 'model_not_found' && (!BROKEN_KEY || ['engine_down', 'load_timeout'].includes(broken?.json?.outcome)) && again.json?.outcome === 'ok';
    return { pass, missing: missing.json, broken: broken?.json ?? 'not run (no --broken-key)', recovered: again.json, note: `missing → ${missing.json?.load?.outcome}; broken → ${broken?.json?.outcome ?? 'not run'}; reload → ${again.json?.outcome} ${again.json?.latencyMs} ms` };
  });

  await step('9 release the lease (memory verified)', async () => {
    if (loadedByUs.has(`ollama:${MODEL}`)) {
      const un = await http(`${scratch.url}/v1/inference/unload`, { method: 'POST', headers: hostAuth, timeoutMs: 60_000, body: { engine: 'ollama', model: MODEL, expected_mib: 8_581 } });
      if (un.json?.outcome === 'ok') loadedByUs.delete(`ollama:${MODEL}`);
    }
    if (!leaseId) return { pass: false, note: 'no lease was granted in step 2' };
    const r = await http(`${scratch.url}/v1/gpu/lease/release`, { method: 'POST', headers: scratchAuth, timeoutMs: 60_000, body: { lease_id: leaseId, holder: 'qualification' } });
    const st = await http(`${scratch.url}/v1/gpu/lease/status`, { headers: scratchAuth, timeoutMs: 15_000 });
    leaseId = r.json?.status === 'released' ? null : leaseId;
    return { pass: r.json?.status === 'released' && (st.json?.leases ?? []).length === 0, response: r.json, leasesAfter: st.json?.leases, note: `${r.json?.status}, verified_free ${r.json?.verified_free}, active leases now ${(st.json?.leases ?? []).length}` };
  });
} catch (err) {
  if (!(err instanceof StopQualification)) throw err;
  evidence.stopped = err.message;
  log(err.message, '- restoring now');
} finally {
  // -------------------------------------------------------------------------------------------------------------
  // 10. Restore normal operation, whatever happened above.
  // -------------------------------------------------------------------------------------------------------------
  // The owner's model comes back FIRST (lead rule, 2026-12-01): drop what this run loaded without waiting, put the
  // owner's model back directly through Ollama at its context (the same call Pandesh makes to pin it, so the scratch
  // Core never claims it as its own), and only then release the lease.
  clearInterval(watcher);
  const t0 = Date.now();
  // Everything this run may hold (in-flight loads included), unloaded directly and in parallel.
  await Promise.all([...touched].map(async (key) => {
    const [engine, ...rest] = key.split(':');
    const model = rest.join(':');
    if (engine === 'ollama') await http(`${OLLAMA}/api/generate`, { method: 'POST', timeoutMs: 30_000, body: { model, keep_alive: 0 } });
    else await http(`http://127.0.0.1:18090/api/models/unload/${encodeURIComponent(model)}`, { method: 'POST', timeoutMs: 30_000 });
  }));
  const psOf = async () => (await http(`${OLLAMA}/api/ps`)).json?.models ?? [];
  const restored = [];
  for (const m of startResident) {
    const live = (await psOf()).find((x) => x.name === m.model && x.context_length === m.context);
    if (live) { restored.push({ model: m.model, context: m.context, via: 'already resident', ok: true, ms: 0 }); continue; }
    const r = await http(`${OLLAMA}/api/generate`, { method: 'POST', timeoutMs: 240_000, body: { model: m.model, keep_alive: '30m', options: { num_ctx: m.context } } });
    restored.push({ model: m.model, context: m.context, via: 'ollama', ok: r.ok, ms: r.ms });
  }
  // The owner's model must be 100 % on the GPU (size_vram == size). If it is partly offloaded, reload it, but only while
  // production runs no turn (a reload mid-turn would break the owner's call): wait for that, bounded.
  const fullOnGpu = [];
  for (const m of startResident) {
    let live = (await psOf()).find((x) => x.name === m.model);
    let repaired = null;
    if (live && live.size_vram < live.size * 0.98) {
      const waitStart = Date.now();
      let quiet = !prod;
      while (!quiet && Date.now() - waitStart < 15 * 60_000) {
        const r = await http(`${prod.url}/v1/core/update-readiness`, { headers: { Authorization: `Bearer ${prod.token}`, 'X-Client-Id': 'inference-qualification' }, timeoutMs: 5_000 });
        quiet = r.ok && (r.json?.activeAttempts ?? 1) === 0 && (r.json?.runningAttempts ?? 1) === 0;
        if (!quiet) await new Promise((res) => setTimeout(res, 5_000));
      }
      if (quiet) {
        await http(`${OLLAMA}/api/generate`, { method: 'POST', timeoutMs: 30_000, body: { model: m.model, keep_alive: 0 } });
        const r = await http(`${OLLAMA}/api/generate`, { method: 'POST', timeoutMs: 240_000, body: { model: m.model, keep_alive: '30m', options: { num_ctx: m.context } } });
        repaired = { waitedMs: Date.now() - waitStart, reloadMs: r.ms, ok: r.ok };
        live = (await psOf()).find((x) => x.name === m.model);
      } else repaired = { waitedMs: Date.now() - waitStart, ok: false, note: 'production stayed busy; not reloaded mid-turn' };
    }
    fullOnGpu.push({ model: m.model, size_mib: live ? Math.round(live.size / 1048576) : null, size_vram_mib: live ? Math.round(live.size_vram / 1048576) : null, full: Boolean(live && live.size_vram >= live.size * 0.98), repaired });
  }
  if (leaseId) await http(`${scratch.url}/v1/gpu/lease/release`, { method: 'POST', headers: scratchAuth, timeoutMs: 60_000, body: { lease_id: leaseId, holder: 'qualification' } });
  const psEnd = await psOf();
  const residentEnd = psEnd.map((m) => ({ model: m.name, context: m.context_length, size_mib: Math.round(m.size / 1048576), size_vram_mib: Math.round(m.size_vram / 1048576) }));
  const allBack = startResident.every((s) => residentEnd.some((e) => e.model === s.model && e.context === s.context));
  const allFull = fullOnGpu.every((f) => f.full);
  const prodReady = prod ? await http(`${prod.url}/v1/core/update-readiness`, { headers: { Authorization: `Bearer ${prod.token}`, 'X-Client-Id': 'inference-qualification' }, timeoutMs: 5_000 }) : null;
  const leasesEnd = await http(`${scratch.url}/v1/gpu/lease/status`, { headers: scratchAuth, timeoutMs: 15_000 });
  evidence.restore = { ok: allBack && allFull, ms: Date.now() - t0, models: restored, fullOnGpu, residentEnd, productionAnswers: prodReady ? prodReady.ok : 'not running', activeLeasesEnd: (leasesEnd.json?.leases ?? []).length, gpuProcessesEnd: await gpuProcesses() };
  evidence.steps.push({ name: '10 restore normal Pandesh operation', pass: allBack && allFull && (leasesEnd.json?.leases ?? []).length === 0 && (!prod || prodReady?.ok), ms: Date.now() - t0, note: `resident again: ${JSON.stringify(residentEnd)}; 100% on GPU: ${allFull}; active leases ${(leasesEnd.json?.leases ?? []).length}` });
  const required = evidence.steps.filter((s) => s.pass !== null);
  evidence.result = evidence.stopped ? 'stopped' : required.every((s) => s.pass) ? 'pass' : 'fail';
  evidence.finishedAt = new Date().toISOString();
  writeEvidence();
  log(`result: ${evidence.result}; evidence: ${evidence.evidenceDir}`);
  process.exitCode = evidence.result === 'pass' ? 0 : evidence.result === 'stopped' ? 3 : 1;
}
