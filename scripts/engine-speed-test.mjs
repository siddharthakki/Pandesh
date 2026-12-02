#!/usr/bin/env node
/**
 * Build 250: GPU speed test for one model on a local OpenAI-compatible engine (LocalAI, llama-swap, llama.cpp server),
 * run before any real Pandesh turn is routed to it. Read-only toward Pandesh: it talks to the engine only.
 *
 *   node scripts/engine-speed-test.mjs --engine http://127.0.0.1:18082 --model inkling-2-mini [--min-free-mib 18000] [--runs 3]
 *
 * Refuses to start when the GPU does not have --min-free-mib free (it never stops anything to make room). Reports load
 * time, time to first streamed token, output tokens per second, and whether the model answered or only thought.
 * Prints one JSON line per run plus a summary; exit 0 = answered on every run, 2 = refused (GPU busy), 1 = failed.
 */
import { execFileSync } from 'node:child_process';

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]]] : acc), []));
const engine = String(args.engine ?? '').replace(/\/+$/, '').replace(/\/v1$/, '');
const model = String(args.model ?? '');
const minFree = Number(args['min-free-mib'] ?? 18000);
const runs = Math.max(1, Math.min(10, Number(args.runs ?? 3)));
const maxTokens = Number(args['max-tokens'] ?? 256);
if (!engine || !model) { console.error('usage: --engine <loopback url> --model <id>'); process.exit(1); }
const host = new URL(engine).hostname;
if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host)) { console.error(`engine must be loopback, got ${host}`); process.exit(1); }

function gpu() {
  try {
    const out = execFileSync('nvidia-smi', ['--query-gpu=memory.used,memory.free,utilization.gpu', '--format=csv,noheader,nounits'], { encoding: 'utf8' }).trim().split('\n')[0];
    const [used, free, util] = out.split(',').map((x) => Number(x.trim()));
    return { usedMiB: used, freeMiB: free, utilPct: util };
  } catch { return null; }
}

const before = gpu();
if (!before) { console.error('nvidia-smi not available: cannot check the GPU'); process.exit(1); }
if (before.freeMiB < minFree) {
  console.log(JSON.stringify({ refused: true, reason: `GPU has ${before.freeMiB} MiB free, needs ${minFree}`, gpu: before }));
  process.exit(2);
}

const PROMPT = 'In three short sentences, explain why the sky looks blue. Answer directly.';

async function streamOnce() {
  const started = performance.now();
  const res = await fetch(`${engine}/v1/chat/completions`, {
    method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model, messages: [{ role: 'user', content: PROMPT }], max_tokens: maxTokens, stream: true, stream_options: { include_usage: true } }),
    signal: AbortSignal.timeout(600_000),
  });
  if (!res.ok) return { ok: false, status: res.status, error: (await res.text()).slice(0, 300) };
  let firstTokenMs = null; let text = ''; let reasoning = ''; let finish = null; let usage = null; let buf = '';
  const decoder = new TextDecoder();
  for await (const chunk of res.body) {
    buf += decoder.decode(chunk, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') continue;
      let obj; try { obj = JSON.parse(data); } catch { continue; }
      if (obj.usage) usage = obj.usage;
      const c = obj.choices?.[0];
      if (!c) continue;
      const d = c.delta ?? {};
      const piece = (d.content ?? '') + (d.reasoning_content ?? d.reasoning ?? '');
      if (piece && firstTokenMs === null) firstTokenMs = Math.round(performance.now() - started);
      text += d.content ?? '';
      reasoning += d.reasoning_content ?? d.reasoning ?? '';
      if (c.finish_reason) finish = c.finish_reason;
    }
  }
  const totalMs = Math.round(performance.now() - started);
  const outTokens = usage?.completion_tokens ?? null;
  const genMs = firstTokenMs !== null ? totalMs - firstTokenMs : null;
  return {
    ok: true, totalMs, firstTokenMs, finish, outputTokens: outTokens,
    tokPerSec: outTokens && genMs ? Math.round((outTokens / (genMs / 1000)) * 10) / 10 : null,
    answerChars: text.trim().length, reasoningChars: reasoning.length,
    thoughtOnly: !text.trim() && reasoning.length > 0,
    answerStart: text.trim().slice(0, 80),
  };
}

const loadStarted = performance.now();
const load = await fetch(`${engine}/v1/chat/completions`, {
  method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ model, messages: [{ role: 'user', content: 'ok' }], max_tokens: 1, stream: false }), signal: AbortSignal.timeout(900_000),
}).then(async (r) => ({ ok: r.ok, status: r.status, body: r.ok ? '' : (await r.text()).slice(0, 300) })).catch((e) => ({ ok: false, error: String(e) }));
const loadMs = Math.round(performance.now() - loadStarted);
const loaded = gpu();
console.log(JSON.stringify({ step: 'load', model, ok: load.ok, loadMs, ...(load.ok ? {} : { detail: load.body ?? load.error }), gpuBefore: before, gpuAfterLoad: loaded }));
if (!load.ok) process.exit(1);

const results = [];
for (let n = 1; n <= runs; n++) {
  const r = await streamOnce().catch((e) => ({ ok: false, error: String(e) }));
  results.push(r);
  console.log(JSON.stringify({ step: 'run', n, ...r }));
}
const good = results.filter((r) => r.ok && !r.thoughtOnly && r.answerChars > 0);
const median = (xs) => { const s = xs.filter((x) => typeof x === 'number').sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : null; };
const summary = {
  step: 'summary', engine, model, runs, answered: good.length, thoughtOnly: results.filter((r) => r.thoughtOnly).length,
  medianFirstTokenMs: median(results.map((r) => r.firstTokenMs)), medianTokPerSec: median(results.map((r) => r.tokPerSec)),
  loadMs, vramUsedAfterLoadMiB: loaded?.usedMiB ?? null, vramAddedMiB: loaded && before ? loaded.usedMiB - before.usedMiB : null,
};
console.log(JSON.stringify(summary));
process.exit(good.length === runs ? 0 : 1);
